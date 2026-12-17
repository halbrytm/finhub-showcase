/**
 * #231 (verifier): a filtered list and a search look the same — the loader side.
 * `.ai/design/list-narrowed-unified.md` acceptance 1, 2, 4, 5, 6 and „Narrowed”; spec §4.8 counting rules.
 * Expectations come from the brief's words, not the code: narrowed = any filter the filter button counts
 * (direction, accounts, category, amount range, with comment, „Bez kategorii”, own transfers, `zmienione` on a
 * closed month, `bez-pary`) or a non-empty search; the summary (line above, month sums) covers every match of
 * the whole history (or the one month), not the rows loaded; excluded / outside-totals rows are counted in N but
 * not in the sum; split parts count as parts; a non-PLN counted row turns the sum into „—”.
 * Invented data only. Every public table is snapshot-restored after each test; the invented auth user is dropped.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { bankRow, category, connect, dropUsers, realUser, seedBank, snapshotPublic, type Bank, type RealUser } from '../support/real-household.ts';
import { parseCursor } from '../../src/lib/transakcje/cursor.ts';
const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => state.client }));
import { loadOpeningScreen, loadPage, loadSearchSummary } from '../../src/lib/transakcje/stream.ts';
import { searchLineOf } from '../../src/lib/transakcje/search-line.ts';
// CZĘŚCI 3.4 (migration 20261109200600) revoked save_split from members: the member's split goes through save_czesci
// (tests/czesci-ui/split-seed.ts); the split here is a fixture, not the subject.
import { saveSplitViaClient } from "../czesci-ui/split-seed.ts";

const sql = connect();
const now = new Date('2026-10-14T10:00:00Z');
let restore: () => Promise<void>, user: RealUser, bank: Bank;
beforeAll(async () => { restore = await snapshotPublic(sql); user = await realUser(sql, { member: true, totp: true }); }, 60_000);
beforeEach(async () => { bank = await seedBank(sql); state.client = user.client; });
afterEach(async () => { await restore(); });
afterAll(async () => { try { if (restore) await restore(); } finally { await dropUsers(sql, user ? [user.id] : []); await sql.end({ timeout: 5 }); } });

const ids = (page: { rows: { id: string }[] }) => page.rows.map((r) => r.id);
const cur = (encoded: string | null) => { const c = parseCursor(encoded); expect(c).not.toBeNull(); return c!; };

/** `count` invented DBIT rows on one date; ids newest first in list order (id desc within a day). */
async function many(count: number, date: string, label: string, opts: { amount?: number; categoryId?: string | null; direction?: 'DBIT' | 'CRDT' } = {}) {
  const rows = await sql<{ id: string }[]>`insert into transactions (account_id,entry_reference,booking_date,transaction_date_resolved,status,amount_minor,currency,direction,raw_payload_id,merchant_display,category_id,category_source)
    select ${bank.accountId}, 'invented-' || gen_random_uuid()::text, ${date}::date, ${date}::date, 'BOOK', ${opts.amount ?? 100}, 'PLN', ${opts.direction ?? 'DBIT'}, ${bank.rawPayloadId}, ${label},
      ${opts.categoryId ?? null}, ${opts.categoryId ? 'manual' : null} from generate_series(1,${count}) returning id`;
  return rows.map((r) => r.id).sort().reverse();
}
async function comment(id: string, body: string) {
  await sql`insert into transaction_comments(transaction_id, body, updated_by) values (${id}, ${body}, ${user.id})`;
}
/** Walks the stream from the opening page to its end, collecting every day net it reports. */
async function walk(params: Record<string, string | string[]>) {
  const pages = [await loadPage(params, { kind: 'opening' }, now)];
  while (pages.at(-1)!.next) pages.push(await loadPage(params, { kind: 'older', cursor: cur(pages.at(-1)!.next) }, now));
  return pages;
}

// ── Acceptance 1, 2, 6: a filter alone (no search) gets the summary, over every match of the whole history ──

it('A1/A2/A6: a category filter (SQL cannot narrow it) — count and sums cover >1000 matches of the history and >1 page per month, not the rows loaded', async () => {
  const cat = await category(sql, 'Invented narrowed cat');
  await many(1105, '2026-08-20', 'Invented aug', { categoryId: cat });        // one day, more than a window
  await many(60, '2026-09-15', 'Invented sep', { categoryId: cat });          // more than one page
  await many(7, '2026-07-01', 'Invented jul', { categoryId: cat, direction: 'CRDT', amount: 1000 });
  await many(300, '2026-09-16', 'Invented other');                             // not in the category: must not count
  await many(40, '2026-08-21', 'Invented other');
  const params = { kategoria: cat };
  const screen = await loadOpeningScreen(params, now);
  expect(screen.summary).not.toBeNull();
  expect(screen.summary).toMatchObject({
    total: { count: 1172, net: { kind: 'net', netMinor: -6000 - 110500 + 7000 } },
    months: {
      '2026-09': { count: 60, net: { netMinor: -6000 } },
      '2026-08': { count: 1105, net: { netMinor: -110500 } },
      '2026-07': { count: 7, net: { netMinor: 7000 } },
    },
  });
  expect(Object.keys(screen.summary!.months)).toEqual(['2026-09', '2026-08', '2026-07']);
  // The opening page holds 50 rows only: the figures above are not the page's.
  expect(screen.stream!.rows).toHaveLength(50);
  // The page loader's own summary for the same address agrees with the opening screen's.
  expect(await loadSearchSummary(params, now)).toEqual(screen.summary);
  // The line above, in the stream: whole history.
  expect(searchLineOf(screen.summary!.total, null)).toMatch(/^1172 transakcj[ie]? w całej historii · −1 095,00 zł$/);
  // Day sums: every day the walk shows carries the whole day's sum (the August day spans 23 pages).
  const pages = await walk(params);
  expect(pages.flatMap(ids)).toHaveLength(1172);
  for (const page of pages.filter((p) => p.rows.some((r) => r.resolvedDate === '2026-08-20'))) {
    expect(page.dayNets['2026-08-20']).toEqual({ text: '−1 105,00 zł', outside: false });
  }
  expect(pages[0]!.dayNets['2026-09-15']).toEqual({ text: '−60,00 zł', outside: false });
}, 60_000);

it('A2 one-month mode: a filter with zakres=miesiac sums that month only; the line says „w <miesiąc>”', async () => {
  const cat = await category(sql, 'Invented month cat');
  await many(55, '2026-09-10', 'Invented in', { categoryId: cat });
  await many(5, '2026-08-10', 'Invented out', { categoryId: cat });
  const params = { kategoria: cat, miesiac: '2026-09', zakres: 'miesiac' };
  const { summary } = await loadOpeningScreen(params, now);
  expect(summary).toMatchObject({ total: { count: 55, net: { netMinor: -5500 } } });
  expect(Object.keys(summary!.months)).toEqual(['2026-09']);
  const text = searchLineOf(summary!.total, '2026-09');
  expect(text).toContain('55 transakcji');
  expect(text).toContain('wrze'); // „we wrześniu”
  expect(text).not.toContain('w całej historii');
  expect(text).toMatch(/ · −55,00 zł$/);
});

// ── §4.8 counting rules under a filter (no search) ──

it('A6 §4.8: under a filter, excluded and outside-totals rows count in N but not in the sum; a split counts once by its parts; a non-PLN row makes „—”', async () => {
  const rem = await category(sql, 'Invented remainder'), part = await category(sql, 'Invented part'), own = await category(sql, 'Invented own', { own: true });
  const split = await bankRow(sql, bank, 'Invented split', { date: '2026-08-10', amount: 1000, categoryId: rem });
  expect((await saveSplitViaClient(user.client, split, rem, [{ categoryId: part, amountMinor: 400 }])).error).toBeNull();
  await bankRow(sql, bank, 'Invented plain', { date: '2026-08-11', amount: 1000 });                    // counts −10,00
  await bankRow(sql, bank, 'Invented outside', { date: '2026-08-11', amount: 2000, excluded: true });  // outside totals: N yes, sum no
  await bankRow(sql, bank, 'Invented own', { date: '2026-08-12', amount: 3000, categoryId: own });    // excluded from settlements
  const other = await seedBank(sql, 'Invented other bank');
  const debit = await bankRow(sql, bank, 'Invented pair', { date: '2026-08-13', amount: 4000 });
  const credit = await bankRow(sql, other, 'Invented pair', { date: '2026-08-13', amount: 4000, direction: 'CRDT' });
  await sql`update pairing_settings set window_days=4`;
  expect((await user.client.rpc('link_own_transfer_pair', { p_transaction_id: debit, p_other_id: credit })).error).toBeNull();
  await bankRow(sql, bank, 'Invented income', { date: '2026-08-14', amount: 500, direction: 'CRDT' });

  // Wydatki: split, plain, outside, own, pair debit = 5 listed; sum = −10,00 (split whole) −10,00 (plain).
  const debits = await loadOpeningScreen({ kierunek: 'wydatki' }, now);
  expect(debits.summary).toMatchObject({ total: { count: 5, net: { kind: 'net', netMinor: -2000 } }, months: { '2026-08': { count: 5, net: { netMinor: -2000 } } } });
  // Wpływy: the paired credit (excluded) and the income: 2 listed, +5,00.
  expect((await loadOpeningScreen({ kierunek: 'wplywy' }, now)).summary).toMatchObject({ total: { count: 2, net: { netMinor: 500 } } });
  // Kategoria = the part only: the split, once, by its part.
  expect((await loadOpeningScreen({ kategoria: part }, now)).summary).toMatchObject({ total: { count: 1, net: { netMinor: -400 } } });
  // Kategoria = the remainder's category: the split by its remainder.
  expect((await loadOpeningScreen({ kategoria: rem }, now)).summary).toMatchObject({ total: { count: 1, net: { netMinor: -600 } } });
  // Both: the split once, by both.
  expect((await loadOpeningScreen({ kategoria: [part, rem] }, now)).summary).toMatchObject({ total: { count: 1, net: { netMinor: -1000 } } });
  // Przelewy własne: today's rows (AC17, `isExcludedFromSettlements`: own-transfer category or excluded flag —
  // a pair is not one, net.ts W6/W7) are listed, and none of them counts in the sum.
  const owns = await loadOpeningScreen({ wlasne: '1' }, now);
  expect(owns.summary!.total.count).toBe(2); // own-category row + the excluded row
  expect(owns.summary!.total.net).toEqual({ kind: 'net', netMinor: 0 });
  // A non-PLN counted row: „—” for the history and for its month, the other month untouched.
  const foreign = await bankRow(sql, bank, 'Invented foreign', { date: '2026-07-10', amount: 100 });
  await sql`update transactions set currency='EUR' where id=${foreign}`;
  const mixed = await loadOpeningScreen({ kierunek: 'wydatki' }, now);
  expect(mixed.summary).toMatchObject({ total: { count: 6, net: { kind: 'mixed-currencies' }, text: '—' }, months: { '2026-07': { text: '—' }, '2026-08': { net: { netMinor: -2000 } } } });
  expect(searchLineOf(mixed.summary!.total, null)).toMatch(/ · —$/);
});

// ── „Narrowed”: each counted filter turns the extras on; nothing else does ──

it('Narrowed: each filter the button counts gives a summary; the full list, an empty search, zakres, a sort and zmienione on an open month do not', async () => {
  const cat = await category(sql, 'Invented counted');
  const commented = await bankRow(sql, bank, 'Invented commented', { date: '2026-09-05', amount: 700, categoryId: cat });
  await comment(commented, 'Invented note');
  await bankRow(sql, bank, 'Invented plain', { date: '2026-09-06', amount: 300 });
  const counted: Record<string, string | string[]>[] = [
    { kierunek: 'wydatki' }, { kierunek: 'wplywy' }, { konto: bank.accountId }, { konto: 'gotowka' }, { kategoria: cat },
    { od: '5' }, { do: '5' }, { komentarz: '1' }, { bez: '1' }, { wlasne: '1' },
    { 'bez-pary': '1', miesiac: '2026-09' },
    { q: 'invented' },
  ];
  for (const params of counted) {
    const { summary } = await loadOpeningScreen(params, now);
    expect(summary, JSON.stringify(params)).not.toBeNull();
    expect(await loadSearchSummary(params, now), JSON.stringify(params)).toEqual(summary);
  }
  // Each filter's count is of its own rows, from the whole history.
  expect((await loadOpeningScreen({ komentarz: '1' }, now)).summary).toMatchObject({ total: { count: 1, net: { netMinor: -700 } } });
  expect((await loadOpeningScreen({ bez: '1' }, now)).summary).toMatchObject({ total: { count: 1, net: { netMinor: -300 } } });
  expect((await loadOpeningScreen({ od: '5' }, now)).summary).toMatchObject({ total: { count: 1, net: { netMinor: -700 } } });
  expect((await loadOpeningScreen({ konto: 'gotowka' }, now)).summary).toMatchObject({ total: { count: 0 } });

  const plain: Record<string, string>[] = [
    {}, { q: '   ' }, { miesiac: '2026-09' }, { miesiac: '2026-09', zakres: 'miesiac' },
    { sort: 'kategorie', miesiac: '2026-09' }, { sort: 'kwota-malejaco', miesiac: '2026-09' }, { sort: 'kwota-rosnaco', miesiac: '2026-09' },
    { widok: 'kategorie', miesiac: '2026-09' },
    { zmienione: '1', miesiac: '2026-09' }, // September is open: zmienione is ignored, not counted
  ];
  for (const params of plain) {
    expect((await loadOpeningScreen(params, now)).summary, JSON.stringify(params)).toBeNull();
    expect(await loadSearchSummary(params, now), JSON.stringify(params)).toBeNull();
  }
});

it('Narrowed: zmienione on a closed month alone narrows, and its summary covers only the changed rows of that month', async () => {
  await bankRow(sql, bank, 'Invented before close', { date: '2026-08-20', amount: 9900, insertedAt: new Date('2026-08-01T10:00:00Z') });
  await sql`insert into closed_months(month,closed_by,closed_at) values('2026-08-01',${user.id},'2026-09-01T10:00:00Z')`;
  await many(60, '2026-08-20', 'Invented after close');
  await many(5, '2026-07-20', 'Invented other month');
  for (const sort of [undefined, 'kategorie', 'kwota-malejaco']) {
    const params: Record<string, string> = { miesiac: '2026-08', zmienione: '1', ...(sort ? { sort } : {}) };
    const { summary } = await loadOpeningScreen(params, now);
    expect(summary, JSON.stringify(params)).toMatchObject({ total: { count: 60, net: { netMinor: -6000 } } });
    expect(Object.keys(summary!.months)).toEqual(['2026-08']);
  }
});

it('Narrowed: bez-pary alone narrows; its summary covers only the gap rows', async () => {
  const other = await seedBank(sql, 'Invented gap other');
  await sql`update accounts set own_number=${'PL' + '1'.repeat(26)} where id=${bank.accountId}`;
  await sql`update accounts set own_number=${'PL' + '2'.repeat(26)} where id=${other.accountId}`;
  await sql`update bank_connections set last_successful_sync_at='2026-10-14T10:00:00Z' where id in (${bank.connectionId},${other.connectionId})`;
  await sql`update pairing_settings set window_days=4`;
  await bankRow(sql, other, 'Invented coverage', { date: '2026-01-01' });
  const gaps = await many(60, '2026-08-20', 'Invented gaps');
  await sql`update transactions set counterparty_number=${'PL' + '2'.repeat(26)} where id in ${sql(gaps)}`;
  await bankRow(sql, bank, 'Invented not a gap', { date: '2026-08-20', amount: 9900 });
  const { summary, stream } = await loadOpeningScreen({ miesiac: '2026-08', 'bez-pary': '1' }, now);
  expect(summary).toMatchObject({ total: { count: 60, net: { netMinor: -6000 } }, months: { '2026-08': { count: 60 } } });
  expect(stream!.dayNets['2026-08-20']).toEqual({ text: '−60,00 zł', outside: false });
});

it('Sorts 2–4 while a filter narrows: the summary is the one month\'s', async () => {
  const cat = await category(sql, 'Invented sorted');
  await many(12, '2026-09-10', 'Invented in', { categoryId: cat });
  await many(3, '2026-08-10', 'Invented out', { categoryId: cat });
  for (const sort of ['kategorie', 'kwota-malejaco', 'kwota-rosnaco']) {
    const { summary } = await loadOpeningScreen({ sort, miesiac: '2026-09', kategoria: cat }, now);
    expect(summary, sort).toMatchObject({ total: { count: 12, net: { netMinor: -1200 } } });
    expect(Object.keys(summary!.months)).toEqual(['2026-09']);
  }
});

// ── Acceptance 4: a filter and a search that match the same rows show the same figures ──

it('A4: a filtered list and a search matching the same rows give the same summary, pages, day sums and cursors', async () => {
  const cat = await category(sql, 'Invented same');
  // The matching set: merchant „Invented-same-…” == category „Invented same”; >1 page and several months.
  await many(70, '2026-09-30', 'Invented-same-sep', { categoryId: cat });
  await many(1020, '2026-08-15', 'Invented-same-aug', { categoryId: cat });
  await many(4, '2026-06-01', 'Invented-same-jun', { categoryId: cat, direction: 'CRDT', amount: 2500 });
  await many(90, '2026-09-29', 'Invented noise');
  await many(30, '2026-08-15', 'Invented noise');
  const byFilter = { kategoria: cat }, bySearch = { q: 'invented-same' };
  const [f, s] = [await loadOpeningScreen(byFilter, now), await loadOpeningScreen(bySearch, now)];
  expect(f.summary).not.toBeNull();
  expect(f.summary).toEqual(s.summary);
  expect(f.summary!.total.count).toBe(1094);
  expect(searchLineOf(f.summary!.total, null)).toBe(searchLineOf(s.summary!.total, null));
  const shape = (p: Awaited<ReturnType<typeof loadPage>>) => ({ ids: ids(p), dayNets: p.dayNets, next: p.next, previous: p.previous });
  expect(shape(f.stream!)).toEqual(shape(s.stream!));
  const [wf, ws] = [await walk(byFilter), await walk(bySearch)];
  expect(wf.map(shape)).toEqual(ws.map(shape));
}, 60_000);

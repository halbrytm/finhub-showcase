/** #206 P1–P6: invented local rows, real RLS/readers/actions; React hooks alone are deterministic.
 * Database writes are restored from snapshotPublic and invented auth users explicitly deleted. */
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createElement, type ReactElement, type ReactNode } from 'react';
import type { ItemFormProps } from '@/components/budget-item/item-form';
import { connect, dropUsers, realUser, snapshotPublic, type RealUser } from '../support/real-household.ts';
import { wipe, bank, tx, CUR } from '../budget-b4b1/support.ts';
import { fixture, type Fixture } from '../budget-b4b2/support.ts';
import { buildRows, rowTitle } from '@/lib/transakcje/view';
import { loadBudgetSection } from '@/lib/budget/pin-picker';
import type { MonthData } from '@/lib/transakcje/data';
import type { ListRow } from '@shared/transactions/filter.ts';

const h = vi.hoisted(() => ({ client: null as unknown, slots: [] as unknown[], cursor: 0 }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => h.client }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: (p: string) => { throw Error(`redirect:${p}`); }, notFound: () => { throw Error('not-found'); } }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(),
  useEffect: () => {}, useId: () => 'prefill-test',
  useRef: (v: unknown) => { const n = h.cursor++; return h.slots[n] ??= { current: v }; },
  useState: (v: unknown) => { const n = h.cursor++; if (!(n in h.slots)) h.slots[n] = typeof v === 'function' ? (v as () => unknown)() : v;
    return [h.slots[n], (v: unknown) => { h.slots[n] = typeof v === 'function' ? v(h.slots[n]) : v; }]; },
}));
vi.mock('@/lib/usage/actions', () => ({ actionContext: () => ({}), trackAction: vi.fn(), useUsageError: () => {} }));
vi.mock('@/components/nav-link', () => ({ default: 'a' }));
vi.mock('@/components/navigation-provider', () => ({ useNavigate: () => ({ replace: vi.fn() }) }));
// An external copy can be mutated without touching implementation files in the repository.
const { default: Page } = await import(process.env.FINHUB_206_PAGE_COPY ?? '../../src/app/(app)/miesiac/budzet/pozycja/nowa/page.tsx');
const { ItemForm } = await import(process.env.FINHUB_206_FORM_COPY ?? '../../src/components/budget-item/item-form.tsx');
const sql = connect(); let restore: () => Promise<void>, member: RealUser, f: Fixture;
const month = Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw', month: '2-digit' }).format(new Date()));
const date = `${CUR}-${String(month).padStart(2, '0')}-03`;
beforeAll(async () => { restore = await snapshotPublic(sql); member = await realUser(sql, { member: true, totp: true }); }, 120000);
beforeEach(async () => {
  await wipe(sql); f = await fixture(sql); h.client = member.client; h.slots = []; h.cursor = 0;
  vi.stubGlobal('React', { createElement });
  vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) });
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => { cb(); return 0; });
});
afterEach(() => vi.unstubAllGlobals());
afterAll(async () => { try { await restore?.(); } finally { await dropUsers(sql, member ? [member.id] : []); await sql.end(); } }, 120000);
type N = ReactElement<Record<string, unknown>>;
function nodes(tree: ReactNode): N[] {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!tree || typeof tree !== 'object' || !('props' in tree)) return [];
  const n = tree as N; return [n, ...nodes(n.props.children as ReactNode)];
}
async function open(transactionId?: string, part?: string) {
  const element = await Page({ searchParams: Promise.resolve(transactionId ? { transakcja: transactionId, ...(part ? { czesc: part } : {}) } : { miesiac: date.slice(0, 7) }) });
  return { ...element.props, cancel: { href: '/back' }, onSaved: vi.fn(), onDeleted: vi.fn() } as ItemFormProps;
}
function render(props: ItemFormProps) { h.cursor = 0; return nodes(ItemForm(props)); }
// Standard wave B (AC50, B3): Wydatek | Wpływ is the Segmented primitive („Rodzaj”), so its radios are drawn by
// the primitive, not by the form: the tree walk draws it to read the same `aria-checked` and press the same radio.
function kindRadio(ns: N[], label: 'Wydatek' | 'Wpływ') {
  const seg = ns.find(n => n.props['aria-label'] === 'Rodzaj' && Array.isArray(n.props.options));
  expect(seg, 'the Rodzaj control').toBeDefined();
  const radio = nodes((seg!.type as (p: unknown) => ReactNode)(seg!.props)).find(n => n.props.role === 'radio' && n.props.children === label);
  expect(radio, label).toBeDefined(); return radio!.props;
}
function payments(ns: N[]) { return ns.find(n => n.props.addLabel === 'Dodaj płatność')!.props; }
function name(ns: N[]) { return ns.find(n => n.props.id === 'item-name')!.props; }
async function persist(props: ItemFormProps) {
  (render(props).find(n => n.props['data-item-save'])!.props.onClick as () => void)();
  await vi.waitFor(() => expect(props.onSaved).toHaveBeenCalled(), { timeout: 10000 });
  const [id, error] = vi.mocked(props.onSaved).mock.calls[0]!; expect(error).toBeNull(); return id;
}
async function transaction(direction: 'DBIT' | 'CRDT' = 'DBIT') { return tx(sql, await bank(sql), date, 123456, f.c, { direction }); }

const titles = [
  ['  Invented merchant  ', 'Other description', false, 'Invented merchant'],
  [' \t ', '  Invented description  ', false, 'Invented description'],
  [null, null, true, 'Gotówka'], [null, null, false, 'Bez opisu'],
  ['', '', false, 'Bez opisu'], ['Invented cash merchant', null, true, 'Invented cash merchant'],
  [null, 'D'.repeat(200), false, 'D'.repeat(200)],
] as const;
it.each(titles)('P1 title/list/route: merchant=%j description=%j cash=%j', async (merchant, description, cash, expected) => {
  expect(rowTitle(merchant, description, cash)).toBe(expected);
  const row: ListRow = { id: 'invented-row', accountId: cash ? null : 'invented-account', resolvedDate: date, amountMinor: 123456, currency: 'PLN', direction: 'DBIT', categoryId: f.c, categoryIsOwnTransfer: false, excludedFromTotals: false, merchantDisplay: merchant, descriptionRaw: description };
  const data = { categories: [], accounts: [], pendingIds: [], newIds: [] } as unknown as MonthData;
  expect(buildRows(data, [row])[0]!.title).toBe(expected);
  let id: string;
  if (cash) {
    const inserted = await sql<{ id: string }[]>`insert into public.transactions(origin,status,currency,transaction_date_resolved,amount_minor,direction,merchant_display,description_raw,category_id,category_source,created_by) values ('manual','BOOK','PLN',${date},123456,'DBIT',${merchant},${description},${f.c},'manual',${member.id}) returning id`;
    id = inserted[0]!.id;
  } else { id = await transaction(); await sql`update public.transactions set merchant_display=${merchant},description_raw=${description} where id=${id}`; }
  const p = await open(id!); expect(name(render(p)).value).toBe(expected.slice(0, 80));
});
it.each(['DBIT', 'CRDT'] as const)('P2–P6 %s unchanged prefill persists 123456 grosze and pins precisely this piece', async direction => {
  const id = await transaction(direction), p = await open(id), ns = render(p);
  expect(p.start).toMatchObject({ name: 'Invented merchant', kind: direction === 'DBIT' ? 'wydatek' : 'wplyw', categoryId: f.c, paymentMonth: month, amountMinor: 123456 });
  expect(payments(ns).rows).toMatchObject([{ month, text: '1234,56' }]);
  expect(kindRadio(ns, direction === 'DBIT' ? 'Wydatek' : 'Wpływ')['aria-checked']).toBe(true);
  expect(kindRadio(ns, direction === 'DBIT' ? 'Wpływ' : 'Wydatek')['aria-checked']).toBe(false);
  const itemId = await persist(p);
  expect(await sql`select name,kind,category_id from public.budget_items where id=${itemId}`).toEqual([{ name: 'Invented merchant', kind: direction === 'DBIT' ? 'wydatek' : 'wplyw', category_id: f.c }]);
  expect(await sql`select month,amount_minor::text from public.budget_item_payments where item_id=${itemId}`).toEqual([{ month, amount_minor: '123456' }]);
  expect(await sql`select transaction_id,part from public.budget_pins where item_id=${itemId}`).toEqual([{ transaction_id: id, part: null }]);
});
it('P3/P4 split extras and remainder get their own category and unsigned amount, not the parent total', async () => {
  const id = await transaction();
  await sql`insert into public.transaction_split_parts(transaction_id,category_id,amount_minor) values (${id},${f.other},23456),(${id},${f.spare},10000)`;
  for (const [part, categoryId, amountMinor] of [[undefined, f.c, 90000], [f.other, f.other, 23456], [f.spare, f.spare, 10000]] as const) {
    const p = await open(id, part); expect(p.start).toMatchObject({ categoryId, amountMinor, paymentMonth: month });
    const itemId = await persist(p);
    expect(await sql`select transaction_id,part from public.budget_pins where item_id=${itemId}`).toEqual([{ transaction_id: id, part: part ?? null }]);
    expect(await sql`select amount_minor::text from public.budget_item_payments where item_id=${itemId}`).toEqual([{ amount_minor: String(amountMinor) }]);
    h.slots = [];
  }
});
it('P7 month entry retains empty name and empty first amount', async () => {
  const ns = render(await open()); expect(name(ns).value).toBe(''); expect(payments(ns).rows).toMatchObject([{ month, text: '' }]);
});
it('P8 CRDT in an expense category qualifies as a refund and starts income without refunds', async () => {
  const id = await transaction('CRDT'); const section = await loadBudgetSection(member.client, id);
  expect(section!.pieces[0]!.qualifies).toBe(true); expect(section!.pieces[0]!.side).toBe('wydatki');
  const ns = render(await open(id)); expect(ns.some(n => n.props['data-item-refunds'])).toBe(false);
  expect(kindRadio(ns, 'Wpływ')['aria-checked']).toBe(true);
});
it('P5 edited name/kind/category/month/amount, not stale prefill, are what the real save persists', async () => {
  const id = await transaction();
  await sql`insert into public.transaction_split_parts(transaction_id,category_id,amount_minor) values (${id},${f.other},23456)`;
  const p = await open(id, f.other); let ns = render(p);
  (name(ns).onChange as (e: unknown) => void)({ target: { value: 'Invented edited item' } });
  (kindRadio(render(p), 'Wpływ').onClick as () => void)();
  ns = render(p);
  (ns.find(n => n.props['aria-labelledby'] === 'item-category-label item-category-value')!.props.onClick as () => void)();
  ns = render(p);
  await (ns.find(n => n.props.title === 'Kategoria pozycji')!.props.onChoose as (picked: unknown) => Promise<unknown>)({ id: f.spare });
  ns = render(p); const rows = payments(ns).rows as {key: string}[];
  (payments(ns).onText as (k: string, text: string) => void)(rows[0]!.key, '2 345,67');
  // Exercise the real month picker handler; WIDE_SCREEN is immaterial to the saved value.
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
  (payments(render(p)).onMonth as (key: string) => void)(rows[0]!.key);
  ns = render(p); const newMonth = month === 12 ? 1 : month + 1;
  (ns.find(n => n.props.title === 'Miesiąc płatności')!.props.onPick as (m: number, y: number) => void)(newMonth, 0);
  const itemId = await persist(p);
  expect(await sql`select name,kind,category_id from public.budget_items where id=${itemId}`).toEqual([{name:'Invented edited item',kind:'wplyw',category_id:f.spare}]);
  expect(await sql`select month,amount_minor::text from public.budget_item_payments where item_id=${itemId}`).toEqual([{month:newMonth,amount_minor:'234567'}]);
  expect(await sql`select transaction_id,part from public.budget_pins where item_id=${itemId}`).toEqual([{transaction_id:id,part:f.other}]);
});
// /cto ruling 2026-10-29 (verdict .ai/review/prefill-206.verdict.md): the cut title is trimmed, because a save trims
// the name anyway (src/lib/budget/item-form.ts:124) — a prefill ending in a space would never be stored as such.
it('P1 exact truncation: the first 80 title characters, trimmed as a save trims them, when character 80 is a space', async () => {
  const id = await transaction();
  // An ordinary word boundary at the limit, not whitespace-only input. The full list title is trimmed.
  const title = 'D'.repeat(79) + ' ' + 'd'.repeat(120);
  await sql`update public.transactions set merchant_display=null,description_raw=${title} where id=${id}`;
  const p = await open(id);
  expect(name(render(p)).value).toBe('D'.repeat(79));
});

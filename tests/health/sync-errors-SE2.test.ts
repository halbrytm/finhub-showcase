/** SE2: expectations from spec §4 / ACs, through real local rows and the member's loaders.
 * No raw payload or fetched_at is used to decide arrival. Snapshot restored after every test.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { connect, dropUsers, realUser, snapshotPublic, type RealUser } from '../support/real-household.ts';
import { clearSyncScreens, screenBank, screenOutcome, screenRun, partFailure } from '../support/sync-screen-fixture.ts';
import { bankiLine, composeBanners, syncCardStateOf, syncProblemLines } from '../../supabase/functions/_shared/health/syncScreens.ts';
import { buildBalanceCards } from '../../src/lib/home/view.ts';
const seam = vi.hoisted(() => ({ client: null as unknown }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => seam.client }));
import { readHomeHealth, loadHomeBanners, loadConnectionsData, loadHealthData } from '../../src/lib/health/data.ts';
const sql = connect();
let restore: () => Promise<void>;
let member: RealUser;
const at = (day: string, time: string) => `${day}T${time}+01:00`;
const prev = at('2026-11-05', '20:00:00');
const current = at('2026-11-06', '07:00:10');
const now = new Date(at('2026-11-06', '07:30:00'));
const plain = (s: string | null) => s?.replaceAll('\u00a0', ' ');
beforeAll(async () => { restore = await snapshotPublic(sql); member = await realUser(sql, { member: true, totp: true }); seam.client = member.client; }, 60_000);
beforeEach(async () => { await clearSyncScreens(sql); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(now); });
afterEach(async () => { vi.useRealTimers(); await restore(); });
afterAll(async () => { try { if (restore) await restore(); } finally { if (member) await dropUsers(sql, [member.id]); await sql.end({ timeout: 5 }); } });
async function banners() { return loadHomeBanners(); }
async function cards() {
  const data = await readHomeHealth();
  const accounts = await member.client.from('accounts').select('id, connection_id, kind, currency, balances(balance_type, amount_minor, currency, reference_date, fetched_at)');
  if (accounts.error) throw accounts.error;
  return buildBalanceCards(data.connections, accounts.data, [], data.now, [], new Map(data.sync.flatMap(s => s.balanceNotes.map(n => [n.accountId, n] as const))));
}
const twoLines = (b: Awaited<ReturnType<typeof banners>>[number]) => {
  if (b.kind !== 'failure' && b.kind !== 'limit') throw new Error(`Not a sync banner: ${b.kind}`);
  return [b.title, b.detail];
};
describe('SE2 local rows → screens', () => {
  it('AC1–5,14,17,18,27: card balance alone, persistence and recovery; running newest is ignored', async () => {
    const m = await screenBank(sql, 'Lazur', prev);
    await screenRun(sql, prev, [screenOutcome(m)]);
    await screenRun(sql, current, [screenOutcome(m, [partFailure(m, 1)])], 'failed');
    const expected = ['Lazur · karta: saldo nieaktualne od wczoraj od 20:00', 'Bank nie odpowiedział. Kolejna próba dziś o 13:00. Nic nie musisz robić.'];
    expect((await banners()).map(twoLines)).toEqual([expected]);
    const reading = await loadConnectionsData();
    expect(syncProblemLines(reading.health,reading.sync,reading.now)[0]!.detail).toBe('Bank nie odpowiedział. Kolejna próba dziś o 13:00. Nic\u00a0nie\u00a0musisz\u00a0robić.');
    expect((await banners()).map(twoLines)).toEqual([expected]);
    await screenRun(sql, at('2026-11-06', '07:20:00'), [screenOutcome(m)], 'running');
    expect((await banners()).map(twoLines)).toEqual([expected]);
    const c = (await cards())[2]!;
    expect(c.lines[0]).toMatchObject({ label: 'Lazur · karta', note: 'stan z wczoraj 20:00', muted: true, amount: '50,00 zł' });
    expect(c.sums).toEqual(['50,00 zł']);
    await screenRun(sql, at('2026-11-06', '07:25:00'), [screenOutcome(m)]);
    expect(await banners()).toEqual([]);
    expect((await cards())[2]!.lines[0]).toMatchObject({ note: null, muted: false });
  });
  it('AC5: bank-equal and duplicate card labels cannot pretend to identify one account', async () => {
    const m = await screenBank(sql, 'Lazur', prev, ['current', 'card', 'card']);
    await screenRun(sql, prev, [screenOutcome(m)]);
    await screenRun(sql, current, [screenOutcome(m, [partFailure(m, 0)])], 'failed');
    expect(twoLines((await banners())[0]!)[0]).toBe('Lazur: saldo jednego konta nieaktualne od wczoraj od 20:00');
    await screenRun(sql, at('2026-11-06', '07:10:00'), [screenOutcome(m, [partFailure(m, 1, 'transactions')])], 'failed');
    expect(twoLines((await banners())[0]!)[0]).toBe('Lazur: brak nowych transakcji z jednego konta od dziś od 7:00');
  });
  it('AC6,28: stored page 1 never moves the last complete-chain moment; two scheduled failures', async () => {
    const good = at('2026-11-05', '13:00:00');
    const m = await screenBank(sql, 'Lazur', good);
    await screenRun(sql, good, [screenOutcome(m)]);
    await screenRun(sql, prev, [{ ...screenOutcome(m, [partFailure(m, 1, 'transactions')]), pages_fetched: 3 }], 'failed');
    await screenRun(sql, current, [screenOutcome(m, [partFailure(m, 1, 'transactions', 'http_400')])], 'failed');
    expect((await banners()).map(twoLines)).toEqual([['Lazur · karta: brak nowych transakcji od wczoraj od 13:00', 'Bank zgłosił błąd, 2. nieudana próba z rzędu. Kolejna próba dziś o 13:00. Nic nie musisz robić.']]);
  });
  it('AC12,32: budget-skipped last run, 48-hour reads and strict next access at tomorrow 13:00', async () => {
    vi.setSystemTime(at('2026-11-06', '20:30:00'));
    const last = at('2026-11-06', '16:00:00');
    const m = await screenBank(sql, 'Lazur', last);
    for (const t of ['07:00:10', '13:00:10', '14:00:00', '16:00:00']) await screenRun(sql, at('2026-11-06', t), [screenOutcome(m)]);
    await screenRun(sql, at('2026-11-06', '20:00:00'), [{ connection_id: m.id, pages_fetched: 0 }], 'nothing_synced');
    expect((await banners()).map(twoLines)).toEqual([['Lazur: brak nowych danych od dziś od 16:00', 'Dzienny limit zapytań do banku wyczerpany. Kolejna próba jutro o 13:00. Nic nie musisz robić.']]);
    const d = await loadConnectionsData();
    expect(syncCardStateOf(d.health, d.sync)).toEqual({ text: 'Ostatnia próba pominięta', tone: 'red' });
    expect(syncProblemLines(d.health, d.sync, d.now)[0]!.codeLine).toBeNull();
    await screenRun(sql, at('2026-11-06', '20:20:00'), [screenOutcome(m)]);
    expect(await banners()).toEqual([]);
  });
  it('AC13,15: Iskra fallback for expired/rejected/consent-expired/unreached-never-synced; no failure beside it', async () => {
    const iskra = await screenBank(sql, 'Iskra Bank', prev, ['current']);
    await screenRun(sql, current, [screenOutcome(iskra, [partFailure(iskra, 0)])], 'failed');
    for (const status of ['expired', 'rejected', 'active']) {
      await sql`update public.bank_connections set status=${status}, consent_valid_until=${status === 'active' ? '2026-11-05T12:00:00Z' : '2030-01-01T00:00:00Z'}, last_successful_sync_at='2026-11-05T12:00:00Z' where id=${iskra.id}`;
      const bs = await banners();
      expect(bs.map(b => b.kind)).toEqual(['stale', 'consent']);
      expect(bs[0]).toMatchObject({ text: 'Iskra: brak nowych danych od 18 h — liczby mogą być nieaktualne' });
    }
    await sql`delete from public.sync_runs`;
    await sql`update public.bank_connections set status='active', consent_valid_until='2030-01-01T00:00:00Z', last_successful_sync_at=null where id=${iskra.id}`;
    await screenRun(sql, current, []);
    expect(await banners()).toMatchObject([{ kind: 'stale', text: 'Iskra: jeszcze nie zsynchronizowano' }]);
  });
  it('AC16,24–26,29,30,33: schedule first, P6 act next; uncapped ordered problems include both failed banks and P7 code only', async () => {
    const m = await screenBank(sql, 'Lazur', at('2026-11-04', '20:00:00'));
    const r = await screenBank(sql, 'Orbita', at('2026-11-05','13:00:00'), ['current']);
    await screenRun(sql, at('2026-11-05','13:00:00'), [screenOutcome(r)]);
    const iskra = await screenBank(sql, 'Iskra Bank', null, []);
    await screenRun(sql, at('2026-11-04', '20:00:00'), [screenOutcome(m)]);
    await screenRun(sql, prev, [screenOutcome(m, [partFailure(m, 0)]), screenOutcome(r, [partFailure(r, 0, 'transactions', 'http_403')]), screenOutcome(iskra, [{ endpoint: '/accounts', error_code: 'no_accounts' }])], 'failed');
    vi.setSystemTime(at('2026-11-06', '10:00:00'));
    const d = await loadConnectionsData();
    expect((await banners()).map(b => b.kind)).toEqual(['schedule', 'failure']);
    const act = twoLines((await banners())[1]!);
    expect(act).toEqual(['Iskra: brak nowych danych', 'Bank nie udostępnił żadnych kont. Połącz konta w panelu Enable Banking, potem odnów zgodę na laptopie.']);
    expect((await banners())[1]).toMatchObject({ act: true });
    expect(syncCardStateOf(d.health, d.sync)).toEqual({ tone: 'red', text: 'Synchronizacja nie działa' });
    const lines = syncProblemLines(d.health, d.sync, d.now);
    expect(lines.map(l => l.connectionId)).toEqual([iskra.id, m.id, r.id]);
    expect(lines.map(l => l.codeLine)).toEqual([null, null, 'Kod błędu: http_403']);
    expect(lines.every(l => !l.detail?.includes('Kolejna próba'))).toBe(true);
    for (const l of lines.slice(1)) expect(plain(l.detail)).toMatch(/Zgłoś do sprawdzenia\.$/);
    expect(bankiLine(d.health, d.sync, d.now)).toEqual({ text: 'Synchronizacja nie działa od 14 h', tone: 'alarm' });
  });
  it('AC24–26: stale last success cannot override failure state; oldest title wins before consent; recovery is green', async () => {
    const m = await screenBank(sql, 'Lazur', at('2026-11-04', '20:00:00'));
    await screenRun(sql, at('2026-11-04', '20:00:00'), [screenOutcome(m)]);
    await screenRun(sql, current, [screenOutcome(m, [partFailure(m, 0)])], 'failed');
    let d = await loadHealthData();
    expect(syncCardStateOf(d.health, d.sync)).toEqual({ tone: 'red', text: 'Ostatnia próba nieudana' });
    expect(bankiLine(d.health, d.sync, d.now).text).toBe('Lazur: saldo jednego konta nieaktualne od 04.11 od 20:00');
    await screenRun(sql, at('2026-11-06', '07:20:00'), [screenOutcome(m)]);
    await sql`update public.bank_connections set last_successful_sync_at=${at('2026-11-06','07:20:00')} where id=${m.id}`;
    d = await loadHealthData();
    expect(syncCardStateOf(d.health, d.sync)).toEqual({ tone: 'green', text: 'Synchronizacja działa' });
    expect(bankiLine(d.health, d.sync, d.now).text).toBe('Wszystko działa');
    await sql`update public.bank_connections set consent_valid_until='2026-11-09T18:00:00Z' where id=${m.id}`;
    d = await loadHealthData();
    expect(bankiLine(d.health, d.sync, d.now).text).toBe('Lazur: zgoda wygasa za 3 dni');
  });
  it('60-run bound: run 61 uses the stored balance date; uploaded Sosna is not evaluated', async () => {
    const m = await screenBank(sql, 'Lazur', prev);
    await screenRun(sql, prev, [screenOutcome(m)]);
    for (let i=0; i<60; i++) await screenRun(sql, new Date(Date.parse(current) + i*1000).toISOString(), [screenOutcome(m, [partFailure(m, 1)])], 'failed');
    await sql`insert into public.accounts (name, currency, kind, own_number, display_name) values ('Invented Sosna', 'PLN', 'savings', 'PL11111111111111111111111111', 'Invented Sosna')`;
    // Round 2: amended §4.7 supersedes round 1's no-note expectation.
    await sql`update public.balances set reference_date='2026-10-03', fetched_at='2026-11-05T19:00:00Z' where account_id=${m.accounts[1]!.id}`;
    const d = await readHomeHealth();
    expect(d.sync).toHaveLength(1);
    expect(d.accounts).toHaveLength(2);
    expect((await banners()).map(twoLines)[0]![0]).toBe('Lazur · karta: saldo nieaktualne');
    expect((await cards())[2]!.lines[0]).toMatchObject({ note: 'stan z 3.10', muted: true, amount: '50,00 zł' });
    expect((await cards())[2]!.sums).toEqual(['50,00 zł']);
  });
  it('AC17 round 2: a successful empty balance response followed by failure still has no stored figure or note', async () => {
    const m = await screenBank(sql, 'Lazur', prev, ['current']);
    // A successful balances call may return an empty list (§6); the run still brought the part.
    await sql`delete from public.balances where account_id=${m.accounts[0]!.id}`;
    await screenRun(sql, prev, [screenOutcome(m)]);
    await screenRun(sql, current, [screenOutcome(m, [partFailure(m, 0)])], 'failed');
    expect((await cards())[0]!.lines[0]).toMatchObject({ amount: '—', note: null });
  });
  it('AC16: act, then oldest (never arrived first), then consent; Home cap does not cap connections', async () => {
    const m = await screenBank(sql, 'Lazur', prev);
    const r = await screenBank(sql, 'Orbita', at('2026-11-05','13:00:00'), ['current']);
    const i = await screenBank(sql, 'Iskra Bank', null, []);
    const consent = await screenBank(sql, 'Invented Consent Bank', current, ['current'], '2026-11-09T18:00:00Z');
    await screenRun(sql, current, [screenOutcome(consent)]);
    await screenRun(sql, at('2026-11-05','13:00:00'), [screenOutcome(r)]);
    await screenRun(sql, prev, [screenOutcome(m)]);
    await screenRun(sql, current, [screenOutcome(m,[partFailure(m,0)]),screenOutcome(r,[partFailure(r,0)]),screenOutcome(i,[{ endpoint:'/accounts',error_code:'no_accounts' }])], 'failed');
    const d = await readHomeHealth();
    const input = { ...d, dismissals: [] };
    expect(composeBanners(input,'connections').map(b => 'connectionId' in b ? b.connectionId : b.kind)).toEqual([i.id,r.id,m.id,consent.id]);
    expect(composeBanners(input,'home').map(b => 'connectionId' in b ? b.connectionId : b.kind)).toEqual([i.id,r.id]);
  });
});

describe('SE2 negative and precedence cases', () => {
  it('AC29: a limit during dead schedule has no next-attempt promise and takes check tier', async () => {
    vi.setSystemTime(at('2026-11-06','20:30:00'));
    const m = await screenBank(sql,'Lazur',prev);
    await screenRun(sql,prev,[screenOutcome(m)]);
    await screenRun(sql,current,[{connection_id:m.id,pages_fetched:0}],'nothing_synced');
    const bs = await banners();
    expect(bs.map(b=>b.kind)).toEqual(['schedule','limit']);
    expect(twoLines(bs[1]!)).toEqual(['Lazur: brak nowych danych od wczoraj od 20:00','Dzienny limit zapytań do banku wyczerpany. Zgłoś do sprawdzenia.']);
  });
  it('AC4: most serious missing balance cannot hide behind a transactions timeout', async () => {
    const m = await screenBank(sql,'Lazur',prev);
    await screenRun(sql,prev,[screenOutcome(m)]);
    await screenRun(sql,current,[screenOutcome(m,[partFailure(m,1,'transactions'),partFailure(m,0,'balances','http_403')])],'failed');
    expect((await banners()).map(twoLines)).toEqual([['Lazur: saldo jednego konta nieaktualne od wczoraj od 20:00','Nieznany błąd. Kolejna próba dziś o 13:00. Zgłoś do sprawdzenia.']]);
    const d = await loadConnectionsData();
    expect(syncProblemLines(d.health,d.sync,d.now).map(l=>l.codeLine)).toEqual(['Kod błędu: http_403']);
  });
  it('AC13–14: expired superseded connection does not pollute the counted connection', async () => {
    const old = await screenBank(sql,'Lazur',prev);
    await sql`update public.bank_connections set created_at='2026-01-01T00:00:00Z',status='expired' where id=${old.id}`;
    const fresh = await screenBank(sql,'Lazur',prev);
    await screenRun(sql,current,[screenOutcome(old,[partFailure(old,0)]),screenOutcome(fresh)]);
    expect(await banners()).toEqual([]);
    const d = await readHomeHealth();
    expect(d.sync.map(s=>s.connectionId)).toEqual([fresh.id]);
    expect(syncCardStateOf(d.health,d.sync)).toEqual({tone:'green',text:'Synchronizacja działa'});
  });
});

describe('SE2 grouped balances from database rows', () => {
  it('AC17–18: missing account balance reaches the summed row and Pozostałe without changing either total', async () => {
    const m = await screenBank(sql,'Lazur',prev,['current','current']);
    await screenRun(sql,prev,[screenOutcome(m)]);
    await screenRun(sql,current,[screenOutcome(m,[partFailure(m,0)])],'failed');
    let card = (await cards())[0]!;
    expect(card.lines).toHaveLength(1);
    expect(card.lines[0]).toMatchObject({label:'Lazur',amount:'200,00 zł',note:'stan z wczoraj 20:00',muted:true});
    expect(card.sums).toEqual(['200,00 zł']);
    const others = [];
    for (const letter of ['A','B','C','D','E']) {
      const bank = await screenBank(sql,`Invented Bank ${letter}`,current,['current']);
      await sql`update public.balances set amount_minor=50000 where account_id=${bank.accounts[0]!.id}`;
      others.push(bank);
    }
    await screenRun(sql,at('2026-11-06','07:20:00'),[screenOutcome(m,[partFailure(m,0)]),...others.map(b=>screenOutcome(b))],'failed');
    card = (await cards())[0]!;
    expect(card.lines.at(-1)).toMatchObject({label:'Pozostałe (3)',amount:'1\u00a0200,00 zł',note:'stan z wczoraj 20:00',muted:true});
    expect(card.sums).toEqual(['2\u00a0700,00 zł']);
  });
});

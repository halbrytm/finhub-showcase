/**
 * #174 (D2, D4 and the PostgREST path) through the real server-side code and a real aal2 member's
 * PostgREST session on the local stack. The data is committed (PostgREST needs it), so every test
 * starts from wipe() and the file restores the public schema exactly afterwards (snapshotPublic),
 * dropping its invented user. Expectations come from the card, not from edit.ts.
 */
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import type { TransactionSql } from 'postgres';
import { connect, realUser, snapshotPublic, dropUsers, type RealUser } from '../support/real-household';
import { become } from '../rls/support.ts';
import { wipe } from '../budget-b4b1/support';
import { fixture, lineState, refunded, type Fixture } from '../budget-b4b2/support';
// FINHUB_174_EDIT: the verifier's mutation runs load a broken copy kept outside the repository.
const { performMoveDrobne, performSetLineRefunded } = await import(process.env.FINHUB_174_EDIT ?? '@/lib/budget/edit') as typeof import('@/lib/budget/edit');

const sql = connect();
let restore: () => Promise<void>, user: RealUser, f: Fixture, drobne: string;
const lineAmounts = Array.from({ length: 12 }, (_, i) => (i + 1) * 101);
const drobneAmounts = Array.from({ length: 12 }, (_, i) => 700 + i + 1);

beforeAll(async () => { restore = await snapshotPublic(sql); user = await realUser(sql, { member: true, totp: true }); }, 120000);
beforeEach(async () => {
  await wipe(sql);
  f = await fixture(sql);
  const [d] = await sql`insert into public.budget_lines(plan_id,kind) values (${f.plan},'drobne') returning id`;
  drobne = d!.id as string;
  await sql`insert into public.budget_line_months(line_id,month,amount_minor) select ${drobne},m,700+m from generate_series(1,12) g(m)`;
});
afterAll(async () => { try { await restore?.(); } finally { if (user) await dropUsers(sql, [user.id]); await sql.end(); } }, 120000);

async function everything() {
  const lines = await sql`select l.*, coalesce((select json_agg(m order by m.month) from public.budget_line_months m where m.line_id=l.id),'[]') as months
    from public.budget_lines l order by l.plan_id, l.kind, l.category_id`;
  const members = await sql`select * from public.budget_drobne_members order by plan_id, category_id`;
  const log = await sql`select * from public.activity_log order by id`;
  return { lines, members, log };
}
const moveIn = (categoryId = f.c) => performMoveDrobne(user.client, { planId: f.plan, categoryId, direction: 'in' });

it('D2 pre-check: a refunded line answers reason "refunded" and nothing changes (0% refund included)', async () => {
  for (const [percent, delay] of [[50, 2], [0, 0]] as const) {
    await refunded(sql, f.line, percent, delay);
    const before = await everything();
    expect(await moveIn()).toEqual({ ok: false, reason: 'refunded' });
    expect(await everything()).toEqual(before);
  }
});

it('D2 from BU065: the other member switches the refund on while the move is on its way → "refunded", nothing changes', async () => {
  let release!: () => void, locked!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  const holding = new Promise<void>(r => { locked = r; });
  // The other member's write, held open: it locks the line and its side row (the trigger's lock).
  const other = sql.begin(async tx => {
    await become(tx as unknown as TransactionSql, 'authenticated', user.id);
    await tx`update public.budget_lines set refunded=true, refund_percent=0, refund_delay=0 where id=${f.line}`;
    locked();
    await gate;
  });
  await holding;
  const before = await everything(); // committed state: still unrefunded
  expect(before.lines.find(l => l.id === f.line)!.refunded).toBe(false);
  const moving = moveIn(); // its reads see the line without a refund, so its own pre-check passes
  let waited = false;
  for (let i = 0; i < 400 && !waited; i++) {
    const [w] = await sql`select count(*)::int as n from pg_stat_activity where wait_event_type='Lock' and query ilike '%budget_move_drobne%'`;
    waited = w!.n > 0;
    if (!waited) await new Promise(r => setTimeout(r, 25));
  }
  expect(waited, 'the RPC reached the database and waited on the other member\'s lock').toBe(true);
  release();
  await other;
  expect(await moving).toEqual({ ok: false, reason: 'refunded' });
  const after = await everything();
  expect(after.members).toEqual(before.members);
  expect(after.lines.find(l => l.id === drobne)).toEqual(before.lines.find(l => l.id === drobne));
  expect((await lineState(sql, f.line))!.months.map(m => m.amountMinor)).toEqual(lineAmounts);
  expect((await lineState(sql, f.line))!.refund).toEqual({ percent: 0, delay: 0 });
}, 30000);

it('D4 an unrefunded line moves in exactly as today, and back out', async () => {
  expect(await moveIn()).toEqual({ ok: true });
  const sum = drobneAmounts.map((v, i) => v + lineAmounts[i]!);
  expect((await lineState(sql, drobne))!.months.map(m => m.amountMinor)).toEqual(sum);
  expect(await lineState(sql, f.line)).toBeNull();
  expect(await sql`select category_id from public.budget_drobne_members where plan_id=${f.plan}`).toEqual([{ category_id: f.c }]);
  expect(await performMoveDrobne(user.client, { planId: f.plan, categoryId: f.c, direction: 'out' })).toEqual({ ok: true });
  const [l] = await sql`select id, refunded from public.budget_lines where plan_id=${f.plan} and category_id=${f.c}`;
  expect(l!.refunded).toBe(false);
  expect((await lineState(sql, l!.id))!.months.map(m => m.amountMinor)).toEqual(Array(12).fill(0));
  expect((await lineState(sql, drobne))!.months.map(m => m.amountMinor)).toEqual(sum);
});

it('D4 refund on → refused; refund switched off through the real action → the move works', async () => {
  await refunded(sql, f.line, 50, 2);
  expect(await moveIn()).toEqual({ ok: false, reason: 'refunded' });
  expect(await performSetLineRefunded(user.client, { lineId: f.line, refunded: false })).toEqual({ ok: true });
  expect((await lineState(sql, f.line))!.refund).toBeNull();
  expect(await moveIn()).toEqual({ ok: true });
  expect(await lineState(sql, f.line)).toBeNull();
  expect((await lineState(sql, drobne))!.months.map(m => m.amountMinor)).toEqual(drobneAmounts.map((v, i) => v + lineAmounts[i]!));
});

it('PostgREST: an aal2 member\'s DELETE of a refunded line → BU065; after refund off the guard lets it through', async () => {
  await refunded(sql, f.line, 50, 2);
  const refused = await user.client.from('budget_lines').delete().eq('id', f.line).select('id');
  expect(refused.error?.code).toBe('BU065');
  expect(await lineState(sql, f.line)).not.toBeNull();
  expect(await performSetLineRefunded(user.client, { lineId: f.line, refunded: false })).toEqual({ ok: true });
  const past = await user.client.from('budget_lines').delete().eq('id', f.line).select('id');
  // An active Wydatki category still needs a placement at commit (the pre-existing BU062), not BU065.
  expect(past.error?.code).toBe('BU062');
});

it('PostgREST: a retired category\'s refunded line — DELETE refused with BU065, then refund off → DELETE allowed', async () => {
  await refunded(sql, f.line, 50, 2);
  // #180 S1 re-expression: the client sends the pair count its sheet showed.
  const [shown] = await sql<{ n: number }[]>`select count(*)::int as n from public.merchant_categories where category_id = ${f.c}`;
  const retire = await user.client.rpc('deactivate_category', { p_id: f.c, p_move_to_id: null, p_forget: true, p_expected_pair_count: shown!.n });
  expect(retire.error).toBeNull();
  const refused = await user.client.from('budget_lines').delete().eq('id', f.line).select('id');
  expect(refused.error?.code).toBe('BU065');
  expect(await lineState(sql, f.line)).not.toBeNull();
  expect(await performSetLineRefunded(user.client, { lineId: f.line, refunded: false })).toEqual({ ok: true });
  const allowed = await user.client.from('budget_lines').delete().eq('id', f.line).select('id');
  expect(allowed.error).toBeNull();
  expect(allowed.data).toEqual([{ id: f.line }]);
  expect(await lineState(sql, f.line)).toBeNull();
});

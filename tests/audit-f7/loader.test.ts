/** #189 Z1–Z5. Invented fixtures; real local member HTTP; snapshot/explicit user cleanup. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { approve, bankRow, category, connect, dropUsers, item, observe, pin, plan, realUser,
  seedBank, snapshotPublic, trace, type RealUser, type Call } from '../budget-b5b2/support.ts';
const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => state.client }));
const { loadBudgetMonth }: typeof import('../../src/lib/budget/month.ts') =
  await import(process.env.FINHUB_F7_LOADER_COPY ?? '../../src/lib/budget/month.ts');
import { buildBudgetScreen } from '../../src/lib/budget/screen.ts';
const sql = connect();
let restore: () => Promise<void>, member: RealUser;
const Y = 2027; // The explicitly dated acceptance boundary, not a relative production fixture.
const RealDate = Date;
function clock(instant: string) {
  // Only zero-argument construction is the application clock. Keep Date.now real for JWT/TOTP.
  vi.stubGlobal('Date', new Proxy(RealDate, {
    construct(target, args) { return Reflect.construct(target, args.length ? args : [instant]); },
  }));
}
const key = (m: number) => `${Y}-${String(m).padStart(2, '0')}`;
function ids(data: Awaited<ReturnType<typeof loadBudgetMonth>>) { return data.items.map(i => i.item.id).sort(); }
beforeAll(async () => {
  restore = await snapshotPublic(sql);
  member = await realUser(sql, { member: true, totp: true });
}, 60000);
beforeEach(async () => { await restore(); state.client = member.client; });
afterEach(() => vi.unstubAllGlobals());
afterAll(async () => {
  try { await restore?.(); }
  finally { await dropUsers(sql, member ? [member.id] : []); await sql.end({ timeout: 5 }); }
});
async function fixture(current = true) {
  const c = await category(sql, 'Invented F7 annual expense');
  const previous = await plan(sql, [c], Y - 1);
  const currentPlan = current ? await plan(sql, [c], Y) : null;
  return { c, previous, currentPlan };
}
// #199 re-expression (verifier): #189 recognised the carry read by its old `plan_id=eq.<Y−1 plan>` filter; #199 F2 widens
// the carry to every earlier plan year, so the read is now any budget_items request other than the current plan's own.
function priorReads(calls: Call[], currentPlanId: string | undefined) {
  return calls.filter(c => c.table === 'budget_items' && c.url.searchParams.get('plan_id') !== `eq.${currentPlanId}`);
}

describe('#189 audit F7 carry across New Year', () => {
  it('Z1/Z4: no-refund expense and inflow carry in every current month, with all figures and other sections unchanged', async () => {
    const f = await fixture();
    const original = await item(sql, f.currentPlan!.id, f.c, { m: 6, amount: 1234 });
    const b = await seedBank(sql);
    await bankRow(sql, b, 'Invented F7 actual expense', { date: '2027-06-05', categoryId: f.c, amount: 2345 });
    await bankRow(sql, b, 'Invented F7 actual refund', { date: '2027-06-06', categoryId: f.c, amount: 123, direction: 'CRDT' });
    const uncategorised = await bankRow(sql, b, 'Invented F7 uncategorised', { date: '2027-06-07', amount: 77 });
    expect(uncategorised).toBeTruthy();
    await sql`update public.budget_lines set refunded=true,refund_percent=50,refund_delay=1 where id=${f.currentPlan!.lines[0]!}`;
    await sql`update public.budget_line_months set refund_minor=37 where line_id=${f.currentPlan!.lines[0]!}`;
    await approve(sql, f.currentPlan!.id, member.id);
    const baseline = [];
    for (let m = 1; m <= 12; m++) {
      clock(`${key(m)}-15T12:00:00Z`);
      baseline.push(await loadBudgetMonth(key(m)));
    }
    const expense = await item(sql, f.previous.id, f.c, { m: 12, amount: 10001 });
    const inflow = await item(sql, f.previous.id, f.c, { m: 1, amount: 20003, kind: 'wplyw' });
    for (let m = 1; m <= 12; m++) {
      clock(`${key(m)}-15T12:00:00Z`);
      const data = await loadBudgetMonth(key(m));
      expect(data.items.find(i => i.item.id === expense)).toMatchObject({ status: 'zalegla', planYear: Y - 1,
        plannedInMonth: false, pinnedInMonth: false, progress: { plannedMinor: 10001, spentMinor: 0 } });
      expect(data.items.find(i => i.item.id === inflow)).toMatchObject({ status: 'zalegla', planYear: Y - 1,
        progress: { plannedMinor: 20003, receivedMinor: 0 } });
      // Entire view includes figures, refunds, saldo, lines, outside-plan and counters; no field whitelist.
      expect(data.view).toEqual(baseline[m - 1]!.view);
      expect(data.baseline).toEqual(baseline[m - 1]!.baseline);
      expect(data.monthData).toEqual(baseline[m - 1]!.monthData);
      expect(data.items.filter(i => i.item.id === original)).toEqual(baseline[m - 1]!.items);
      expect(new Set(ids(data)).size).toBe(data.items.length);
      const screen = buildBudgetScreen(data, [{ year: Y, status: 'approved' }, { year: Y - 1, status: 'draft' }]);
      const before = buildBudgetScreen(baseline[m - 1]!, [{ year: Y, status: 'approved' }, { year: Y - 1, status: 'draft' }]);
      expect(screen.overdue.map(i => i.key)).toEqual(expect.arrayContaining([expense, inflow]));
      expect({ ...screen, overdue: screen.overdue.filter(i => i.key !== expense && i.key !== inflow) }).toEqual(before);
    }
  });

  it('Z1/Z2: partial payment remains overdue, full payment and hand-realised remove it; unmark restores it', async () => {
    const f = await fixture();
    const id = await item(sql, f.previous.id, f.c, { m: 12, amount: 10001 });
    const b = await seedBank(sql);
    const paid = await bankRow(sql, b, 'Invented partial F7', { date: '2026-12-10', categoryId: f.c, amount: 10000 });
    await pin(sql, paid, id);
    clock('2027-09-15T12:00:00Z');
    expect((await loadBudgetMonth('2027-09')).items[0]).toMatchObject({ status: 'zalegla', progress: { spentMinor: 10000 } });
    const marked = await member.client.rpc('budget_mark_item_realised', { p_item_id: id });
    expect(marked.error).toBeNull();
    expect(ids(await loadBudgetMonth('2027-09'))).not.toContain(id);
    expect((await member.client.rpc('budget_reopen_item', { p_item_id: id })).error).toBeNull();
    expect(ids(await loadBudgetMonth('2027-09'))).toContain(id);
    await sql`update public.transactions set amount_minor=10001 where id=${paid}`;
    expect(ids(await loadBudgetMonth('2027-09'))).not.toContain(id);
  });

  // #199 re-expression (verifier): #189 asserted a Y−2 overdue item never appears; #199 F2 requires the opposite
  // („an item two or more plan years old that is still overdue appears in the current month's ZALEGŁE”).
  // Suggestions and realised items still never leak; non-current months still carry nothing.
  it('Z2: suggestions and realised items never leak, a Y−2 overdue item carries (#199 F2); non-current months do not carry overdue payments', async () => {
    const f = await fixture();
    const overdue = await item(sql, f.previous.id, f.c, { m: 12 });
    const suggestion = await item(sql, f.previous.id, f.c, { suggestion: true });
    const done = await item(sql, f.previous.id, f.c);
    expect((await member.client.rpc('budget_mark_item_realised', { p_item_id: done })).error).toBeNull();
    const old = await plan(sql, [f.c], Y - 2);
    const olderOverdue = await item(sql, old.id, f.c);
    clock('2027-07-15T12:00:00Z');
    expect(ids(await loadBudgetMonth('2027-07'))).toEqual([overdue, olderOverdue].sort());
    for (const m of [1, 6, 8, 12]) {
      const o = await observe(member); state.client = o.client;
      expect(ids(await loadBudgetMonth(key(m)))).toEqual([]);
      expect(priorReads(o.calls, f.currentPlan!.id)).toHaveLength(0);
    }
    expect(new Set([suggestion, done, olderOverdue]).size).toBe(3);
  });

  it('Z2: planned and in-progress own-year controls are not overdue until their year ends', async () => {
    const f = await fixture();
    const planned = await item(sql, f.previous.id, f.c, { m: 12, amount: 100 });
    const progress = await item(sql, f.previous.id, f.c, { m: 12, amount: 100 });
    const b = await seedBank(sql);
    const partial = await bankRow(sql, b, 'Invented F7 progress', { date: '2026-11-10', categoryId: f.c, amount: 1 });
    await pin(sql, partial, progress);
    clock('2026-12-15T12:00:00Z');
    const own = await loadBudgetMonth('2026-12');
    expect(own.items.find(i => i.item.id === planned)!.status).toBe('planowana');
    expect(own.items.find(i => i.item.id === progress)!.status).toBe('w_trakcie');
    expect(buildBudgetScreen(own, [{ year: Y - 1, status: 'draft' }]).overdue).toEqual([]);
    expect(ids(await loadBudgetMonth('2027-01'))).toEqual([]);
    clock('2027-01-01T00:00:00+01:00');
    const carried = await loadBudgetMonth('2027-01');
    expect(ids(carried)).toEqual([planned, progress].sort());
    expect(carried.items.every(i => i.status === 'zalegla')).toBe(true);
  });

  it('Z1/Z2: exact 2027-01-01 midnight Warsaw switches the carry, before UTC New Year', async () => {
    const f = await fixture();
    const id = await item(sql, f.previous.id, f.c, { m: 12 });
    clock('2026-12-31T22:59:59.999Z');
    expect(ids(await loadBudgetMonth('2027-01'))).toEqual([]);
    clock('2026-12-31T23:00:00.000Z');
    const after = await loadBudgetMonth('2027-01');
    expect(after.today).toBe('2027-01-01');
    expect(after.currentMonth).toBe('2027-01');
    expect(ids(after)).toEqual([id]);
  });

  it('Z1: draft Y−1 and no Y plan still show overdue; no Y−1 plan is harmless', async () => {
    const c = await category(sql, 'Invented F7 missing year');
    await plan(sql, [c], Y);
    clock('2027-01-15T12:00:00Z');
    expect(ids(await loadBudgetMonth('2027-01'))).toEqual([]);
    await sql`delete from public.budget_plans where year=${Y}`;
    const previous = await plan(sql, [c], Y - 1); // draft is deliberately not approved.
    const id = await item(sql, previous.id, c, { m: 12 });
    const data = await loadBudgetMonth('2027-01');
    expect(data.state).toBe('no-plan');
    expect(data.view).toBeNull();
    expect(ids(data)).toEqual([id]);
  });

  it('Z3/Z4: refund-in-month, overdue-refund and overdue-payment/pin overlap remain single rows', async () => {
    const f = await fixture();
    const due = await item(sql, f.previous.id, f.c, { m: 12, amount: 10001 });
    const done = await item(sql, f.previous.id, f.c, { m: 12, amount: 5000 });
    await sql`insert into public.budget_item_refunds(item_id,month,amount_minor,year_offset)
      values (${due},1,301,1),(${due},12,199,0),(${done},12,211,0)`;
    const b = await seedBank(sql);
    const oldPaid = await bankRow(sql, b, 'Invented F7 paid before year', { date: '2026-12-10', categoryId: f.c, amount: 5000 });
    await pin(sql, oldPaid, done);
    const partial = await bankRow(sql, b, 'Invented F7 pin in month', { date: '2027-01-02', categoryId: f.c, amount: 1 });
    await pin(sql, partial, due);
    clock('2027-01-15T12:00:00Z');
    const data = await loadBudgetMonth('2027-01');
    expect(ids(data)).toEqual([due, done].sort());
    expect(data.items.find(i => i.item.id === due)).toMatchObject({ status: 'zalegla', plannedInMonth: true, pinnedInMonth: true,
      refundOverdue: true, progress: { refundsPlannedMinor: 500, spentMinor: 1 } });
    expect(data.items.find(i => i.item.id === done)).toMatchObject({ status: 'zrealizowana', refundOverdue: true,
      plannedInMonth: false, pinnedInMonth: false });
    expect(data.view!.figures).toMatchObject({ plannedExpensesMinor: 9700, actualExpensesMinor: 1 });
    // Non-current month still preserves AC30a, without the new overdue-payment reach-back.
    clock('2027-07-15T12:00:00Z');
    const historical = await loadBudgetMonth('2027-01');
    expect(ids(historical)).toEqual([due]);
    expect(historical.view).toEqual(data.view);
  });

  it('Z3: historical no-pin refund month survives when the new current-month carry is off', async () => {
    const f = await fixture(false);
    const id = await item(sql, f.previous.id, f.c, { m: 12 });
    expect((await member.client.rpc('budget_mark_item_realised', { p_item_id: id })).error).toBeNull();
    await sql`insert into public.budget_item_refunds(item_id,month,amount_minor,year_offset) values (${id},1,301,1)`;
    clock('2027-07-15T12:00:00Z');
    const data = await loadBudgetMonth('2027-01');
    expect(ids(data)).toEqual([id]);
    expect(data.items[0]).toMatchObject({ status: 'zrealizowana', plannedInMonth: true, pinnedInMonth: false,
      progress: { refundsPlannedMinor: 301 } });
  });

  it('Z5: bounded small read adds one query and batches progress, not a request per item', async () => {
    const f = await fixture();
    for (let n = 0; n < 3; n++) await item(sql, f.previous.id, f.c, { m: 12 });
    const o = await observe(member); state.client = o.client;
    clock('2027-01-15T12:00:00Z');
    expect((await loadBudgetMonth('2027-01')).items).toHaveLength(3);
    const reads = priorReads(o.calls, f.currentPlan!.id); // #199 re-expression: see priorReads.
    expect(reads).toHaveLength(1);
    expect(reads[0]!.url.searchParams.get('order')).toBe('id.asc');
    expect(reads[0]!.url.searchParams.get('limit')).toBe('1000');
    expect(o.calls).toHaveLength(15);
    expect(trace('F7-three-prior-items', o.calls)).toBe(3);
  });

  it('Z5: one additional paged item read, no per-item request, including the 1001st item', async () => {
    const f = await fixture();
    // 1001 IDs exercise both the row cap and 100-ID progress batches; no real data.
    const rows = await sql.begin(async tx => {
      const rows = await tx<{ id: string }[]>`insert into public.budget_items(plan_id,name,kind,category_id)
        select ${f.previous.id}, 'Invented F7 bulk ' || n, 'wydatek', ${f.c}
        from generate_series(1,1001) g(n) returning id`;
      await tx`insert into public.budget_item_payments(item_id,month,amount_minor)
        select id,12,101 from public.budget_items where plan_id=${f.previous.id}`;
      return rows;
    });
    const o = await observe(member); state.client = o.client;
    clock('2027-01-15T12:00:00Z');
    const data = await loadBudgetMonth('2027-01');
    expect(ids(data)).toEqual(rows.map(r => r.id).sort());
    expect(data.items.every(i => i.status === 'zalegla' && i.progress.kind !== 'mixed-currencies' && i.progress.plannedMinor === 101)).toBe(true);
    const reads = priorReads(o.calls, f.currentPlan!.id); // #199 re-expression: see priorReads.
    expect(reads).toHaveLength(2);
    expect(reads.map(c => c.url.searchParams.get('offset'))).toEqual(['0', '1000']);
    for (const table of ['budget_pins', 'budget_item_payments', 'budget_item_refunds', 'transactions']) {
      const progress = o.calls.filter(c => c.table === table && (c.url.searchParams.has('item_id') || c.url.searchParams.has('budget_pins.item_id')));
      expect(progress, `${table}: 11 chunks, not 1001 requests`).toHaveLength(11);
    }
    expect(o.calls).toHaveLength(56); // 5 shared + 4 current plan + 1 previous refunds + 2 pages + 44 chunks.
    expect(trace('F7-1001-prior-items', o.calls)).toBe(4);
  }, 30000);
});

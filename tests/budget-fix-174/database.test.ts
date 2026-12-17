/**
 * #174 (D1, D4, D5 and the delete paths) against the real local database. Every scenario runs in
 * a transaction that is rolled back (tests/rls/support.ts inRolledBackTransaction), so nothing is
 * committed. Expectations come from the card's words: "a line with a refund switched on cannot move
 * into Drobne — refused with its own code (BU065), nothing changes"; "an unrefunded line moves as
 * today; refund off, then the move works"; "privileges unchanged". Invented values only.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Sql, TransactionSql } from 'postgres';
import { connect, createUser, provision, become, becomeOwner, attempt, inRolledBackTransaction } from '../rls/support.ts';
import { fixture, lineState, refunded } from '../budget-b4b2/support.ts';

let sql: Sql;
beforeAll(async () => { sql = await connect(); });
afterAll(async () => { await sql.end(); });

const run = (fn: (t: TransactionSql) => Promise<unknown>) => inRolledBackTransaction(sql, fn);
const flush = (t: TransactionSql) => t`set constraints budget_category_needs_placement immediate`;
const amounts = (base: number) => Array.from({ length: 12 }, (_, i) => base + i + 1);
const lineAmounts = Array.from({ length: 12 }, (_, i) => (i + 1) * 101); // the shared fixture's m*101

async function setup(t: TransactionSql) {
  const f = await fixture(t as unknown as Sql);
  const member = await createUser(t, 'fix174-member');
  await provision(t, member);
  return { ...f, member };
}
type F = Awaited<ReturnType<typeof setup>>;

/** A Drobne line in the current plan with amounts 700+m (invented). */
async function drobneLine(t: TransactionSql, plan: string): Promise<string> {
  const [d] = await t`insert into public.budget_lines(plan_id,kind) values (${plan},'drobne') returning id`;
  await t`insert into public.budget_line_months(line_id,month,amount_minor) select ${d!.id},m,700+m from generate_series(1,12) g(m)`;
  return d!.id as string;
}

/** A refund switched on with p/n, and non-zero stored refunds in every month (so "refund unchanged" means something). */
async function switchOn(t: TransactionSql, line: string, percent: number, delay: number, refundOf = (m: number) => m * 7) {
  await refunded(t, line, percent, delay);
  for (let m = 1; m <= 12; m++) {
    await t`update public.budget_line_months set refund_minor=${percent === 0 ? 0 : refundOf(m)}, refund_edited=${m === 3} where line_id=${line} and month=${m}`;
  }
}

/** Everything the card says must not change when the move is refused. Read as the owner. */
async function state(t: TransactionSql, f: F) {
  const lines = await t`select l.*, coalesce((select json_agg(m order by m.month) from public.budget_line_months m where m.line_id=l.id),'[]') as months
    from public.budget_lines l where l.plan_id in (${f.plan},${f.next}) order by l.plan_id, l.kind, l.category_id`;
  const members = await t`select * from public.budget_drobne_members where plan_id in (${f.plan},${f.next}) order by category_id`;
  const sides = await t`select * from public.budget_category_sides where plan_id=${f.plan} order by category_id`;
  const log = await t`select * from public.activity_log order by id`;
  return { lines, members, sides, log };
}

function movePayload(f: F, opts: { drobne: number[] | null; next?: { refund: { percent: number; delay: number } | null; refundEdited: boolean[] }; nextYear?: { month: number; refundMinor: number }[] | null; category?: number[] }) {
  const category = opts.category ?? lineAmounts;
  const drobneAfter = (opts.drobne ?? Array(12).fill(0)).map((v, i) => v + category[i]!);
  return {
    basis: {
      category,
      drobne: opts.drobne,
      next: { lineId: f.nextLine, refund: opts.next?.refund ?? null, refundEdited: opts.next?.refundEdited ?? Array(12).fill(false) },
    },
    drobne: drobneAfter,
    nextYear: opts.nextYear ?? null,
  };
}
const moveIn = (t: TransactionSql, f: F, p: unknown, category = f.c) =>
  t`select public.budget_move_drobne(${f.plan},${category},'in',${t.json(p as never)})`;

// ---------------------------------------------------------------------------------------------
describe('D1 the database refuses moving a refunded line into Drobne (BU065), nothing changes', () => {
  // "including 0% / all-zero refund switched on": a refund is on whatever its p and n.
  for (const [percent, delay] of [[50, 2], [0, 0], [0, 6], [100, 0], [1, 6]] as const) {
    for (const withDrobne of [true, false]) {
      it(`p=${percent} n=${delay}, Drobne line ${withDrobne ? 'present' : 'absent'}: BU065, every row and the log unchanged`, () => run(async t => {
        const f = await setup(t);
        const drobne = withDrobne ? await drobneLine(t, f.plan) : null;
        await switchOn(t, f.line, percent, delay);
        // Y+1's line is refunded too, so a refused move that touched next-year refunds would show.
        await switchOn(t, f.nextLine, 40, 2, m => m * 3);
        const p = movePayload(f, {
          drobne: drobne ? amounts(700) : null,
          next: { refund: { percent: 40, delay: 2 }, refundEdited: Array.from({ length: 12 }, (_, i) => i === 2) },
          nextYear: [{ month: 1, refundMinor: 0 }, { month: 2, refundMinor: 0 }],
        });
        const before = await state(t, f);
        await become(t, 'authenticated', f.member);
        const out = await attempt(t, async sp => moveIn(sp, f, p));
        await becomeOwner(t);
        expect(out, out.message ?? '').toMatchObject({ refused: true, code: 'BU065' });
        expect(await state(t, f)).toEqual(before);
      }));
    }
  }

  it('a stale payload computed before the refund was switched on is refused too (BU065), nothing changes', () => run(async t => {
    const f = await setup(t);
    await drobneLine(t, f.plan);
    // The payload the panel would have built while the line had no refund…
    const stale = movePayload(f, { drobne: amounts(700) });
    // …then the other member switches the refund on (amounts untouched, so the basis still matches).
    await switchOn(t, f.line, 50, 1);
    const before = await state(t, f);
    await become(t, 'authenticated', f.member);
    const out = await attempt(t, async sp => moveIn(sp, f, stale));
    await becomeOwner(t);
    expect(out, out.message ?? '').toMatchObject({ refused: true, code: 'BU065' });
    expect(await state(t, f)).toEqual(before);
  }));

  it('BU065 is its own code, not the side change\'s BU056 nor the state\'s BU058', () => run(async t => {
    const f = await setup(t);
    await switchOn(t, f.line, 50, 1);
    await become(t, 'authenticated', f.member);
    const out = await attempt(t, async sp => moveIn(sp, f, movePayload(f, { drobne: null })));
    expect(out.code).toBe('BU065');
    expect(out.code).not.toBe('BU056');
    expect(out.code).not.toBe('BU058');
  }));

  it('the refusal holds at commit too: nothing is left half-written when the transaction ends', () => run(async t => {
    const f = await setup(t);
    await switchOn(t, f.line, 50, 1);
    const before = await state(t, f);
    await become(t, 'authenticated', f.member);
    const out = await attempt(t, async sp => { const r = await moveIn(sp, f, movePayload(f, { drobne: null })); await flush(sp); return r; });
    await becomeOwner(t);
    expect(out.code).toBe('BU065');
    expect(await state(t, f)).toEqual(before);
  }));
});

// ---------------------------------------------------------------------------------------------
describe('D1 direct writes cannot do the move the RPC refuses', () => {
  it('an aal2 member\'s direct DELETE of a refunded Wydatki line → BU065; the line and its months stay', () => run(async t => {
    const f = await setup(t);
    await switchOn(t, f.line, 50, 2);
    const before = await lineState(t, f.line);
    await become(t, 'authenticated', f.member);
    const out = await attempt(t, async sp => sp`delete from public.budget_lines where id=${f.line} returning id`);
    await becomeOwner(t);
    expect(out, out.message ?? '').toMatchObject({ refused: true, code: 'BU065' });
    expect(await lineState(t, f.line)).toEqual(before);
  }));

  it('a direct DELETE + membership INSERT (the move by hand) → BU065 at the DELETE', () => run(async t => {
    const f = await setup(t);
    await drobneLine(t, f.plan);
    await switchOn(t, f.line, 0, 0);
    await become(t, 'authenticated', f.member);
    const out = await attempt(t, async sp => {
      await sp`delete from public.budget_lines where id=${f.line}`;
      const rows = await sp`insert into public.budget_drobne_members values (${f.plan},${f.c}) returning *`;
      await flush(sp); return rows;
    });
    await becomeOwner(t);
    expect(out.code).toBe('BU065');
    expect(await t`select * from public.budget_drobne_members where plan_id=${f.plan}`).toHaveLength(0);
  }));

  it('a multi-row DELETE that includes one refunded line is refused whole: no line goes', () => run(async t => {
    const f = await setup(t);
    await switchOn(t, f.otherLine, 50, 1);
    await become(t, 'authenticated', f.member);
    const out = await attempt(t, async sp => sp`delete from public.budget_lines where plan_id=${f.plan} and kind='category' returning id`);
    await becomeOwner(t);
    expect(out.code).toBe('BU065');
    expect(await t`select id from public.budget_lines where plan_id=${f.plan}`).toHaveLength(3);
  }));

  it('the guard cannot be dodged: re-siding (BU056), re-keying (42501), dropping the side row (23503), replica role (42501)', () => run(async t => {
    const f = await setup(t);
    await switchOn(t, f.line, 50, 1);
    await become(t, 'authenticated', f.member);
    const side = await attempt(t, async sp => sp`update public.budget_category_sides set side='poza_planem' where plan_id=${f.plan} and category_id=${f.c} returning *`);
    const kind = await attempt(t, async sp => sp`update public.budget_lines set category_id=${f.spare} where id=${f.line} returning id`);
    const dropSide = await attempt(t, async sp => sp`delete from public.budget_category_sides where plan_id=${f.plan} and category_id=${f.c} returning *`);
    const replica = await attempt(t, async sp => sp`set local session_replication_role = replica`.then(() => []));
    await becomeOwner(t);
    expect(side.code).toBe('BU056');
    expect(kind.code).toBe('42501');
    expect(dropSide.refused).toBe(true);
    expect(replica.refused).toBe(true);
    expect((await lineState(t, f.line))!.refund).toEqual({ percent: 50, delay: 1 });
  }));

  it('refund switched off first (months zeroed, then the line), then the hand move is allowed and commits legally', () => run(async t => {
    const f = await setup(t);
    const drobne = await drobneLine(t, f.plan);
    await switchOn(t, f.line, 50, 2);
    await become(t, 'authenticated', f.member);
    const out = await attempt(t, async sp => {
      await sp`update public.budget_line_months set refund_minor=0 where line_id=${f.line}`;
      await sp`update public.budget_lines set refunded=false, refund_percent=null, refund_delay=null where id=${f.line}`;
      const rows = await sp`delete from public.budget_lines where id=${f.line} returning id`;
      await sp`insert into public.budget_drobne_members values (${f.plan},${f.c})`;
      for (let m = 1; m <= 12; m++) await sp`update public.budget_line_months set amount_minor=amount_minor+${m * 101} where line_id=${drobne} and month=${m}`;
      await flush(sp); return rows;
    });
    expect(out, out.message ?? '').toMatchObject({ refused: false, rowCount: 1 });
  }));
});

// ---------------------------------------------------------------------------------------------
describe('D4 an unrefunded line moves into and out of Drobne exactly as today', () => {
  it('in: Drobne gains each month, the line and its months go, the membership appears; out: zero line, Drobne kept', () => run(async t => {
    const f = await setup(t);
    const drobne = await drobneLine(t, f.plan);
    await become(t, 'authenticated', f.member);
    const inOut = await attempt(t, async sp => { const r = await moveIn(sp, f, movePayload(f, { drobne: amounts(700) })); await flush(sp); return r; });
    expect(inOut.refused, inOut.message ?? '').toBe(false);
    await becomeOwner(t);
    const expected = Array.from({ length: 12 }, (_, i) => 700 + (i + 1) + (i + 1) * 101);
    expect((await lineState(t, drobne))!.months.map(m => m.amountMinor)).toEqual(expected);
    expect(await lineState(t, f.line)).toBeNull();
    expect(await t`select 1 from public.budget_line_months where line_id=${f.line}`).toHaveLength(0);
    expect(await t`select category_id from public.budget_drobne_members where plan_id=${f.plan}`).toEqual([{ category_id: f.c }]);

    await become(t, 'authenticated', f.member);
    // The first flush left the check immediate for the transaction; a real request starts deferred.
    await t`set constraints budget_category_needs_placement deferred`;
    const back = await attempt(t, async sp => {
      const r = await sp`select public.budget_move_drobne(${f.plan},${f.c},'out',${sp.json({ basis: { category: null, drobne: expected, next: { lineId: f.nextLine, refund: null, refundEdited: Array(12).fill(false) } }, category: Array(12).fill(0), nextYear: null } as never)})`;
      await flush(sp); return r;
    });
    expect(back.refused, back.message ?? '').toBe(false);
    await becomeOwner(t);
    const [line] = await t`select id, refunded from public.budget_lines where plan_id=${f.plan} and category_id=${f.c}`;
    expect(line!.refunded).toBe(false);
    expect((await lineState(t, line!.id))!.months.map(m => m.amountMinor)).toEqual(Array(12).fill(0));
    expect((await lineState(t, drobne))!.months.map(m => m.amountMinor)).toEqual(expected);
  }));

  it('in for the first member creates Drobne with the line\'s amounts (no Drobne line before)', () => run(async t => {
    const f = await setup(t);
    await become(t, 'authenticated', f.member);
    const out = await attempt(t, async sp => { const r = await moveIn(sp, f, movePayload(f, { drobne: null })); await flush(sp); return r; });
    expect(out.refused, out.message ?? '').toBe(false);
    await becomeOwner(t);
    const [d] = await t`select id from public.budget_lines where plan_id=${f.plan} and kind='drobne'`;
    expect((await lineState(t, d!.id))!.months.map(m => m.amountMinor)).toEqual(lineAmounts);
  }));

  it('in with Y+1 refunded: Y+1\'s first n unedited refunds follow the payload, as before', () => run(async t => {
    const f = await setup(t);
    await switchOn(t, f.nextLine, 40, 2, m => m * 3); // month 3 is the hand-edited one, outside 1..2
    await become(t, 'authenticated', f.member);
    const p = movePayload(f, { drobne: null, next: { refund: { percent: 40, delay: 2 }, refundEdited: Array.from({ length: 12 }, (_, i) => i === 2) }, nextYear: [{ month: 1, refundMinor: 0 }, { month: 2, refundMinor: 0 }] });
    const out = await attempt(t, async sp => { const r = await moveIn(sp, f, p); await flush(sp); return r; });
    expect(out.refused, out.message ?? '').toBe(false);
    await becomeOwner(t);
    expect((await lineState(t, f.nextLine))!.months.map(m => m.refundMinor)).toEqual([0, 0, 9, 12, 15, 18, 21, 24, 27, 30, 33, 36]);
  }));

  it('another category\'s unrefunded line moves in while the plan holds a refunded line', () => run(async t => {
    const f = await setup(t);
    await switchOn(t, f.line, 50, 2);
    await become(t, 'authenticated', f.member);
    const p = movePayload(f, { drobne: null });
    p.basis.next = { lineId: (await t`select l.id from public.budget_lines l where l.plan_id=${f.next} and l.category_id=${f.other}`)[0]!.id, refund: null, refundEdited: Array(12).fill(false) };
    const out = await attempt(t, async sp => { const r = await moveIn(sp, f, p, f.other); await flush(sp); return r; });
    expect(out.refused, out.message ?? '').toBe(false);
    await becomeOwner(t);
    expect(await lineState(t, f.otherLine)).toBeNull();
    expect((await lineState(t, f.line))!.refund).toEqual({ percent: 50, delay: 2 });
  }));

  it('a Drobne member cannot carry a refund at all, so "out" never meets a refunded line', () => run(async t => {
    const f = await setup(t);
    await drobneLine(t, f.plan);
    await t`delete from public.budget_lines where id=${f.line}`;
    await t`insert into public.budget_drobne_members values (${f.plan},${f.c})`;
    await become(t, 'authenticated', f.member);
    const own = await attempt(t, async sp => sp`insert into public.budget_lines(plan_id,kind,category_id,refunded,refund_percent,refund_delay) values (${f.plan},'category',${f.c},true,50,1) returning id`);
    expect(own.refused).toBe(true);
    // The Drobne line itself can never be refunded either (B1's check).
    const d = await attempt(t, async sp => sp`update public.budget_lines set refunded=true, refund_percent=10, refund_delay=1 where plan_id=${f.plan} and kind='drobne' returning id`);
    expect(d.refused).toBe(true);
  }));
});

// ---------------------------------------------------------------------------------------------
describe('Delete paths: every legitimate removal of budget_lines rows still works with a refunded line present', () => {
  it('inventory: the only public function whose body deletes budget_lines / budget_plans / sides is budget_move_drobne', async () => {
    const rows = await sql`select p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.prosrc ~* 'delete[[:space:]]+from[[:space:]]+(public[.])?budget_(lines|plans|category_sides)' order by 1`;
    expect(rows.map(r => r.proname)).toEqual(['budget_move_drobne']);
  });

  it('postgres deletes a draft plan holding a refunded Wydatki line: the cascade passes, every line and month goes', () => run(async t => {
    const f = await setup(t);
    await drobneLine(t, f.plan);
    await switchOn(t, f.line, 50, 2);
    await switchOn(t, f.otherLine, 0, 0);
    const out = await attempt(t, async sp => sp`delete from public.budget_plans where id=${f.plan} returning id`);
    expect(out, out.message ?? '').toMatchObject({ refused: false, rowCount: 1 });
    expect(await t`select 1 from public.budget_lines where plan_id=${f.plan}`).toHaveLength(0);
    expect(await t`select 1 from public.budget_line_months where line_id in (${f.line},${f.otherLine})`).toHaveLength(0);
  }));

  it('postgres deletes several draft plans at once (Y-1..Y+1, each with a refunded line): passes', () => run(async t => {
    const f = await setup(t);
    await switchOn(t, f.previous, 50, 2);
    await switchOn(t, f.line, 50, 2);
    await switchOn(t, f.nextLine, 50, 2);
    const out = await attempt(t, async sp => sp`delete from public.budget_plans where id in (${f.prev},${f.plan},${f.next}) returning id`);
    expect(out, out.message ?? '').toMatchObject({ refused: false, rowCount: 3 });
  }));

  it('a member retires (deactivate_category) and restores a category with a refunded line: no line is deleted, both pass', () => run(async t => {
    const f = await setup(t);
    await switchOn(t, f.line, 50, 2);
    await become(t, 'authenticated', f.member);
    // #180 S1 re-expression: "Zapomnij" carries the pair count the sheet showed (as of this statement).
    const off = await attempt(t, async sp => { const r = await sp`select public.deactivate_category(${f.c}, null, true,
      (select count(*)::int from public.merchant_categories where category_id = ${f.c}))`; await flush(sp); return r; });
    expect(off.refused, off.message ?? '').toBe(false);
    const on = await attempt(t, async sp => { const r = await sp`select public.restore_category(${f.c})`; await flush(sp); return r; });
    expect(on.refused, on.message ?? '').toBe(false);
    await becomeOwner(t);
    expect((await lineState(t, f.line))!.refund).toEqual({ percent: 50, delay: 2 });
  }));

  it('a member changes another category\'s side (budget_set_side) while a refunded line exists: passes', () => run(async t => {
    const f = await setup(t);
    await switchOn(t, f.line, 50, 2);
    await become(t, 'authenticated', f.member);
    const out = await attempt(t, async sp => { const r = await sp`select public.budget_set_side(${f.plan},${f.other},'przychody')`; await flush(sp); return r; });
    expect(out.refused, out.message ?? '').toBe(false);
  }));

  it('a member deletes an unrefunded line directly: the BEFORE DELETE guard lets it through (only BU062\'s end-state rule remains)', () => run(async t => {
    const f = await setup(t);
    await switchOn(t, f.otherLine, 50, 2);
    await become(t, 'authenticated', f.member);
    const out = await attempt(t, async sp => sp`delete from public.budget_lines where id=${f.line} returning id`);
    expect(out, out.message ?? '').toMatchObject({ refused: false, rowCount: 1 });
  }));

  it('postgres repair: a refunded line on a non-Wydatki side (a repair-only shape) can still be deleted', () => run(async t => {
    const f = await setup(t);
    await t`delete from public.budget_lines where id=${f.line}`;
    await t`update public.budget_category_sides set side='przychody' where plan_id=${f.plan} and category_id=${f.c}`;
    await t`insert into public.budget_lines(plan_id,kind,category_id,refunded,refund_percent,refund_delay) values (${f.plan},'category',${f.c},true,50,2)`;
    const out = await attempt(t, async sp => sp`delete from public.budget_lines where plan_id=${f.plan} and category_id=${f.c} returning id`);
    expect(out, out.message ?? '').toMatchObject({ refused: false, rowCount: 1 });
  }));

  it('postgres direct DELETE of a refunded Wydatki line is now refused too (BU065) — recorded as a behaviour change for repair access', () => run(async t => {
    const f = await setup(t);
    await switchOn(t, f.line, 50, 2);
    const out = await attempt(t, async sp => sp`delete from public.budget_lines where id=${f.line} returning id`);
    expect(out.code).toBe('BU065');
  }));

  it('TRUNCATE (the suites\' wipe and snapshot restore) is not a row DELETE and still clears refunded lines', () => run(async t => {
    const f = await setup(t);
    await switchOn(t, f.line, 50, 2);
    const out = await attempt(t, async sp => { await sp`set local session_replication_role = replica`; await sp`truncate public.budget_plans cascade`; return []; });
    expect(out.refused, out.message ?? '').toBe(false);
  }));
});

// ---------------------------------------------------------------------------------------------
describe('D5 privileges', () => {
  it('guard_budget_refunded_line_delete: definer, empty search_path, no EXECUTE for PUBLIC/anon/authenticated/service_role', async () => {
    const [fn] = await sql`select p.prosecdef, p.proconfig, p.proacl::text as acl,
        has_function_privilege('anon',p.oid,'execute') as anon, has_function_privilege('authenticated',p.oid,'execute') as member,
        has_function_privilege('service_role',p.oid,'execute') as service
      from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='guard_budget_refunded_line_delete'`;
    expect(fn).toMatchObject({ prosecdef: true, anon: false, member: false, service: false });
    expect(fn!.proconfig).toEqual(['search_path=""']);
    expect(fn!.acl).toBe('{postgres=X/postgres}');
  });

  it('budget_move_drobne keeps its grants: invoker, empty search_path, EXECUTE for authenticated only', async () => {
    const [fn] = await sql`select p.prosecdef, p.proconfig, p.proacl::text as acl
      from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='budget_move_drobne'`;
    expect(fn).toMatchObject({ prosecdef: false, acl: '{postgres=X/postgres,authenticated=X/postgres}' });
    expect(fn!.proconfig).toEqual(['search_path=""']);
  });

  it('the trigger is BEFORE DELETE FOR EACH ROW on budget_lines and enabled', async () => {
    const [tg] = await sql`select tgenabled, pg_get_triggerdef(oid) as def from pg_trigger where tgname='budget_lines_refunded_delete' and tgrelid='public.budget_lines'::regclass`;
    expect(tg!.tgenabled).toBe('O');
    expect(tg!.def).toBe('CREATE TRIGGER budget_lines_refunded_delete BEFORE DELETE ON public.budget_lines FOR EACH ROW EXECUTE FUNCTION guard_budget_refunded_line_delete()');
  });

  it('a non-member, an aal1 member and anon cannot reach the RPC (42501) — the refusal is not a new information leak', () => run(async t => {
    const f = await setup(t);
    const outsider = await createUser(t, 'fix174-outsider');
    await switchOn(t, f.line, 50, 1);
    for (const [role, user, aal] of [['authenticated', outsider, 'aal2'], ['authenticated', f.member, 'aal1'], ['anon', null, 'aal2']] as const) {
      await become(t, role, user, aal);
      const out = await attempt(t, async sp => moveIn(sp, f, movePayload(f, { drobne: null })));
      await becomeOwner(t);
      expect(out.code, `${role}/${aal}`).toBe('42501');
    }
  }));
});

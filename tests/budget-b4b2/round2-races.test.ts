/** Real local READ COMMITTED interleavings. Committed invented fixtures are snapshot/restored. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { TransactionSql } from 'postgres';
import { connect, become, createUser, provision } from '../rls/support.ts';
import { snapshotPublic, dropUsers } from '../support/real-household.ts';
import { fixture, lineState, type Fixture } from './support.ts';

const sql = await connect();
let restore: () => Promise<void>, f: Fixture, member: string;
const gate = () => { let open!: () => void; const promise = new Promise<void>(resolve => { open = resolve; }); return { open, promise }; };
const result = (p: Promise<unknown>) => p.then(() => 'ok', (e: { code?: string }) => e.code ?? 'unknown');
async function asMember(t: TransactionSql) {
  await t`set local statement_timeout='8s'`; await t`set local deadlock_timeout='100ms'`;
  await become(t, 'authenticated', member);
}
beforeAll(async () => { restore = await snapshotPublic(sql); });
beforeEach(async () => {
  f = await sql.begin(async t => fixture(t as unknown as typeof sql));
  member = await sql.begin(async t => { const u = await createUser(t, 'invented-r2-race'); await provision(t, u); return u; });
});
afterEach(async () => { await restore(); await dropUsers(sql, [member]); });
afterAll(async () => { await sql.end(); });

describe('round 2 restore and side-lock races', () => {
  it('retired line DELETE waits to commit while category restore commits: BU062 prevents an active orphan', async () => {
    await sql`update public.categories set active=false where id=${f.c}`;
    const deleted = gate(), release = gate();
    const deletion = result(sql.begin(async t => {
      await asMember(t); await t`delete from public.budget_lines where id=${f.line}`;
      deleted.open(); await release.promise; // Actual COMMIT, not just SET CONSTRAINTS.
    }));
    try {
      await deleted.promise;
      await sql.begin(async t => { await asMember(t); await t`select public.restore_category(${f.c})`; });
    } finally { release.open(); }
    expect(await deletion).toBe('BU062');
    expect((await sql`select active from public.categories where id=${f.c}`)[0]!.active).toBe(true);
    expect(await lineState(sql, f.line)).not.toBeNull();
  });
  it('retired DELETE commits first; restore re-adds twelve zero months, not the deleted amounts', async () => {
    await sql`update public.categories set active=false where id=${f.c}`;
    await sql.begin(async t => { await asMember(t); await t`delete from public.budget_lines where id=${f.line}`; });
    await sql.begin(async t => { await asMember(t); await t`select public.restore_category(${f.c})`; });
    const [l] = await sql`select id from public.budget_lines where plan_id=${f.plan} and category_id=${f.c}`;
    expect((await lineState(sql, l!.id))!.months.map(m => m.amountMinor)).toEqual(Array(12).fill(0));
  });
  for (const kind of ['refunded', 'drobne']) it(`INSERT ${kind} queues behind side UPDATE, then refuses the committed income side`, async () => {
    await sql`delete from public.budget_lines where id=${f.line}`;
    const locked = gate(), release = gate(), started = gate();
    const siding = result(sql.begin(async t => {
      await asMember(t); await t`update public.budget_category_sides set side='przychody' where plan_id=${f.plan} and category_id=${f.c}`;
      locked.open(); await release.promise;
    }));
    await locked.promise;
    let finished = false;
    const insertion = result(sql.begin(async t => {
      await asMember(t); started.open();
      if (kind === 'refunded') await t`insert into public.budget_lines(plan_id,kind,category_id,refunded,refund_percent,refund_delay) values (${f.plan},'category',${f.c},true,50,2)`;
      else await t`insert into public.budget_drobne_members values (${f.plan},${f.c})`;
    })).then(out => { finished = true; return out; });
    try {
      await started.promise;
      // Observe the lock wait in pg_stat_activity, rather than infer it from a sleep.
      // The SQL pool's two connections are busy, so use an independent local observer.
      const observer = await connect();
      try {
        let waits = 0;
        for (let i = 0; i < 100 && !waits; i++) {
          const [r] = await observer`select count(*)::int as n from pg_stat_activity where datname=current_database() and wait_event_type='Lock' and query like 'insert into public.budget_%'`;
          waits = r!.n; if (!waits) await new Promise(resolve => setTimeout(resolve, 10));
        }
        expect(waits).toBeGreaterThan(0); expect(finished).toBe(false);
      } finally { await observer.end(); }
    } finally { release.open(); }
    expect(await siding).toBe('ok'); expect(await insertion).toBe(kind === 'refunded' ? 'BU057' : 'BU055');
  });
  it('restore holding category/side versus direct DELETE holding line: deadlock aborts one transaction, never an active orphan', async () => {
    await sql`update public.categories set active=false where id=${f.c}`;
    const restored = gate(), deleted = gate();
    const restoration = result(sql.begin(async t => {
      await asMember(t); await t`select public.restore_category(${f.c})`;
      restored.open(); await deleted.promise;
      await t`update public.budget_lines set mode='last_year' where id=${f.line}`;
    }));
    await restored.promise;
    const deletion = result(sql.begin(async t => {
      await asMember(t); await t`delete from public.budget_lines where id=${f.line}`;
      deleted.open(); await t`set constraints budget_category_needs_placement immediate`;
    }));
    const outcomes = await Promise.all([restoration, deletion]);
    expect(outcomes.filter(o => o === '40P01')).toHaveLength(1);
    expect(outcomes.filter(o => o === 'ok')).toHaveLength(1);
    const [c] = await sql`select active from public.categories where id=${f.c}`;
    if (c!.active) expect(await lineState(sql, f.line)).not.toBeNull();
  }, 15000);
});

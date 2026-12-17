/** Two real sessions on invented committed fixtures. Data restored and users explicitly removed in finally. */
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Sql, TransactionSql } from 'postgres';
import { become, becomeOwner, connect } from '../rls/support.ts';
import { snapshotPublic } from '../support/real-household.ts';
import { add, parts, whole } from '../part-comments-db/support.ts';
import { cleared, fixture, rpc, save, state, version, type Fixture } from './support.ts';
let sql: Sql;
beforeAll(async () => { sql = await connect(); });
afterAll(async () => { if (sql) await sql.end({ timeout: 5 }); });
async function publicDigest() {
  const result: Record<string, string> = {};
  for (const t of await sql`select tablename from pg_tables where schemaname='public' order by tablename`) {
    const [row] = await sql.unsafe(`select md5(coalesce(string_agg(to_jsonb(t)::text, E'\n' order by to_jsonb(t)::text),'')) digest from public."${t.tablename}" t`);
    result[t.tablename] = row!.digest;
  }
  return result;
}
async function committed(body: (f: Fixture) => Promise<void>) {
  const before = await publicDigest(); const restore = await snapshotPublic(sql); let f: Fixture | undefined;
  try {
    f = await sql.begin(async tx => {
      const h = await fixture(tx); await save(tx, h);
      await tx`delete from public.transaction_cleared where transaction_id=${h.transactionId}`;
      return h;
    });
    await body(f);
  } finally {
    await restore();
    if (f) {
      const ids = [f.memberId, f.b, f.outsiderId];
      await sql.begin(async tx => {
        await tx`delete from public.household_members where user_id in ${tx(ids)}`;
        await tx`delete from auth.users where id in ${tx(ids)}`;
      });
      expect(await sql`select id from auth.users where id in ${sql(ids)}`).toEqual([]);
    }
    expect(await publicDigest(), 'all public rows restored after committed race fixture').toEqual(before);
  }
}
type Outcome<T> = { ok: true; value: T } | { ok: false; code: string };
async function outcome<T>(p: Promise<T>): Promise<Outcome<T>> {
  try { return { ok: true, value: await p }; } catch (e) { return { ok: false, code: (e as {code: string}).code }; }
}
async function race<A, B>(first: (tx: TransactionSql) => Promise<A>, second: (tx: TransactionSql) => Promise<B>) {
  let ready!: () => void, release!: () => void;
  const started = new Promise<void>(r => { ready = r; }), gate = new Promise<void>(r => { release = r; });
  let pid1 = 0, pid2 = 0, done = false, blocked = false;
  const one = outcome(sql.begin(async tx => {
    await tx`set local statement_timeout='4s'`;
    pid1 = (await tx`select pg_backend_pid() pid`)[0]!.pid;
    try { return await first(tx); } finally { ready(); await gate; }
  }) as Promise<A>);
  await started;
  const two = outcome(sql.begin(async tx => {
    await tx`set local statement_timeout='4s'`;
    pid2 = (await tx`select pg_backend_pid() pid`)[0]!.pid;
    return second(tx);
  }) as Promise<B>).finally(() => { done = true; });
  try {
    const deadline = Date.now() + 2500;
    while (!done && Date.now() < deadline) {
      if (pid2 && (await sql`select pg_blocking_pids(${pid2}) pids`)[0]!.pids.includes(pid1)) { blocked = true; break; }
      await new Promise(r => setTimeout(r, 10));
    }
  } finally { release(); }
  return { first: await one, second: await two, blocked };
}
for (const key of ['extra', 'remainder'] as const) for (const existing of [false, true]) {
  it(`AC12/§7: two members ${existing ? 'update' : 'first save'} ${key}, second FH013, no lost update`, async () => committed(async f => {
    const part = key === 'extra' ? f.part : null;
    if (existing) await sql.begin(tx => add(tx, f, part, 'Original', f.b));
    const expected = await sql.begin(tx => version(tx, f, part));
    let winnerState: Awaited<ReturnType<typeof state>> | undefined;
    const r = await race(async tx => {
      const value = await rpc(tx, f, part, 'First wins', expected ?? null);
      winnerState = await state(tx, f); return value;
    }, tx => rpc(tx, f, part, 'Second must not overwrite', expected ?? null, f.b));
    expect(r.first.ok).toBe(true); expect(r.blocked, 'positive observation of lock contention').toBe(true);
    expect(r.second).toEqual({ ok: false, code: 'FH013' });
    expect(await sql.begin(tx => state(tx, f))).toEqual(winnerState);
    expect((await sql.begin(tx => parts(tx, f.transactionId)))[0]).toMatchObject({ body: 'First wins', updated_by: f.memberId });
    expect(await sql.begin(tx => cleared(tx, f))).toEqual([f.memberId]);
  }));
}
for (const path of ['member', 'bank'] as const) for (const order of ['deletion-first', 'save-first'] as const) {
  it(`AC79/§7: ${path} removes part racing read-mode save (${order}); no lost text or orphan`, async () => committed(async f => {
    const deletion = async (tx: TransactionSql) => {
      if (path === 'member') await save(tx, f, []);
      else {
        await become(tx, 'service_role', null);
        await tx`update public.transactions set amount_minor=40 where id=${f.transactionId}`;
        await becomeOwner(tx);
      }
    };
    const saving = (tx: TransactionSql) => rpc(tx, f, f.part, 'Concurrent typed\nline', null, f.b);
    const r = order === 'deletion-first' ? await race(deletion, saving) : await race(saving, deletion);
    expect(r.first.ok).toBe(true); expect(r.second.ok).toBe(true); expect(r.blocked).toBe(true);
    const w = await sql.begin(tx => whole(tx, f.transactionId));
    expect(w!.body).toBe(`${f.names.part}: Concurrent typed\nline`);
    expect(w!.updated_by).toBe(path === 'member' && order === 'save-first' ? f.memberId : f.b);
    expect(await sql.begin(tx => parts(tx, f.transactionId))).toEqual([]);
    expect(await sql`select * from public.transaction_split_parts where transaction_id=${f.transactionId}`).toEqual([]);
  }));
}

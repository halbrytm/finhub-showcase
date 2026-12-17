/** Expectations come from AC9–12, AC69–72, AC79 and §6–8, not from the RPC implementation. */
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Sql } from 'postgres';
import { attempt, become, becomeOwner, connect } from '../rls/support.ts';
import { add, parts, setWhole, whole } from '../part-comments-db/support.ts';
import { cleared, rpc, run, save, state, version } from './support.ts';
let sql: Sql;
beforeAll(async () => { sql = await connect(); });
afterAll(async () => { if (sql) await sql.end({ timeout: 5 }); });

for (const key of ['extra', 'remainder'] as const) {
  it(`AC9/10/69/70: ${key} trimmed create, second-member update and whitespace delete; writer author/time and log`, async () => run(sql, async (tx, f) => {
    const part = key === 'extra' ? f.part : null;
    const [clock] = await tx`select now() at`;
    const created = await rpc(tx, f, part, ' \tFirst\nline\r\n ');
    expect(created).toMatchObject({ transaction_id: f.transactionId, part, body: 'First\nline', updated_by: f.memberId });
    const [row] = await parts(tx, f.transactionId);
    expect(row!.updated_at).toEqual(clock!.at);
    expect(await cleared(tx, f)).toEqual([f.memberId]);
    const oldVersion = await version(tx, f, part);
    const updated = await rpc(tx, f, part, '\tSecond text\n', oldVersion, f.b);
    expect(updated).toMatchObject({ id: row!.id, body: 'Second text', updated_by: f.b });
    expect((await parts(tx, f.transactionId))[0]!.updated_at).toEqual(clock!.at);
    expect(await cleared(tx, f)).toEqual([f.memberId, f.b].sort());
    // Remove B's mark so a delete cannot borrow the preceding update's clearing.
    await tx`delete from public.transaction_cleared where transaction_id=${f.transactionId} and user_id=${f.b}`;
    expect(await rpc(tx, f, part, ' \n\r\t ', await version(tx, f, part), f.b)).toBeNull();
    expect(await parts(tx, f.transactionId)).toEqual([]);
    expect(await cleared(tx, f)).toEqual([f.memberId, f.b].sort());
    const logs = await tx`select * from public.activity_log where entity='part_comment' and entity_id=${row!.id} order by id`;
    expect(logs.map(l => [l.action, l.field])).toEqual([['insert', null], ['update', 'body'], ['update', 'updated_by'], ['delete', null]]);
    expect(logs[0]).toMatchObject({ actor: f.memberId, old_value: null, new_value: { part, transaction_id: f.transactionId, body: 'First\nline' } });
    expect(logs[1]).toMatchObject({ actor: f.b, old_value: 'First\nline', new_value: 'Second text' });
    expect(logs[2]).toMatchObject({ actor: f.b, old_value: f.memberId, new_value: f.b });
    expect(logs[3]).toMatchObject({ actor: f.b, old_value: { part, transaction_id: f.transactionId, body: 'Second text' }, new_value: null });
    for (const log of logs) expect(log.at).toEqual(clock!.at);
  }));
}

it('AC9/§6: an update replaces historical author/time explicitly, rather than relying on owner-bypassed triggers', async () => run(sql, async (tx, f) => {
  await add(tx, f, f.part, 'Old', f.b, '2001-02-03T04:05:06Z');
  const v = await version(tx, f, f.part);
  await rpc(tx, f, f.part, 'New', v);
  const [row] = await parts(tx, f.transactionId);
  expect(row!.updated_by).toBe(f.memberId);
  expect(row!.updated_at).toEqual((await tx`select now() at`)[0]!.at);
}));

for (const char of ['a', '😀']) for (const key of ['extra', 'remainder', 'vanished'] as const) {
  it(`AC11: 500/501 code points after trim, ${key}, ${char}`, async () => run(sql, async (tx, f) => {
    const part = key === 'extra' ? f.part : key === 'remainder' ? null : f.next;
    await rpc(tx, f, part, ` \t${char.repeat(500)}\r\n`);
    if (key !== 'vanished') expect((await parts(tx, f.transactionId))[0]!.body).toBe(char.repeat(500));
    else expect((await whole(tx, f.transactionId))!.body).toBe(`${f.names.next}: ${char.repeat(500)}`);
    const before = await state(tx, f);
    const expected = (await version(tx, f, part)) ?? null;
    const result = await attempt(tx, sp => rpc(sp, f, part, ` ${char.repeat(501)} `, expected).then(() => []));
    expect(result.code).toBe('23514');
    expect(await state(tx, f)).toEqual(before);
  }));
}

for (const body of ['replacement', ' \n\t ']) for (const key of ['extra', 'remainder'] as const) {
  it(`AC12: stale ${key} ${body.trim() ? 'update' : 'delete'} refuses FH013 without any mutation`, async () => run(sql, async (tx, f) => {
    const part = key === 'extra' ? f.part : null;
    await add(tx, f, part, 'Stored newer text', f.b);
    const before = await state(tx, f);
    const result = await attempt(tx, sp => rpc(sp, f, part, body, '2000-01-01T00:00:00Z').then(() => []));
    expect(result.code).toBe('FH013');
    expect(await state(tx, f)).toEqual(before);
  }));
}
it('AC12: null expected cannot overwrite an existing comment; stale expected cannot resurrect a deleted one', async () => run(sql, async (tx, f) => {
  await add(tx, f, f.part, 'Keep');
  let before = await state(tx, f);
  expect((await attempt(tx, sp => rpc(sp, f, f.part, 'No version').then(() => []))).code).toBe('FH013');
  expect(await state(tx, f)).toEqual(before);
  await tx`delete from public.transaction_part_comments where transaction_id=${f.transactionId}`;
  before = await state(tx, f);
  expect((await attempt(tx, sp => rpc(sp, f, f.part, 'Resurrect', '2000-01-01Z').then(() => []))).code).toBe('FH013');
  expect(await state(tx, f)).toEqual(before);
}));

it('AC71: closed month still permits create, update and delete without touching transaction or split', async () => run(sql, async (tx, f) => {
  const [d] = await tx`select (date_trunc('month', now() at time zone 'Europe/Warsaw') - interval '2 months')::date::text as date_value`;
  await tx`update public.transactions set transaction_date_resolved=${d!.date_value}::date where id=${f.transactionId}`;
  await tx`insert into public.closed_months(month,closed_by) values (${d!.date_value}::date,${f.memberId})`;
  const before = await state(tx, f);
  await rpc(tx, f, f.part, 'Closed month');
  await rpc(tx, f, f.part, 'Changed', await version(tx, f, f.part));
  await rpc(tx, f, f.part, '', await version(tx, f, f.part));
  const after = await state(tx, f);
  expect(after.transaction).toEqual(before.transaction); expect(after.parts).toEqual(before.parts);
  expect(after.comments).toEqual([]); expect(await cleared(tx, f)).toEqual([f.memberId]);
}));

for (const caller of ['outsider', 'aal1', 'anon', 'service_role'] as const) {
  it(`AC72: ${caller} cannot save, replace, delete or append; nothing changes`, async () => run(sql, async (tx, f) => {
    await add(tx, f, f.part, 'Protected');
    const before = await state(tx, f);
    for (const [part, body] of [[f.part, 'Replacement'], [f.part, ''], [f.next, 'Append'], [null, 'Remainder']] as const) {
      await become(tx, caller === 'anon' || caller === 'service_role' ? caller : 'authenticated',
        caller === 'outsider' ? f.outsiderId : caller === 'aal1' ? f.memberId : null, caller === 'aal1' ? 'aal1' : 'aal2');
      const result = await attempt(tx, sp => sp`select public.save_part_comment(${f.transactionId},${part}::uuid,${body},null)`);
      expect(result.code).toBe('42501');
      await becomeOwner(tx); expect(await state(tx, f)).toEqual(before);
    }
    // Bad inputs must not be probed before membership; in particular aal1/non-member get 42501, not 22023.
    await become(tx, caller === 'anon' || caller === 'service_role' ? caller : 'authenticated',
      caller === 'outsider' ? f.outsiderId : caller === 'aal1' ? f.memberId : null, caller === 'aal1' ? 'aal1' : 'aal2');
    expect((await attempt(tx, sp => sp`select public.save_part_comment(null,null,null)`)).code).toBe('42501');
    await becomeOwner(tx); expect(await state(tx, f)).toEqual(before);
  }));
}

it('§7/AC72: definer has empty search_path, membership FIRST, and execute for authenticated only', async () => {
  const [fn] = await sql`select prosecdef,proconfig,prosrc,
    has_function_privilege('anon',oid,'execute') anon,
    has_function_privilege('authenticated',oid,'execute') authenticated,
    has_function_privilege('service_role',oid,'execute') service
    from pg_proc where oid='public.save_part_comment(uuid,uuid,text,timestamptz)'::regprocedure`;
  expect(fn).toMatchObject({ prosecdef: true, proconfig: ['search_path=""'], anon: false, authenticated: true, service: false });
  const code = fn!.prosrc.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  expect(code.slice(code.search(/\bbegin\b/i))).toMatch(/^begin\s+if\s+not\s+public\.is_household_member\(\)\s+then/i);
});

for (const key of ['extra', 'remainder'] as const) for (const existing of [null, 'Whole before', 'x'.repeat(1997), 'x'.repeat(1998), 'x'.repeat(2000)]) {
  it(`AC79: ${key} gone ignores stale version; whole length ${existing?.length ?? 0}, append cap/author/time/own clear`, async () => run(sql, async (tx, f) => {
    await save(tx, f, []);
    await tx`delete from public.transaction_cleared where transaction_id=${f.transactionId}`;
    if (existing !== null) await setWhole(tx, f, existing);
    const part = key === 'extra' ? f.part : null;
    const label = key === 'extra' ? f.names.part : f.names.remainder;
    const line = `${label}: Typed\nsecond line`;
    expect(await rpc(tx, f, part, ' \tTyped\nsecond line\r\n ', '2000-01-01Z', f.b)).toBeNull();
    const row = (await whole(tx, f.transactionId))!;
    const room = existing === null ? 2000 : 2000 - existing.length - 1;
    const expected = room < 2 ? existing : `${existing === null ? '' : `${existing}\n`}${line.length > room ? line.slice(0, room - 1) + '…' : line}`;
    expect(row.body).toBe(expected);
    if (room >= 2) {
      expect(row.updated_by).toBe(f.b); expect(row.updated_at).toEqual((await tx`select now() at`)[0]!.at);
    } else {
      expect(row.updated_by).toBe(f.memberId); expect(row.updated_at).toEqual(new Date('2026-01-01Z'));
    }
    expect(await parts(tx, f.transactionId)).toEqual([]);
    expect(await cleared(tx, f)).toEqual([f.b]);
  }));
}

it('AC79: vanished extra on a STILL split transaction appends, leaving existing other comments unchanged', async () => run(sql, async (tx, f) => {
  const keep = await add(tx, f, null, 'Keep remainder', f.b);
  expect(await rpc(tx, f, f.next, 'Vanished', '2000-01-01Z')).toBeNull();
  expect((await whole(tx, f.transactionId))!.body).toBe(`${f.names.next}: Vanished`);
  expect(await parts(tx, f.transactionId)).toEqual([keep]);
}));
for (const partKey of ['extra', 'remainder'] as const) it(`AC79: empty ${partKey} on a vanished split does absolutely nothing`, async () => run(sql, async (tx, f) => {
  await save(tx, f, []); await setWhole(tx, f, 'Unchanged');
  const before = await state(tx, f);
  expect(await rpc(tx, f, partKey === 'extra' ? f.part : null, ' \n\t\r ', '2000-01-01Z')).toBeNull();
  expect(await state(tx, f)).toEqual(before);
}));

it('§7: pending hold accepts the writer; expired/paired/nonexistent transactions refuse atomically', async () => run(sql, async (tx, f) => {
  await tx`update public.transactions set status='HOLD',hold_state='pending' where id=${f.transactionId}`;
  await rpc(tx, f, f.part, 'Pending');
  for (const status of ['expired', 'paired']) {
    await tx`update public.transactions set hold_state=${status},paired_with=${status === 'paired' ? f.booked : null}::uuid where id=${f.transactionId}`;
    const before = await state(tx, f);
    const expected = await version(tx, f, f.part);
    expect((await attempt(tx, sp => rpc(sp, f, f.part, 'Forbidden', expected).then(() => []))).code).toBe('22023');
    expect(await state(tx, f)).toEqual(before);
  }
  await become(tx, 'authenticated', f.memberId);
  for (const id of [null, crypto.randomUUID()]) expect((await attempt(tx, sp => sp`select public.save_part_comment(${id}::uuid,null,'Text')`)).code).toBe('22023');
  expect((await attempt(tx, sp => sp`select public.save_part_comment(${f.transactionId},null,null)`)).code).toBe('22023');
  await becomeOwner(tx);
}));

it('AC11: first over-limit save is refused atomically, including no log or clearing', async () => run(sql, async (tx, f) => {
  const before = await state(tx, f);
  expect((await attempt(tx, sp => rpc(sp, f, f.part, '😀'.repeat(501)).then(() => []))).code).toBe('23514');
  expect(await state(tx, f)).toEqual(before);
}));
it('AC10/70: empty first save on an existing part returns NULL, stores nothing and clears only the saver', async () => run(sql, async (tx, f) => {
  expect(await rpc(tx, f, f.part, ' \t\n ', null, f.b)).toBeNull();
  expect(await parts(tx, f.transactionId)).toEqual([]);
  expect(await cleared(tx, f)).toEqual([f.b]);
}));
it('AC12: a one-microsecond stale version refuses, but an equivalent timezone instant succeeds', async () => run(sql, async (tx, f) => {
  await add(tx, f, f.part, 'Exact', f.b);
  // Literal fixture timestamp avoids postgres-js serializing a timestamptz parameter through Date.
  await tx`update public.transaction_part_comments set updated_at='2020-01-01T00:00:00.123456Z'::timestamptz where transaction_id=${f.transactionId}`;
  const before = await state(tx, f);
  expect((await attempt(tx, sp => rpc(sp, f, f.part, 'Wrong', '2020-01-01T00:00:00.123455Z').then(() => []))).code).toBe('FH013');
  expect(await state(tx, f)).toEqual(before);
  expect(await rpc(tx, f, f.part, 'Exact replacement', '2020-01-01T01:00:00.123456+01:00')).toMatchObject({ body: 'Exact replacement' });
}));

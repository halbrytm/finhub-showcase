/** HM4 #230: acceptance from the brief, not from the policy. All fixtures roll back. */
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Sql } from 'postgres';
import { attempt, become, becomeOwner, connect, createUser, inRolledBackTransaction, insertTransaction, provision, seedHousehold } from '../rls/support.ts';

// Send timestamp tokens as text then cast in SQL: postgres.js otherwise serializes inferred
// timestamptz parameters through Date and loses microseconds (unlike the real PostgREST path).
let sql: Sql;
beforeAll(async () => { sql = await connect(); });
afterAll(async () => { await sql?.end(); });

it('#230 lists every transaction_cleared policy and checks membership on every path', async () => {
  const policies = await sql`select policyname, cmd, qual, with_check from pg_policies
    where schemaname='public' and tablename='transaction_cleared' order by policyname`;
  console.log('transaction_cleared pg_policies:', JSON.stringify(policies));
  expect(policies.map(p => p.policyname)).toEqual([
    'transaction_cleared_delete_own', 'transaction_cleared_insert_own', 'transaction_cleared_select_own',
  ]);
  for (const p of policies) expect(`${p.qual ?? ''} ${p.with_check ?? ''}`).toContain('is_household_member()');
  const [rpc] = await sql`select prosecdef from pg_proc where oid='public.undo_seen_mark(uuid,timestamptz)'::regprocedure`;
  expect(rpc!.prosecdef).toBe(false);
});

for (const age of ['59 seconds', '60 seconds', '61 seconds', '1 day']) {
  it(`#230 DELETE and RPC enforce the strict one-minute boundary (${age})`, async () => {
    await inRolledBackTransaction(sql, async tx => {
      const h = await seedHousehold(tx);
      const [mark] = await tx`insert into transaction_cleared(user_id,transaction_id,cleared_at)
        values (${h.memberId},${h.transactionId},now()-${age}::interval) returning cleared_at::text as token`;
      await become(tx, 'authenticated', h.memberId);
      // Reinsert the exact timestamp after an allowed direct delete, so the RPC sees the same state.
      await tx.savepoint(async sp => {
        const removed = await sp`delete from transaction_cleared where transaction_id=${h.transactionId} returning transaction_id`;
        expect(removed).toHaveLength(age === '59 seconds' ? 1 : 0);
        if (removed.length) await sp`insert into transaction_cleared(transaction_id,cleared_at) values (${h.transactionId},${mark!.token}::text::timestamptz)`;
      });
      const [result] = await tx`select undo_seen_mark(${h.transactionId},${mark!.token}::text::timestamptz) as undone`;
      expect(result!.undone).toBe(age === '59 seconds');
      await becomeOwner(tx);
      expect(await tx`select * from transaction_cleared where transaction_id=${h.transactionId}`).toHaveLength(age === '59 seconds' ? 0 : 1);
    });
  });
}

it('#230 only the caller and exact transaction/token can be undone; repeats and stale tokens touch nothing', async () => {
  await inRolledBackTransaction(sql, async tx => {
    const h = await seedHousehold(tx), b = await createUser(tx, 'invented-second-member');
    await provision(tx, b);
    const other = await insertTransaction(tx, h.accountId, h.rawPayloadId);
    const [mark] = await tx`insert into transaction_cleared(user_id,transaction_id)
      values (${h.memberId},${h.transactionId}) returning cleared_at::text as token`;
    await tx`insert into transaction_cleared(user_id,transaction_id,cleared_at)
      values (${b},${h.transactionId},${mark!.token}::text::timestamptz),(${h.memberId},${other},now()-interval '10 seconds')`;
    await become(tx, 'authenticated', h.memberId);
    expect(await tx`delete from transaction_cleared where user_id=${b} returning *`).toEqual([]);
    expect((await tx`select undo_seen_mark(${other},${mark!.token}::text::timestamptz) as ok`)[0]!.ok).toBe(false);
    expect((await tx`select undo_seen_mark(${h.transactionId},now()-interval '1 second') as ok`)[0]!.ok).toBe(false);
    expect((await tx`select undo_seen_mark(${h.transactionId},${mark!.token}::text::timestamptz) as ok`)[0]!.ok).toBe(true);
    expect((await tx`select undo_seen_mark(${h.transactionId},${mark!.token}::text::timestamptz) as ok`)[0]!.ok).toBe(false);
    // A replacement mark must not be undone by the old swipe's token.
    await tx`insert into transaction_cleared(transaction_id,cleared_at) values (${h.transactionId},now()-interval '1 second')`;
    expect((await tx`select undo_seen_mark(${h.transactionId},${mark!.token}::text::timestamptz) as ok`)[0]!.ok).toBe(false);
    await becomeOwner(tx);
    expect(await tx`select user_id,transaction_id from transaction_cleared order by user_id,transaction_id`).toHaveLength(3);
    expect(await tx`select * from transaction_cleared where user_id=${b} and transaction_id=${h.transactionId}`).toHaveLength(1);
    expect(await tx`select * from transaction_cleared where user_id=${h.memberId} and transaction_id=${other}`).toHaveLength(1);
  });
});

for (const caller of ['aal1', 'nonmember', 'anon', 'removed-member'] as const) {
  it(`#230 ${caller} cannot DELETE or invoke undo`, async () => {
    await inRolledBackTransaction(sql, async tx => {
      const h = await seedHousehold(tx);
      const [mark] = await tx`insert into transaction_cleared(user_id,transaction_id)
        values (${h.memberId},${h.transactionId}) returning cleared_at::text as token`;
      if (caller === 'removed-member') await tx`delete from household_members where user_id=${h.memberId}`;
      await become(tx, caller === 'anon' ? 'anon' : 'authenticated',
        caller === 'anon' ? null : caller === 'nonmember' ? h.outsiderId : h.memberId,
        caller === 'aal1' ? 'aal1' : 'aal2');
      const direct = await attempt(tx, sp => sp`delete from transaction_cleared returning *`);
      if (caller === 'anon') expect(direct.code).toBe('42501');
      else { expect(direct.refused).toBe(false); expect(direct.rowCount).toBe(0); }
      expect((await attempt(tx, sp => sp`select undo_seen_mark(${h.transactionId},${mark!.token}::text::timestamptz)`)).code).toBe('42501');
      await becomeOwner(tx);
      expect(await tx`select * from transaction_cleared where transaction_id=${h.transactionId}`).toHaveLength(1);
    });
  });
}

it('#230 documented allowance: direct DELETE of own details mark 10 seconds ago is allowed', async () => {
  await inRolledBackTransaction(sql, async tx => {
    const h = await seedHousehold(tx);
    await tx`insert into transaction_cleared(user_id,transaction_id,cleared_at)
      values (${h.memberId},${h.transactionId},now()-interval '10 seconds')`;
    await become(tx, 'authenticated', h.memberId);
    expect(await tx`delete from transaction_cleared where transaction_id=${h.transactionId} returning transaction_id`)
      .toEqual([{ transaction_id: h.transactionId }]);
  });
});

it('#230 direct DELETE of one transaction preserves another own fresh mark and the other member', async () => {
  await inRolledBackTransaction(sql, async tx => {
    const h = await seedHousehold(tx), b = await createUser(tx,'invented-other-member');
    await provision(tx,b);
    const other = await insertTransaction(tx,h.accountId,h.rawPayloadId);
    await tx`insert into transaction_cleared(user_id,transaction_id) values
      (${h.memberId},${h.transactionId}),(${h.memberId},${other}),(${b},${h.transactionId})`;
    await become(tx,'authenticated',h.memberId);
    expect(await tx`delete from transaction_cleared where transaction_id=${h.transactionId} returning user_id,transaction_id`)
      .toEqual([{ user_id:h.memberId,transaction_id:h.transactionId }]);
    await becomeOwner(tx);
    const remaining = await tx`select user_id,transaction_id from transaction_cleared`;
    expect(remaining).toHaveLength(2);
    expect(remaining).toEqual(expect.arrayContaining([
      { user_id:h.memberId,transaction_id:other }, { user_id:b,transaction_id:h.transactionId },
    ]));
  });
});

// Round 1b (Claude verifier). A DELETE with a WHERE or RETURNING is also filtered by the SELECT policy, which
// masks a delete policy that forgot `user_id = auth.uid()` or `is_household_member()`. A bare DELETE — no
// WHERE, no RETURNING — is judged by the delete policy alone, so it is what proves the delete policy itself.
it('#230 a bare DELETE as an aal2 member removes only their own mark younger than a minute', async () => {
  await inRolledBackTransaction(sql, async tx => {
    const h = await seedHousehold(tx), b = await createUser(tx, 'invented-bare-other');
    await provision(tx, b);
    const other = await insertTransaction(tx, h.accountId, h.rawPayloadId);
    await tx`insert into transaction_cleared(user_id,transaction_id,cleared_at) values
      (${h.memberId},${h.transactionId},now()-interval '5 seconds'),
      (${h.memberId},${other},now()-interval '2 minutes'),
      (${b},${h.transactionId},now()-interval '5 seconds'),
      (${b},${other},now()-interval '5 seconds')`;
    await become(tx, 'authenticated', h.memberId);
    await tx`delete from transaction_cleared`;
    await becomeOwner(tx);
    const left = await tx`select user_id, transaction_id from transaction_cleared`;
    expect(left).toHaveLength(3);
    expect(left).toEqual(expect.arrayContaining([
      { user_id: h.memberId, transaction_id: other },
      { user_id: b, transaction_id: h.transactionId },
      { user_id: b, transaction_id: other },
    ]));
  });
});

for (const caller of ['aal1', 'nonmember', 'removed-member'] as const) {
  it(`#230 a bare DELETE as ${caller} removes nothing`, async () => {
    await inRolledBackTransaction(sql, async tx => {
      const h = await seedHousehold(tx);
      await tx`insert into transaction_cleared(user_id,transaction_id) values (${h.memberId},${h.transactionId})`;
      // The nonmember deleting their own fresh mark: a mark a former member left behind (written as owner).
      await tx`insert into transaction_cleared(user_id,transaction_id) values (${h.outsiderId},${h.transactionId})`;
      if (caller === 'removed-member') await tx`delete from household_members where user_id=${h.memberId}`;
      await become(tx, 'authenticated', caller === 'nonmember' ? h.outsiderId : h.memberId, caller === 'aal1' ? 'aal1' : 'aal2');
      const outcome = await attempt(tx, sp => sp`delete from transaction_cleared`);
      expect(outcome.code === null || outcome.code === '42501').toBe(true);
      await becomeOwner(tx);
      expect(await tx`select * from transaction_cleared where transaction_id=${h.transactionId}`).toHaveLength(2);
    });
  });
}

it('#230 privileges: anon can neither delete nor call undo_seen_mark; authenticated may delete but not update or truncate', async () => {
  const [p] = await sql`select
    has_table_privilege('anon', 'public.transaction_cleared', 'delete') as anon_delete,
    has_function_privilege('anon', 'public.undo_seen_mark(uuid,timestamptz)', 'execute') as anon_execute,
    has_table_privilege('authenticated', 'public.transaction_cleared', 'delete') as auth_delete,
    has_table_privilege('authenticated', 'public.transaction_cleared', 'update') as auth_update,
    has_table_privilege('authenticated', 'public.transaction_cleared', 'truncate') as auth_truncate,
    has_function_privilege('authenticated', 'public.undo_seen_mark(uuid,timestamptz)', 'execute') as auth_execute`;
  expect(p).toEqual({ anon_delete: false, anon_execute: false, auth_delete: true, auth_update: false, auth_truncate: false, auth_execute: true });
  await inRolledBackTransaction(sql, async tx => {
    await become(tx, 'anon', null);
    expect((await attempt(tx, sp => sp`delete from transaction_cleared`)).code).toBe('42501');
  });
});

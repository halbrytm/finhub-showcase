/** AC64, §6/7: direct database and caller-scope checks; all fixtures/DDL ALWAYS roll back. */
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Sql, TransactionSql } from 'postgres';
import { attempt, become, becomeOwner, connect, inRolledBackTransaction } from '../rls/support.ts';
import { add, fixture, save, setWhole, settle, type Fixture } from '../part-comments-db/support.ts';
let sql: Sql;
beforeAll(async () => { sql = await connect(); });
afterAll(async () => { if (sql) await sql.end({ timeout: 5 }); });
async function run(body: (tx: TransactionSql, f: Fixture) => Promise<void>) {
  await inRolledBackTransaction(sql, async tx => {
    const mutation = process.env.FINHUB_SEARCH_MUTATION_SQL;
    if (mutation) {
      if (!/^\/(private\/)?tmp\/finhub-search-verifier\//.test(mutation)) throw Error('mutation must be on a throwaway copy outside the repository');
      await tx.unsafe(readFileSync(mutation, 'utf8'));
    }
    const f = await fixture(tx); await save(tx, f);
    await body(tx, f); await becomeOwner(tx); await settle(tx);
  });
}
const search = (tx: TransactionSql, q: string | null) => tx`select id from public.search_transactions(${q})`;
for (const part of ['extra', 'remainder'] as const) {
  it.each(['zolc', 'ŁÓDŹ', 'zazolc gesla jazn', 'ŁO\u0301DZ\u0301'])(`AC64 SQL: ${part} alone matches Polish query %s`, async q => run(async (tx, f) => {
    await add(tx, f, part === 'extra' ? f.part : null, 'ŻÓŁĆ; Łódź — zażółć gęślą jaźń'); await settle(tx);
    await become(tx, 'authenticated', f.memberId);
    expect(await search(tx, q)).toEqual([{ id: f.transactionId }]);
  }));
}
it('AC64 SQL: whole plus multiple matching parts return one transaction, not duplicate joins', async () => run(async (tx, f) => {
  await add(tx, f, null, 'Needle'); await add(tx, f, f.part, 'Needle'); await setWhole(tx, f, 'Needle'); await settle(tx);
  await become(tx, 'authenticated', f.memberId);
  expect(await search(tx, 'needle')).toEqual([{ id: f.transactionId }]);
}));
it.each(['%', '_', '\\', '#'])('AC64 SQL: %s is literal, never a wildcard', async q => run(async (tx, f) => {
  await add(tx, f, f.part, `left${q}right`); await settle(tx);
  await become(tx, 'authenticated', f.memberId);
  expect(await search(tx, q)).toEqual([{ id: f.transactionId }]);
}));
it('AC64 SQL: deleted comment stops matching immediately', async () => run(async (tx, f) => {
  const row = await add(tx, f, null, 'DeletedOnlyNeedle'); await settle(tx);
  await become(tx, 'authenticated', f.memberId);
  expect(await search(tx, 'deletedonlyneedle')).toEqual([{ id: f.transactionId }]);
  await becomeOwner(tx); await tx`delete from public.transaction_part_comments where id=${row.id}`;
  await become(tx, 'authenticated', f.memberId);
  expect(await search(tx, 'deletedonlyneedle')).toEqual([]);
}));
it.each(['', ' \t\n\u00a0 ', null])('§7 existing RPC contract: empty folded query %s returns none (UI bypasses RPC)', async q => run(async (tx, f) => {
  await add(tx, f, f.part, 'Any invented text'); await settle(tx);
  await become(tx, 'authenticated', f.memberId); expect(await search(tx, q)).toEqual([]);
}));
for (const who of ['member', 'second member', 'outsider', 'aal1', 'anonymous', 'service_role'] as const) {
  it(`AC64 access: ${who} cannot exceed own read scope`, async () => run(async (tx, f) => {
    await add(tx, f, f.part, 'PrivateOnlyNeedle', f.b); await settle(tx);
    // A positive control makes each empty/refusal check meaningful.
    await become(tx, 'authenticated', f.memberId);
    expect(await search(tx, 'privateonlyneedle')).toEqual([{ id: f.transactionId }]);
    await becomeOwner(tx);
    const role = who === 'anonymous' ? 'anon' : who === 'service_role' ? 'service_role' : 'authenticated';
    await become(tx, role, who === 'outsider' ? f.outsiderId : who === 'second member' ? f.b : role === 'authenticated' ? f.memberId : null, who === 'aal1' ? 'aal1' : 'aal2');
    const result = await attempt(tx, sp => search(sp, 'privateonlyneedle'));
    if (role !== 'authenticated') expect(result.code).toBe('42501');
    else { expect(result.code).toBeNull(); expect(result.rows).toEqual(who === 'member' || who === 'second member' ? [{ id: f.transactionId }] : []); }
  }));
}
it('AC64 access: an unreadable part comment cannot reveal its otherwise readable transaction', async () => run(async (tx, f) => {
  await add(tx, f, f.part, 'HiddenOnlyNeedle'); await settle(tx);
  await become(tx, 'authenticated', f.memberId);
  expect(await search(tx, 'hiddenonlyneedle')).toEqual([{ id: f.transactionId }]);
  await becomeOwner(tx);
  await tx.unsafe(`create policy verifier_hidden_part on public.transaction_part_comments as restrictive for select to authenticated using (transaction_id <> '${f.transactionId}'::uuid)`);
  await become(tx, 'authenticated', f.memberId);
  expect(await tx`select id from public.transactions where id=${f.transactionId}`).toEqual([{ id: f.transactionId }]);
  expect(await tx`select id from public.transaction_part_comments where transaction_id=${f.transactionId}`).toEqual([]);
  expect(await search(tx, 'hiddenonlyneedle')).toEqual([]);
}));
it('AC64 access: revoking membership between reads removes search access', async () => run(async (tx, f) => {
  await add(tx, f, f.part, 'RevokedOnlyNeedle'); await settle(tx);
  await become(tx, 'authenticated', f.memberId);
  expect(await search(tx, 'revokedonlyneedle')).toEqual([{ id: f.transactionId }]);
  await becomeOwner(tx); await tx`delete from public.household_members where user_id=${f.memberId}`;
  await become(tx, 'authenticated', f.memberId); expect(await search(tx, 'revokedonlyneedle')).toEqual([]);
}));

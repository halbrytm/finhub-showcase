/**
 * CZĘŚCI step 3.4 (spec .ai/specs/2026-11-09-czesci-card-in-details.md §3, §7 "BREAKING (internal)"): Podziel is gone,
 * execute on `save_split` is revoked from `authenticated`, and (/cto, 2026-11-09) so is the member's direct INSERT into
 * `split_save_requests`, whose trigger does the legacy save. A member splits only through `save_czesci`.
 * Every case runs in a rolled-back transaction; invented values only.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Sql } from 'postgres';
import { APP_ROLES, become, becomeOwner, connect, inRolledBackTransaction } from '../rls/support.ts';
import { fixture } from '../part-comments-db/support.ts';

let sql: Sql;
beforeAll(async () => { sql = await connect(); });
afterAll(async () => { await sql.end({ timeout: 5 }); });

async function code(tx: Parameters<Parameters<typeof inRolledBackTransaction>[1]>[0], body: () => Promise<unknown>) {
  await tx`savepoint attempt`;
  try { await body(); await tx`release savepoint attempt`; return null; }
  catch (error) { await tx`rollback to savepoint attempt`; return (error as { code?: string }).code ?? 'no code'; }
}

it('§7: no application role may execute save_split; save_czesci stays the member\'s, and only the member\'s', async () => {
  const rows = await sql`select r.role,
      has_function_privilege(r.role, 'public.save_split(uuid,uuid,jsonb)', 'execute') as save_split,
      has_function_privilege(r.role, 'public.save_czesci(uuid,jsonb)', 'execute') as save_czesci,
      has_table_privilege(r.role, 'public.split_save_requests', 'insert') as request_insert
    from unnest(${APP_ROLES as unknown as string[]}::text[]) as r(role) order by r.role`;
  expect(rows.map((r) => ({ ...r }))).toEqual([
    { role: 'anon', save_split: false, save_czesci: false, request_insert: false },
    { role: 'authenticated', save_split: false, save_czesci: true, request_insert: false },
    { role: 'service_role', save_split: false, save_czesci: false, request_insert: false },
  ]);
});

it('a member (aal2) calling save_split is refused 42501 and nothing is split', async () => inRolledBackTransaction(sql, async (tx) => {
  const f = await fixture(tx);
  await become(tx, 'authenticated', f.memberId);
  expect(await code(tx, () => tx`select public.save_split(${f.transactionId}::uuid, ${f.categoryId}::uuid, ${tx.json([{ categoryId: f.part, amountMinor: 40 }])}::jsonb)`)).toBe('42501');
  // The door around it: the request row whose trigger applies the legacy save.
  expect(await code(tx, () => tx`insert into public.split_save_requests(transaction_id, remainder_category_id, parts)
    values (${f.transactionId}, ${f.categoryId}, ${tx.json([{ categoryId: f.part, amountMinor: 40 }])})`)).toBe('42501');
  await becomeOwner(tx);
  expect(await tx`select 1 from public.transaction_split_parts where transaction_id=${f.transactionId}`).toHaveLength(0);
  expect(await tx`select 1 from public.split_save_requests where transaction_id=${f.transactionId}`).toHaveLength(0);
}));

it('the same member splits through save_czesci', async () => inRolledBackTransaction(sql, async (tx) => {
  const f = await fixture(tx);
  await become(tx, 'authenticated', f.memberId);
  await tx`select public.save_czesci(${f.transactionId}::uuid, ${tx.json({ structure: { expectedAmountMinor: 100, remainderCategoryId: f.categoryId, parts: [{ categoryId: f.part, from: null, amountMinor: 40 }] }, comments: [], budget: [], removed: [] })}::jsonb)`;
  await becomeOwner(tx);
  expect((await tx`select category_id, amount_minor::int from public.transaction_split_parts where transaction_id=${f.transactionId}`).map((r) => ({ ...r })))
    .toEqual([{ category_id: f.part, amount_minor: 40 }]);
}));

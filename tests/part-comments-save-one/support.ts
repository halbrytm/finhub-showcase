/** Independent read-mode RPC verification. Invented fixtures; ordinary tests roll back DDL and data. */
import { readFileSync } from 'node:fs';
import type { Sql, TransactionSql } from 'postgres';
import { become, becomeOwner, inRolledBackTransaction } from '../rls/support.ts';
import { fixture, save, settle, type Fixture } from '../part-comments-db/support.ts';
export { fixture, save, settle, type Fixture };
export async function run(sql: Sql, body: (tx: TransactionSql, f: Fixture) => Promise<void>) {
  await inRolledBackTransaction(sql, async tx => {
    const mutation = process.env.FINHUB_SAVE_ONE_MUTATION;
    if (mutation) {
      if (!mutation.startsWith('/tmp/finhub-save-one-')) throw Error('mutation must be an outside-repository copy');
      await tx.unsafe(readFileSync(mutation, 'utf8'));
    }
    const f = await fixture(tx); await save(tx, f);
    // The split save itself clears A. Start the RPC tests with both members still "new".
    await tx`delete from public.transaction_cleared where transaction_id=${f.transactionId}`;
    await body(tx, f); await becomeOwner(tx); await settle(tx);
  });
}
export async function rpc(tx: TransactionSql, f: Fixture, part: string | null, body: string | null,
  expected: string | null = null, who = f.memberId) {
  await become(tx, 'authenticated', who);
  const [row] = await tx`select to_jsonb(public.save_part_comment(${f.transactionId}::uuid,${part}::uuid,${body}::text,${expected}::text::timestamptz)) value`;
  await becomeOwner(tx);
  return row!.value;
}
export async function version(tx: TransactionSql, f: Fixture, part: string | null) {
  const [row] = await tx`select updated_at::text value from public.transaction_part_comments
    where transaction_id=${f.transactionId} and part is not distinct from ${part}::uuid`;
  return (row?.value as string | undefined) ?? null;
}
export async function cleared(tx: TransactionSql, f: Fixture) {
  return (await tx`select user_id from public.transaction_cleared where transaction_id=${f.transactionId} order by user_id`).map(r => r.user_id);
}
export async function state(tx: TransactionSql, f: Fixture) {
  // Include all logs, not just the actor's: refusal must not write as some other actor either.
  return {
    transaction: await tx`select * from public.transactions where id=${f.transactionId}`,
    parts: await tx`select * from public.transaction_split_parts where transaction_id=${f.transactionId} order by category_id`,
    comments: await tx`select * from public.transaction_part_comments where transaction_id=${f.transactionId} order by id`,
    whole: await tx`select * from public.transaction_comments where transaction_id=${f.transactionId}`,
    cleared: await tx`select * from public.transaction_cleared where transaction_id=${f.transactionId} order by user_id`,
    logs: await tx`select * from public.activity_log order by id`,
  };
}

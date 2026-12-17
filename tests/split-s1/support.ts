/** #90 invented fixtures. SQL tests roll back; HTTP/race tests explicitly delete their ids. */
import type { Sql, TransactionSql } from "postgres";
import { become, becomeOwner, createUser, insertAccount, insertCategory, insertTransaction, provision, seedHousehold } from "../rls/support.ts";
import { legacySaveSplitAsOwner } from "../czesci-ui/split-seed.ts";

export async function fixture(tx: TransactionSql) {
  const h = await seedHousehold(tx);
  const b = await createUser(tx, "split-member-b"); await provision(tx, b);
  const part = await insertCategory(tx), next = await insertCategory(tx), inactive = await insertCategory(tx);
  await tx`update public.categories set active = false where id = ${inactive}`;
  const own = (await tx`insert into public.categories (name, is_own_transfer) values (${`Invented own ${crypto.randomUUID()}`}, true) returning id`)[0]!.id as string;
  const accountB = await insertAccount(tx, h.connectionId);
  const credit = await insertTransaction(tx, accountB, h.rawPayloadId);
  await tx`update public.transactions set amount_minor = 100, category_id = ${h.categoryId}, category_source = 'manual' where id in (${h.transactionId}, ${credit})`;
  await tx`update public.transactions set direction = 'CRDT' where id = ${credit}`;
  await tx`update public.accounts set own_number = ${"PL" + "1".repeat(26)} where id = ${h.accountId}`;
  await tx`update public.accounts set own_number = ${"PL" + "2".repeat(26)} where id = ${accountB}`;
  await tx`update public.transactions set counterparty_number = ${"PL" + "2".repeat(26)} where id = ${h.transactionId}`;
  await tx`update public.transactions set counterparty_number = ${"PL" + "1".repeat(26)} where id = ${credit}`;
  await tx`update public.pairing_settings set enabled = true, window_days = 4`;
  return { ...h, b, part, next, inactive, own, accountB, credit };
}
export type Fixture = Awaited<ReturnType<typeof fixture>>;
export type Part = { categoryId: string; amountMinor: number };
// CZĘŚCI 3.4 (migration 20261109200600) revoked save_split from members (their refusal: tests/czesci-ui/revoke.test.ts and
// the §6a.5 catalogue in database.test.ts). These tests are of save_split's own rules, which still stand for its owner
// (spec §3: dropping it is later clean-up), so it runs as its owner with the caller's claims: `auth.uid()` the member.
export async function save(tx: TransactionSql, f: Fixture, parts: Part[] = [{ categoryId: f.part, amountMinor: 40 }], remainder: string | null = f.categoryId) {
  return legacySaveSplitAsOwner(tx, f.transactionId, remainder, parts);
}
export async function split(tx: Sql | TransactionSql, id: string) {
  return tx`select category_id, amount_minor::text, currency, updated_by, updated_at from public.transaction_split_parts where transaction_id = ${id} order by category_id`;
}
export async function transaction(tx: Sql | TransactionSql, id: string) {
  return (await tx`select * from public.transactions where id = ${id}`)[0];
}
export async function logs(tx: Sql | TransactionSql, id: string) {
  return tx`select actor, entity, entity_id, field, old_value, new_value, source, at from public.activity_log where entity = 'transaction' and entity_id = ${id} order by id`;
}
export function plan(ids: string[], category: string) {
  return { transactions: ids.map(transactionId => ({ transactionId, categoryId: category, categorySource: "manual" })), pairs: [], mixed: [] };
}
export async function cleanup(sql: Sql, f: Fixture) {
  await sql.begin(async tx => {
    await tx`delete from public.transaction_pairs where debit_id = ${f.transactionId} or credit_id = ${f.credit}`;
    await tx`delete from public.transactions where account_id in (${f.accountId}, ${f.accountB})`;
    await tx`delete from public.balances where account_id in (${f.accountId}, ${f.accountB})`;
    await tx`delete from public.merchant_categories where id = ${f.merchantCategoryId}`;
    await tx`delete from public.raw_payloads where connection_id = ${f.connectionId}`;
    await tx`delete from public.accounts where connection_id = ${f.connectionId}`;
    await tx`delete from public.bank_connections where id = ${f.connectionId}`;
    await tx`delete from public.sync_runs where id = ${f.syncRunId}`;
    await tx`delete from public.categories where id in (${f.categoryId}, ${f.part}, ${f.next}, ${f.inactive}, ${f.own})`;
    await tx`delete from public.member_seen where user_id in (${f.memberId}, ${f.b})`;
    await tx`delete from public.household_members where user_id in (${f.memberId}, ${f.b})`;
    await tx`delete from auth.users where id in (${f.memberId}, ${f.b}, ${f.outsiderId})`;
    await tx`delete from public.activity_log where actor in (${f.memberId}, ${f.b}) or entity_id in (${f.transactionId}, ${f.credit}, ${f.categoryId}, ${f.part}, ${f.next}, ${f.inactive}, ${f.own}, ${f.merchantCategoryId})`;
  });
}
export { become, becomeOwner };

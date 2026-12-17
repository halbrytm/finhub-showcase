/** Invented fixtures only. Every ordinary test rolls back data and mutation DDL. */
import type { Sql, TransactionSql } from 'postgres';
import { become, becomeOwner, inRolledBackTransaction } from '../rls/support.ts';
import { fixture, mutation, settle, type Fixture } from '../part-comments-db/support.ts';
export { fixture, settle, type Fixture };
export async function run(sql: Sql, body: (tx: TransactionSql, f: Fixture) => Promise<void>) {
  await inRolledBackTransaction(sql, async tx => {
    await mutation(tx); const f = await fixture(tx); await body(tx, f); await becomeOwner(tx); await settle(tx);
  });
}
export function structure(f: Fixture, rows = [{ categoryId: f.part, from: f.part as string | null, amountMinor: 40 }], remainder = f.categoryId) {
  return { expectedAmountMinor: 100, remainderCategoryId: remainder, parts: rows };
}
export async function edit(tx: TransactionSql, f: Fixture, payload: object, who = f.memberId) {
  await become(tx, 'authenticated', who);
  await tx`select public.save_czesci(${f.transactionId}::uuid, ${tx.json(JSON.parse(JSON.stringify(payload)))}::jsonb)`;
  await becomeOwner(tx);
}
export async function budget(tx: TransactionSql, f: Fixture) {
  await tx`update public.transactions set transaction_date_resolved='2098-02-03' where id=${f.transactionId}`;
  const [plan] = await tx`insert into public.budget_plans(year) values (2098) returning id`;
  for (const cat of [f.categoryId, f.part, f.next, f.last]) {
    await tx`insert into public.budget_category_sides values (${plan!.id},${cat},'wydatki')`;
    const [line] = await tx`insert into public.budget_lines(plan_id,kind,category_id) values (${plan!.id},'category',${cat}) returning id`;
    await tx`insert into public.budget_line_months(line_id,month) values (${line!.id},2)`;
  }
  const [item] = await tx`insert into public.budget_items(plan_id,name,kind,category_id) values (${plan!.id},'Invented editor item','wydatek',${f.categoryId}) returning id`;
  await tx`insert into public.budget_item_payments(item_id,month,amount_minor) values (${item!.id},2,100)`;
  return { plan: plan!.id as string, item: item!.id as string };
}
export async function pin(tx: TransactionSql, f: Fixture, item: string, part: string | null = f.part) {
  await tx`insert into public.budget_pins(transaction_id,part,item_id,pinned_by,pinned_at) values (${f.transactionId},${part},${item},${f.b},'2026-01-02T00:00:00Z')`;
}
export async function flag(tx: TransactionSql, f: Fixture, part: string | null = f.part) {
  await tx`insert into public.budget_one_offs(transaction_id,part,flagged_by,flagged_at) values (${f.transactionId},${part},${f.b},'2026-01-02T00:00:00Z')`;
}
export async function storedParts(tx: TransactionSql, f: Fixture) {
  return tx`select * from public.transaction_split_parts where transaction_id=${f.transactionId} order by category_id`;
}
export async function marks(tx: TransactionSql, f: Fixture) {
  return {
    pins: await tx`select * from public.budget_pins where transaction_id=${f.transactionId} order by id`,
    flags: await tx`select * from public.budget_one_offs where transaction_id=${f.transactionId} order by id`,
  };
}
export async function snapshot(tx: TransactionSql, f: Fixture) {
  return {
    transaction: await tx`select * from public.transactions where id=${f.transactionId}`,
    parts: await storedParts(tx, f), marks: await marks(tx, f),
    comments: await tx`select * from public.transaction_part_comments where transaction_id=${f.transactionId} order by id`,
    whole: await tx`select * from public.transaction_comments where transaction_id=${f.transactionId}`,
    cleared: await tx`select * from public.transaction_cleared where transaction_id=${f.transactionId} order by user_id`,
    logs: await tx`select * from public.activity_log where actor in (${f.memberId},${f.b}) or entity_id=${f.transactionId} order by id`,
  };
}

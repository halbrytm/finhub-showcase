/** #126 verifier: invented fixtures, local DB only; snapshot restoration for committed sessions. */
import postgres, { type Sql, type TransactionSql } from "postgres";
import { seed, row, member, pin, flag, type Fixture } from "../budget-b3a/support.ts";
import { become } from "../rls/support.ts";
import { legacySaveSplitAsOwner } from "../czesci-ui/split-seed.ts";
export { seed, row, member, pin, flag, type Fixture };
export type DB = Sql | TransactionSql;
export type Mark = "pin" | "flag";
export function connection(): Sql {
  const url = process.env.FINHUB_B3B_TEST_DB_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
  if (!/^postgresql:\/\/postgres:postgres@127\.0\.0\.1:54322\/(postgres|budget_b3b_mutation)$/.test(url)) {
    throw Error("Only local B3b verification databases are allowed");
  }
  return postgres(url, { max: 8, prepare: false, onnotice: () => {}, connect_timeout: 5 });
}
export async function mark(tx: DB, f: Fixture, id: string, kind: Mark, part: string | null = null) {
  return kind === "pin" ? pin(tx, id, f.item, part) : flag(tx, id, part);
}
// CZĘŚCI 3.4 revoked `save_split` from members (migration 20261109200600). These tests are of the legacy save's own
// mark rules, so it runs as its owner with the member's claims (tests/czesci-ui/split-seed.ts).
export async function save(tx: DB, f: Fixture, id: string, parts: { categoryId: string; amountMinor: number }[]) {
  await legacySaveSplitAsOwner(tx as TransactionSql, id, f.category, parts);
}
export async function pair(sql: Sql, hold: string, booked: string) {
  await sql.begin(async tx => {
    await become(tx, "service_role", null);
    await tx`select public.pair_hold(${hold},${booked})`;
  });
}
export async function marks(tx: DB, id: string) {
  return tx`select 'pin' as kind,id,transaction_id,part,item_id,pinned_by as actor,pinned_at as at
    from public.budget_pins where transaction_id=${id}
    union all select 'flag',id,transaction_id,part,null,flagged_by,flagged_at
    from public.budget_one_offs where transaction_id=${id} order by part nulls first`;
}
export async function deletes(tx: DB, id: string) {
  return tx`select actor,entity,entity_id,action,source,old_value,new_value
    from public.activity_log where entity_id=${id} and action='delete'
    and entity in ('budget_pin','budget_one_off')`;
}

/** #125 verifier fixtures, invented only. Committed suites restore snapshotPublic. */
import postgres, { type Sql, type TransactionSql } from "postgres";
import { fixture } from "../budget-b1/support.ts";
import { become, DB_URL } from "../rls/support.ts";
import { legacySaveSplitAsOwner } from "../czesci-ui/split-seed.ts";
import { bankRow, seedBank, type Bank, type RowOptions } from "../support/real-household.ts";
export function connection(): Sql {
  const url = process.env.FINHUB_B3A_TEST_DB_URL ?? DB_URL;
  if (![DB_URL, "postgresql://postgres:postgres@127.0.0.1:54322/budget_b3a_mutation"].includes(url)) throw new Error("Local test databases only");
  return postgres(url, { max: 10, prepare: false, onnotice: () => {}, connect_timeout: 5 });
}
export async function seed(sql: Sql) {
  const f = await sql.begin(tx => fixture(tx));
  const bank = await seedBank(sql, "Invented B3a Bank");
  const suggestion = (await sql.begin(async tx => {
    const [i] = await tx`insert into public.budget_items(plan_id,name,kind,category_id,suggestion)
      values (${f.plan},'Invented suggestion','wydatek',${f.category},true) returning id`;
    await tx`insert into public.budget_item_payments(item_id,month,amount_minor) values (${i!.id},1,100)`;
    return i!.id as string;
  }));
  return { ...f, bank, suggestion };
}
export type Fixture = Awaited<ReturnType<typeof seed>>;
export async function row(sql: Sql | TransactionSql, f: Fixture, options: RowOptions = {}) {
  // Plumbing helpers accept Sql but use only tagged statements, also supported by TransactionSql.
  return bankRow(sql as Sql, f.bank as Bank, "Invented B3a row", { date: "2091-12-31", categoryId: f.category, ...options });
}
export async function member(tx: TransactionSql, f: Fixture, second = false) {
  await become(tx, "authenticated", second ? f.second : f.member);
}
export async function pin(tx: Sql | TransactionSql, id: string, item: string, part: string | null = null) {
  return tx`select public.budget_pin(${id},${part},${item})`;
}
export async function flag(tx: Sql | TransactionSql, id: string, part: string | null = null) {
  return tx`select public.budget_flag(${id},${part})`;
}
// CZĘŚCI 3.4 revoked the member's INSERT into `split_save_requests` (migration 20261109200600). The request row is the
// legacy save, whose mark rules these tests are about; it runs as its owner with the member's claims
// (tests/czesci-ui/split-seed.ts), `save_split` being exactly that insert.
export async function split(tx: Sql | TransactionSql, f: Fixture, id: string, parts = true) {
  return legacySaveSplitAsOwner(tx as TransactionSql, id, f.category, parts ? [{ categoryId: f.drobneCategory, amountMinor: 100 }] : []);
}
export const tables = ["budget_pins", "budget_one_offs"] as const;

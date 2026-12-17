/** #123 verification fixtures: invented values only; SQL tests roll back. */
import postgres, { type Sql, type TransactionSql } from "postgres";
import { DB_URL, createUser, provision } from "../rls/support.ts";

export const tables = ["budget_plans", "budget_category_sides", "budget_lines", "budget_line_months",
  "budget_drobne_members", "budget_items", "budget_item_payments", "budget_item_refunds"] as const;
export type Table = typeof tables[number];
export const entities: Record<Table, string> = {
  budget_plans: "budget_plan", budget_category_sides: "budget_side", budget_lines: "budget_line",
  budget_line_months: "budget_line_month", budget_drobne_members: "budget_drobne",
  budget_items: "budget_item", budget_item_payments: "budget_item_payment", budget_item_refunds: "budget_item_refund",
};
export function connection(): Sql {
  // Mutation runs use a disposable database, never a different server or production.
  const url = process.env.FINHUB_BUDGET_TEST_DB_URL ?? DB_URL;
  if (url !== DB_URL && !/^postgresql:\/\/postgres:postgres@127\.0\.0\.1:54322\/budget_b1_mutation$/.test(url)) {
    throw new Error("Only the local budget_b1_mutation database is permitted");
  }
  return postgres(url, { max: 8, prepare: false, onnotice: () => {}, connect_timeout: 5 });
}
export async function fixture(tx: TransactionSql) {
  const member = await createUser(tx, "budget-member"), second = await createUser(tx, "budget-second");
  const outsider = await createUser(tx, "budget-outsider");
  await provision(tx, member); await provision(tx, second);
  const cats: string[] = [];
  for (let n = 0; n < 4; n++) {
    cats.push((await tx`insert into public.categories(name) values (${`Invented budget ${crypto.randomUUID()}`}) returning id`)[0]!.id);
  }
  const [category, drobneCategory, freeCategory, noSideCategory] = cats as [string, string, string, string];
  const plan = (await tx`insert into public.budget_plans(year) values (2091) returning id`)[0]!.id as string;
  const otherPlan = (await tx`insert into public.budget_plans(year) values (2092) returning id`)[0]!.id as string;
  for (const p of [plan, otherPlan]) {
    for (const c of [category, drobneCategory, freeCategory]) {
      await tx`insert into public.budget_category_sides values (${p}, ${c}, 'wydatki')`;
    }
  }
  const line = (await tx`insert into public.budget_lines(plan_id,kind,category_id) values (${plan},'category',${category}) returning id`)[0]!.id as string;
  const otherLine = (await tx`insert into public.budget_lines(plan_id,kind,category_id) values (${otherPlan},'category',${category}) returning id`)[0]!.id as string;
  await tx`insert into public.budget_line_months(line_id,month) values (${line},1),(${otherLine},1)`;
  await tx`insert into public.budget_drobne_members values (${plan},${drobneCategory})`;
  const item = (await tx`insert into public.budget_items(plan_id,name,kind,category_id) values (${plan},'Invented item','wydatek',${category}) returning id`)[0]!.id as string;
  const otherItem = (await tx`insert into public.budget_items(plan_id,name,kind,category_id) values (${otherPlan},'Other invented item','wydatek',${category}) returning id`)[0]!.id as string;
  const payment = (await tx`insert into public.budget_item_payments(item_id,month,amount_minor) values (${item},1,123) returning id`)[0]!.id as string;
  const secondPayment = (await tx`insert into public.budget_item_payments(item_id,month,amount_minor) values (${item},2,456) returning id`)[0]!.id as string;
  await tx`insert into public.budget_item_payments(item_id,month,amount_minor) values (${otherItem},1,789)`;
  const refund = (await tx`insert into public.budget_item_refunds(item_id,month,amount_minor) values (${item},2,12) returning id`)[0]!.id as string;
  await tx`set constraints budget_items_need_payment immediate`;
  await tx`set constraints budget_items_need_payment deferred`;
  return { member, second, outsider, plan, otherPlan, category, drobneCategory, freeCategory, noSideCategory,
    line, otherLine, item, otherItem, payment, secondPayment, refund };
}
export type Fixture = Awaited<ReturnType<typeof fixture>>;
export function rowKey(table: Table, f: Fixture): Record<string, string | number> {
  switch (table) {
    case "budget_plans": return { id: f.plan };
    case "budget_category_sides": return { plan_id: f.plan, category_id: f.freeCategory };
    case "budget_lines": return { id: f.line };
    case "budget_line_months": return { line_id: f.line, month: 1 };
    case "budget_drobne_members": return { plan_id: f.plan, category_id: f.drobneCategory };
    case "budget_items": return { id: f.item };
    case "budget_item_payments": return { id: f.payment };
    case "budget_item_refunds": return { id: f.refund };
  }
}
export function insertBody(table: Table, f: Fixture): Record<string, string | number> {
  switch (table) {
    case "budget_plans": return { year: 2093 };
    case "budget_category_sides": return { plan_id: f.plan, category_id: f.noSideCategory, side: "wydatki" };
    case "budget_lines": return { plan_id: f.plan, kind: "category", category_id: f.freeCategory };
    case "budget_line_months": return { line_id: f.line, month: 3, amount_minor: -123 };
    case "budget_drobne_members": return { plan_id: f.plan, category_id: f.freeCategory };
    case "budget_items": return { plan_id: f.plan, name: "Inserted invented item", kind: "wydatek", category_id: f.category };
    case "budget_item_payments": return { item_id: f.item, month: 3, amount_minor: 987 };
    case "budget_item_refunds": return { item_id: f.item, month: 3, amount_minor: 87 };
  }
}
export function updateBody(table: Table, f: Fixture): Record<string, string | number | boolean> {
  switch (table) {
    // No ordinary mutable field exists on these rows in B1; updates must still reach the row.
    case "budget_plans": return { year: 2091 };
    case "budget_drobne_members": return { category_id: f.drobneCategory };
    case "budget_category_sides": return { side: "przychody" };
    case "budget_lines": return { mode: "last_year" };
    case "budget_line_months": return { amount_minor: -321, edited: true };
    case "budget_items": return { name: "Edited invented item" };
    case "budget_item_payments": return { amount_minor: 321 };
    case "budget_item_refunds": return { amount_minor: 23 };
  }
}
export function where(key: Record<string, string | number>): { clause: string; values: (string | number)[] } {
  return { clause: Object.keys(key).map((k, i) => `"${k}" = $${i + 1}`).join(" and "), values: Object.values(key) };
}

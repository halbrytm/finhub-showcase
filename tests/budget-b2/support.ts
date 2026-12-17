/** Independent #124 fixtures, invented only. No production URL is accepted. */
import postgres, { type Sql, type TransactionSql } from 'postgres';
import { createUser, provision, become, DB_URL } from '../rls/support.ts';
import type { Plan, PlanItem, PlanLine, Side } from '../../supabase/functions/_shared/budget/types.ts';
export function connection(): Sql {
  const url = process.env.FINHUB_B2_TEST_DB_URL ?? DB_URL;
  if (![DB_URL, 'postgresql://postgres:postgres@127.0.0.1:54322/budget_b2_mutation'].includes(url)) throw new Error('Local test databases only');
  return postgres(url, { max: 10, prepare: false, onnotice: () => {}, connect_timeout: 5 });
}
export async function seed(tx: TransactionSql) {
  const member = await createUser(tx, 'b2-member');
  const second = await createUser(tx, 'b2-second');
  const outsider = await createUser(tx, 'b2-outsider');
  await provision(tx, member); await provision(tx, second);
  const cats: string[] = [];
  for (let i = 0; i < 8; i++) cats.push((await tx`insert into public.categories(name) values (${`Invented B2 ${crypto.randomUUID()}`}) returning id`)[0]!.id);
  const plan = (await tx`insert into public.budget_plans(year) values (2094) returning id`)[0]!.id as string;
  const sides: Side[] = ['wydatki', 'przychody', 'wydatki', 'wydatki', 'poza_planem', 'przychody', 'wydatki', 'wydatki'];
  for (let i = 0; i < cats.length; i++) await tx`insert into public.budget_category_sides values (${plan},${cats[i]!},${sides[i]!})`;
  await tx`insert into public.budget_drobne_members values (${plan},${cats[5]!})`;
  const lineIds: string[] = [];
  for (let i = 0; i < 8; i++) {
    if (i === 5) continue;
    const refunded = i < 3;
    const id = (await tx`insert into public.budget_lines(plan_id,kind,category_id,refunded,refund_percent,refund_delay)
      values (${plan},'category',${cats[i]!},${refunded},${refunded ? 37 : null},${refunded ? 2 : null}) returning id`)[0]!.id as string;
    lineIds[i] = id;
    for (let m = 1; m <= 12; m++) await tx`insert into public.budget_line_months(line_id,month,amount_minor,refund_minor)
      values (${id},${m},${i === 2 || i === 6 ? 0 : i === 7 ? -m * 17 : m * (i + 1) * 1000},${refunded ? (i === 2 ? 888 : m * 117) : 0})`;
  }
  const drobne = (await tx`insert into public.budget_lines(plan_id,kind) values (${plan},'drobne') returning id`)[0]!.id as string;
  for (let m = 1; m <= 12; m++) await tx`insert into public.budget_line_months(line_id,month,amount_minor) values (${drobne},${m},${m * 71})`;
  await tx`update public.categories set active=false where id in (${cats[2]!},${cats[3]!})`;
  const items: string[] = [], payments: string[] = [], refunds: string[] = [];
  for (let i = 0; i < 4; i++) {
    const id = (await tx`insert into public.budget_items(plan_id,name,kind,category_id,suggestion)
      values (${plan},${`Invented item ${i}`},${i === 1 ? 'wplyw' : 'wydatek'},${cats[0]!},${i >= 2}) returning id`)[0]!.id as string;
    items.push(id);
    for (const [month, amount] of [[1,101],[1,203],[12,907]]) payments.push((await tx`insert into public.budget_item_payments(item_id,month,amount_minor) values (${id},${month!},${amount!}) returning id`)[0]!.id);
    if (i !== 1) refunds.push((await tx`insert into public.budget_item_refunds(item_id,month,amount_minor) values (${id},12,83) returning id`)[0]!.id);
  }
  return { member, second, outsider, plan, cats, lineIds, drobne, items, payments, refunds };
}
export type Fixture = Awaited<ReturnType<typeof seed>>;
export async function approve(tx: TransactionSql, f: Fixture, expected: number | null = 2, user = f.member) {
  await become(tx, 'authenticated', user);
  return tx`select public.budget_approve(${f.plan},${expected}) as discarded`;
}
export async function readPlan(sql: Sql | TransactionSql, f: Fixture): Promise<Plan> {
  const sides = await sql`select category_id, side from public.budget_category_sides where plan_id=${f.plan}`;
  const lines: PlanLine[] = [];
  for (const l of await sql`select * from public.budget_lines where plan_id=${f.plan}`) {
    const months = await sql`select * from public.budget_line_months where line_id=${l.id} order by month`;
    lines.push({ kind:l.kind, categoryId:l.category_id, months:months.map(m => ({ amountMinor:Number(m.amount_minor), refundMinor:Number(m.refund_minor) })) });
  }
  const items: PlanItem[] = [];
  for (const i of await sql`select * from public.budget_items where plan_id=${f.plan}`) {
    const payments = await sql`select * from public.budget_item_payments where item_id=${i.id}`;
    const refunds = await sql`select * from public.budget_item_refunds where item_id=${i.id}`;
    items.push({ id:i.id, kind:i.kind, categoryId:i.category_id, suggestion:i.suggestion,
      payments:payments.map(p=>({month:p.month,amountMinor:Number(p.amount_minor)})), refunds:refunds.map(p=>({month:p.month,amountMinor:Number(p.amount_minor)})) });
  }
  const members = await sql`select category_id from public.budget_drobne_members where plan_id=${f.plan}`;
  const categories = await sql`select id,active from public.categories`;
  return { year:2094, sides:new Map(sides.map(s=>[s.category_id,s.side])), lines, items,
    drobneMembers:members.map(m=>m.category_id), categories:categories.map(c=>({id:c.id,active:c.active})) };
}
export async function baseline(sql: Sql | TransactionSql, f: Fixture) {
  return sql`select * from public.budget_baseline where plan_id=${f.plan} order by id`;
}

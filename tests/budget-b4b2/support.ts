/** Invented fixtures only. All committed scenarios restore snapshotPublic; RPC probes roll back. */
import type { Sql, TransactionSql } from 'postgres';
import type { LineRefund, Plan, PreviousPlanLine } from '../../supabase/functions/_shared/budget/types.ts';
import { CUR, twelve } from '../budget-b4b1/support.ts';
export { CUR, twelve };
export async function fixture(sql: Sql) {
  const cats: string[] = [];
  for (let i=0;i<3;i++) cats.push((await sql`insert into public.categories(name) values (${`Invented B4b2 ${i} ${crypto.randomUUID()}`}) returning id`)[0]!.id as string);
  const plans: string[] = [], lines: string[][] = [];
  for (const year of [CUR-1,CUR,CUR+1]) {
    const plan = (await sql`insert into public.budget_plans(year) values (${year}) returning id`)[0]!.id as string;
    plans.push(plan); const ids: string[]=[];
    for (const c of cats) {
      await sql`insert into public.budget_category_sides values (${plan},${c},'wydatki')`;
      const id=(await sql`insert into public.budget_lines(plan_id,kind,category_id) values (${plan},'category',${c}) returning id`)[0]!.id as string;
      ids.push(id);
      await sql`insert into public.budget_line_months(line_id,month,amount_minor) select ${id},m,m*101 from generate_series(1,12) as g(m)`;
    }
    lines.push(ids);
  }
  return {cats,plans,lines, c:cats[0]!,other:cats[1]!,spare:cats[2]!,prev:plans[0]!,plan:plans[1]!,next:plans[2]!,
    previous:lines[0]![0]!,line:lines[1]![0]!,nextLine:lines[2]![0]!,otherLine:lines[1]![1]!};
}
export type Fixture = Awaited<ReturnType<typeof fixture>>;
type DB = Sql | TransactionSql;
export async function lineState(sql: DB, id: string) {
  const [l]=await sql`select * from public.budget_lines where id=${id}`;
  if (!l) return null;
  const ms=await sql`select * from public.budget_line_months where line_id=${id} order by month`;
  return {mode:l.mode as 'average'|'last_year',refund:l.refunded?{percent:l.refund_percent as number,delay:l.refund_delay as number}:null,
    months:ms.map(m=>({amountMinor:Number(m.amount_minor),refundMinor:Number(m.refund_minor),edited:m.edited as boolean,refundEdited:m.refund_edited as boolean}))};
}
export async function refunded(sql: DB,id: string, percent=50,delay=2) {
  await sql`update public.budget_lines set refunded=true,refund_percent=${percent},refund_delay=${delay} where id=${id}`;
}
export async function payload(sql: DB,f:Fixture) {
  const line=(await lineState(sql,f.line))!, prev=(await lineState(sql,f.previous))!, next=(await lineState(sql,f.nextLine))!;
  return {line:structuredClone(line),basis:{line,previous:prev.months.map(m=>m.amountMinor),next:{lineId:f.nextLine,refund:next.refund,refundEdited:next.months.map(m=>m.refundEdited)}},nextYear:null,confirmedOverwrites:null as number|null};
}
export async function planView(sql: DB,plan: string):Promise<Plan & { lines: PreviousPlanLine[] }> {
  const [p]=await sql`select year from public.budget_plans where id=${plan}`;
  const sides=await sql`select category_id,side from public.budget_category_sides where plan_id=${plan}`;
  const ls=await sql`select id,kind,category_id from public.budget_lines where plan_id=${plan}`;
  const lines=await Promise.all(ls.map(async l=>({kind:l.kind as 'category'|'drobne',categoryId:l.category_id as string|null,...(await lineState(sql,l.id))!})));
  const members=await sql`select category_id from public.budget_drobne_members where plan_id=${plan}`;
  const categories=await sql`select id,active from public.categories`;
  return {year:p!.year,sides:new Map(sides.map(s=>[s.category_id,s.side])),lines,items:[],drobneMembers:members.map(m=>m.category_id),categories:categories.map(c=>({id:c.id,active:c.active}))};
}
export const itemInput=(f:Fixture)=>({planId:f.plan,name:'Invented item',kind:'wydatek' as const,categoryId:f.c,payments:[{month:1,amountMinor:12345},{month:1,amountMinor:678}],refunds:[{month:12,amountMinor:888}]});
export const refundInput=(refund:LineRefund,months: NonNullable<Awaited<ReturnType<typeof lineState>>>['months'], previousAmounts:number[]|null)=>({refund,months,previousAmounts});

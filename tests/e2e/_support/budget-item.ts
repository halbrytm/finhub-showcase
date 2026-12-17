/** B3/B4 invented frame content; calendar anchored to today's month, never owner data. */
import type {Sql} from 'postgres';
import {seedBudgetFrame} from './budget';
import {bankRow,category} from './seed';
export async function seedBudgetItemFrame(sql:Sql){
 const f=await seedBudgetFrame(sql);const travel=await category(sql,'Podróże i wakacje',{group:'osobiste'});
 const [holiday]=await sql<{id:string}[]>`select id from public.budget_items where name='Wakacje Chorwacja'`;
 const id=holiday!.id,early=Math.max(1,f.m-4),refundMonth=Math.max(1,f.m-2),later=Math.min(12,f.m+1);
 await sql.begin(async t=>{
  await t`set local session_replication_role=replica`;
  await t`delete from public.budget_pins where item_id=${id}`;
  await t`delete from public.budget_item_payments where item_id=${id}`;
  await t`update public.budget_items set category_id=${travel} where id=${id}`;
  for(const [month,amount] of [[early,100000],[f.m,200000],[later,300000]])await t`insert into public.budget_item_payments(item_id,month,amount_minor) values (${id},${month!},${amount!})`;
  await t`insert into public.budget_item_refunds(item_id,month,amount_minor) values (${id},${refundMonth},50000)`;
 });
 const framePieces:Record<string,string>={};
 for(const [label,month,day,amount,direction] of [['Booking.com',early,14,104000,'DBIT'],['Ryanair',f.m,3,80000,'DBIT'],['Booking.com · zwrot',refundMonth,2,30000,'CRDT'],['Decathlon',Math.max(1,f.m-3),20,20000,'DBIT']] as const){
  const tid=await bankRow(sql,label,{date:`${f.year}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}`,amount,direction,categoryId:travel});
  framePieces[label]=tid;
  // Frame's Decathlon is the extra piece of a split, not its parent amount.
  if(label==='Decathlon'){
   await sql`update public.transactions set amount_minor=25000,category_id=${f.cats.food!} where id=${tid}`;
   await sql`insert into public.transaction_split_parts(transaction_id,category_id,amount_minor) values (${tid},${travel},20000)`;
  }
  await sql`insert into public.budget_pins(transaction_id,part,item_id) values (${tid},${label==='Decathlon'?travel:null},${id})`;
 }
 const pickerTx=await bankRow(sql,'Zajęcia dzieci',{date:`${f.current}-12`,amount:320000,categoryId:f.cats.kids!});
 return {...f,id,travel,pickerTx,framePieces};
}

/** B7 is an earlier snapshot than B3: Ryanair is not yet pinned, only Booking's 1040 zł is. */
export async function prepareBudgetPickerFrame(sql:Sql,f:Awaited<ReturnType<typeof seedBudgetItemFrame>>){
 const sport=await category(sql,'Sport i rekreacja',{group:'osobiste'}),service=await category(sql,'Serwis auta',{group:'auto'});
 await sql`delete from public.budget_pins where item_id=${f.id} and transaction_id<>${f.framePieces['Booking.com']!}`;
 await sql`update public.budget_items set category_id=${sport} where name='Rower Ewa'`;
 await sql`update public.budget_items set category_id=${service} where name='Przegląd auta'`;
 await sql`update public.budget_items set category_id=${f.travel} where name like 'Ferie %'`;
 await sql`delete from public.budget_items where name in ('Zajęcia językowe (zwrot)','Rozliczenie ogrzewania')`;
 await sql.begin(async t=>{
  for(const [plan,name,categoryId,suggestion,amount] of [[f.plan,'Obóz Zosi',f.cats.kids!,false,320000],[f.nextPlan,'Wakacje Chorwacja',f.travel,true,600000]] as const){
   const [item]=await t<{id:string}[]>`insert into public.budget_items(plan_id,name,kind,category_id,suggestion) values (${plan},${name},'wydatek',${categoryId},${suggestion}) returning id`;
   await t`insert into public.budget_item_payments(item_id,month,amount_minor) values (${item!.id},${f.m},${amount})`;
  }
 });
 return f.framePieces['Ryanair']!;
}

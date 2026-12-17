/** W1/W1c/W1d invented frame values only; resetHousehold + global teardown restore/empty the stack. */
import type {Sql} from 'postgres';
import {fixtures} from './auth';
import {warsawToday} from './seed';
export async function seedPlanFrame(sql:Sql){
 const year=Number(warsawToday().slice(0,4))+1,plan=crypto.randomUUID(),previous=crypto.randomUUID();
 const cats:Record<string,string>={},lines:Record<string,string>={},items:Record<string,string>={};const f=fixtures();
 await sql.begin(async tx=>{
  await tx`set local session_replication_role=replica`;
  await tx`truncate public.budget_plans cascade`;
  await tx`insert into public.budget_plans(id,year) values (${plan},${year}),(${previous},${year-1})`;
  const small=[['Prezenty',1240],['Kino i wyjścia',960],['Książki',610],['Kwiaty',420],['Aplikacje',380],['Prasa',240],['Drobne naprawy',190]] as const;
  const specs=[['food','Żywność i chemia',3000,'codzienne'],['rent','Czynsz i opłaty',2400,'dom'],['fuel','Paliwo',800,'auto'],['kids','Zajęcia dzieci',900,'dzieci'],['health','Zdrowie i uroda',400,'osobiste'],['salary','Wynagrodzenie',9000,'przychody'],['zus','Wpływy - ZUS',1200,'przychody'],['interest','Oszczędności - odsetki',80,'oszczednosci']] as const;
  for(const [key,name,amount,group] of specs){const c=crypto.randomUUID(),l=crypto.randomUUID();cats[key]=c;lines[key]=l;
   await tx`insert into public.categories(id,name,color_group) values (${c},${name},${group}) on conflict(name) do update set id=excluded.id`;
   await tx`insert into public.budget_category_sides values (${plan},${c},${['salary','zus','interest'].includes(key)?'przychody':'wydatki'})`;
   await tx`insert into public.budget_lines(id,plan_id,kind,category_id,mode,refunded,refund_percent,refund_delay) values (${l},${plan},'category',${c},${key==='kids'?'last_year':'average'},${key==='health'},${key==='health'?80:null},${key==='health'?1:null})`;
   await tx`insert into public.budget_line_months(line_id,month,amount_minor,refund_minor,edited) select ${l},m,case when ${key}='kids' and m in (7,8) then 0 else ${amount*100} end,${key==='health'?32000:0},${key==='salary'} from generate_series(1,12) g(m)`;
  }
  // W1's item-only category: retired with no own line, so the abbreviated grid stays literal.
  cats.travel=crypto.randomUUID();await tx`insert into public.categories(id,name,active) values (${cats.travel},'Podróże',false)`;await tx`insert into public.budget_category_sides values (${plan},${cats.travel},'wydatki')`;
  const drobne=crypto.randomUUID();lines.drobne=drobne;await tx`insert into public.budget_lines(id,plan_id,kind) values (${drobne},${plan},'drobne')`;await tx`insert into public.budget_line_months(line_id,month,amount_minor) select ${drobne},m,60000 from generate_series(1,12) g(m)`;
  for(const [name,total] of small){const c=crypto.randomUUID();await tx`insert into public.categories(id,name) values (${c},${name}) on conflict(name) do update set id=excluded.id`;await tx`insert into public.budget_category_sides values (${plan},${c},'wydatki')`;await tx`insert into public.budget_drobne_members values (${plan},${c})`;
   await tx`insert into public.transactions(account_id,entry_reference,booking_date,transaction_date_resolved,status,amount_minor,currency,direction,category_id,category_source,raw_payload_id) values (${f.ids.accounts!},${crypto.randomUUID()},${`${year-1}-01-12`},${`${year-1}-01-12`},'BOOK',${total*100},'PLN','DBIT',${c},'manual',${f.ids.raw_payloads!})`;
  }
  for(const name of ['Przelewy własne','Wypłata gotówki','Oszczędności - wpłaty','Firmowe']){const c=crypto.randomUUID();await tx`insert into public.categories(id,name) values (${c},${name}) on conflict(name) do update set id=excluded.id`;await tx`insert into public.budget_category_sides values (${plan},${c},'poza_planem')`;}
  async function item(key:string,name:string,payments:[number,number][],refunds:[number,number,number][]=[],suggestion=false,kind='wydatek',p=plan){const i=crypto.randomUUID();items[key]=i;await tx`insert into public.budget_items(id,plan_id,name,kind,category_id,suggestion) values (${i},${p},${name},${kind},${cats[kind==='wydatek'?'travel':'salary']!},${suggestion})`;for(const [m,a] of payments)await tx`insert into public.budget_item_payments(item_id,month,amount_minor) values (${i},${m},${a*100})`;for(const [m,a,offset] of refunds)await tx`insert into public.budget_item_refunds(item_id,month,amount_minor,year_offset) values (${i},${m},${a*100},${offset})`;}
  await item('holiday',`Ferie ${year}`,[[1,800],[2,800]],[[1,300,1]]);await item('suggestion','Wakacje Chorwacja',[[4,2000],[7,4000]],[],true);await item('camp','Obóz Zosi',[[7,3200]],[[8,1000,0]],true);
 });
 return {year,plan,previous,cats,lines,items};
}

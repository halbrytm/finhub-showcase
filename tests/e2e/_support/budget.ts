/** Frame B1's invented content, moved to today's Warsaw month; resetHousehold owns cleanup.
 * Frame summary and detailed rows are illustrative, not arithmetically consistent: detailed rows
 * are seeded literally; the loader, not this seed, derives the summary. */
import type { Sql } from 'postgres';
import { fixtures } from './auth';
import { warsawToday } from './seed';
export async function seedBudgetFrame(sql:Sql,options:{draft?:boolean;overExpenses?:boolean;overInflows?:boolean}={}) {
 const current=warsawToday().slice(0,7),year=Number(current.slice(0,4)),m=Number(current.slice(5,7));const f=fixtures();
 const cats:Record<string,string>={},lines:Record<string,string>={};
 const id=()=>crypto.randomUUID();const p=id(),next=id();
 await sql.begin(async tx=>{
  await tx`set local session_replication_role=replica`;
  // Also supports reuse after the ordinary screen-shot fixture's beforeAll.
  await tx`truncate public.budget_baseline,public.budget_pins,public.budget_one_offs,public.budget_item_payments,public.budget_item_refunds,public.budget_items,public.budget_drobne_members,public.budget_line_months,public.budget_lines,public.budget_category_sides,public.budget_plans cascade`;
  await tx`insert into public.budget_plans(id,year,status,approved_at,approved_by) values (${p},${year},${options.draft?'draft':'approved'},${options.draft?null:new Date()},${options.draft?null:f.member.id}),(${next},${year+1},'draft',null,null)`;
  const specs=[['food','Żywność i chemia',3000,2140],['rent','Czynsz i opłaty',2400,2400],['fuel','Paliwo',800,910],['health','Zdrowie i uroda',1500,420],['gifts','Prezenty i wsparcie',400,250],['kids','Zajęcia dzieci',900,900],['salary','Wynagrodzenie',14000,14000],['zus','Wpływy - ZUS',1200,0],['interest','Oszczędności - odsetki',80,62],['vet','Weterynarz',0,0],['retired','Prenumerata Gazety',0,0],['hair','Fryzjer',0,120],['books','Książki',0,95],['cinema','Kino i koncerty',0,165],['presents','Prezenty',0,0],['apps','Aplikacje',0,0],['press','Prasa',0,0],['flowers','Kwiaty',0,0]] as const;
  const groups:Record<string,string>={food:'codzienne',rent:'dom',fuel:'auto',health:'osobiste',gifts:'osobiste',kids:'dzieci',salary:'przychody',zus:'przychody',interest:'oszczednosci'};
  const small=new Set(['hair','books','cinema','presents','apps','press','flowers']);
  async function transaction(key:string|null,amount:number,label:string,direction='DBIT',yearMonth=current){
   const tid=id();await tx`insert into public.transactions(id,account_id,entry_reference,booking_date,transaction_date_resolved,status,amount_minor,currency,direction,merchant_display,category_id,category_source,raw_payload_id) values (${tid},${f.ids.accounts!},${tid},${`${yearMonth}-12`},${`${yearMonth}-12`},'BOOK',${amount},'PLN',${direction},${label},${key===null?null:cats[key]!},${key===null?null:'manual'},${f.ids.raw_payloads!})`;return tid;
  }
  for(const [key,name,planned,actual] of specs){
   const c=id();cats[key]=c;await tx`insert into public.categories(id,name,active,color_group) values (${c},${name},${key!=='retired'},${groups[key]??'neutral'})`;
   const income=['salary','zus','interest'].includes(key);
   for(const plan of [p,next]) {
    await tx`insert into public.budget_category_sides(plan_id,category_id,side) values (${plan},${c},${income?'przychody':'wydatki'})`;
    if(small.has(key))await tx`insert into public.budget_drobne_members(plan_id,category_id) values (${plan},${c})`;
    else if(key!=='retired'){
     const l=id();if(plan===p)lines[key]=l;
     await tx`insert into public.budget_lines(id,plan_id,kind,category_id,refunded,refund_percent,refund_delay) values (${l},${plan},'category',${c},${key==='health'},${key==='health'?80:null},${key==='health'?1:null})`;
     await tx`insert into public.budget_line_months(line_id,month,amount_minor,refund_minor) select ${l},n,${planned*100},${key==='health'?120000:0} from generate_series(1,12) g(n)`;
    }
   }
   if(actual)await transaction(key,actual*100,name,income?'CRDT':'DBIT');
  }
  for(const plan of [p,next]){
   const d=id();await tx`insert into public.budget_lines(id,plan_id,kind) values (${d},${plan},'drobne')`;await tx`insert into public.budget_line_months(line_id,month,amount_minor) select ${d},n,60000 from generate_series(1,12) g(n)`;
  }
  // The frame's eleven zero/no-movement lines: the vet plus ten invented quiet categories.
  for(let n=0;n<10;n++){
   const c=id();await tx`insert into public.categories(id,name,color_group) values (${c},${`Invented quiet category ${n+1}`},'neutral')`;
   for(const plan of [p,next]){const l=id();await tx`insert into public.budget_category_sides(plan_id,category_id,side) values (${plan},${c},'wydatki')`;await tx`insert into public.budget_lines(id,plan_id,kind,category_id) values (${l},${plan},'category',${c})`;await tx`insert into public.budget_line_months(line_id,month,amount_minor) select ${l},n,0 from generate_series(1,12) g(n)`;}
  }
  const flag=await transaction('gifts',120000,'Media Expert');await tx`insert into public.budget_one_offs(transaction_id,part) values (${flag},null)`;
  await transaction('vet',32000,'Weterynarz');await transaction('retired',3900,'Prenumerata Gazety');
  for(let n=0;n<3;n++)await transaction(null,1234,`Invented uncategorised ${n}`);
  async function item(name:string,plan:string,planned:number,actual:number,kind='wydatek',month=m){
   const it=id();await tx`insert into public.budget_items(id,plan_id,name,kind,category_id) values (${it},${plan},${name},${kind},${cats[kind==='wydatek'?'gifts':'salary']!})`;await tx`insert into public.budget_item_payments(item_id,month,amount_minor) values (${it},${month},${planned})`;
   if(actual){const paidMonth=plan===p&&month!==m?`${year}-${String(month).padStart(2,'0')}`:current;const tid=await transaction(kind==='wydatek'?'gifts':'salary',actual,name,kind==='wydatek'?'DBIT':'CRDT',paidMonth);await tx`insert into public.budget_pins(transaction_id,part,item_id) values (${tid},null,${it})`;}return it;
  }
  const holiday=await item('Wakacje Chorwacja',p,200000,184000);await tx`insert into public.budget_item_payments(item_id,month,amount_minor) values (${holiday},${m===12?1:m+1},400000)`;await item('Rower Ewa',p,450000,0);await item('Rozliczenie ogrzewania',p,60000,64000,'wplyw');await item(`Ferie ${year+1} · zaliczka`,next,160000,80000);
  // Current-month overdue is meaningful whenever there is an earlier month this year.
  if(m>1){await item('Przegląd auta',p,90000,0,'wydatek',m-1);const r=await item('Zajęcia językowe (zwrot)',p,75000,75000,'wydatek',m-1);await tx`insert into public.budget_item_refunds(item_id,month,amount_minor) values (${r},${m-1},75000)`;}
  if(!options.draft)for(const [side,amount] of [['wydatki',1380000],['przychody',1528000]] as const)await tx`insert into public.budget_baseline(plan_id,month,source,side,line_kind,category_id,amount_minor) values (${p},${m},'line',${side},'category',${cats.food!},${amount})`;
  if(options.overExpenses)await transaction('food',2000000,'Invented over-plan expense');
  if(options.overInflows)await transaction('salary',2000000,'Invented over-plan inflow','CRDT');
 });
 return {current,year,m,plan:p,nextPlan:next,cats,lines};
}

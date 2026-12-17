import { describe, expect, it } from 'vitest';
import { input, data, plans, row } from './fixtures.ts';
const {buildBudgetScreen,showsNextYearCard,sheetYears}:typeof import('../../src/lib/budget/screen.ts')=await import(process.env.FINHUB_E1_SCREEN_COPY??'../../src/lib/budget/screen.ts');
const screen=(i=input())=>buildBudgetScreen(data(i),plans);
const clean=(s:string)=>s.replaceAll('\u00a0',' ');
describe('budget-e1 independently derived §4.8 display contract',()=>{
 it('AC49/R2 exact grosze feed each summary and line; totals are not sums of rounded figures',()=>{
  const i=input();i.monthData.rows=[row('a',10049,'DBIT',{categoryId:'c0'}),row('b',10049,'DBIT',{categoryId:'c0'}),row('refund',48,'CRDT',{categoryId:'c0'}),row('salary',1400050,'CRDT',{categoryId:'c1'})];
  const s=screen(i);
  expect(clean(s.summary!.expenses.actual)).toBe('−201 zł'); // 10049+10049−48 = 20050; rounding components first would give 200
  expect(clean(s.summary!.expenses.plan)).toBe('z planu −3 600 zł'); // 300049+60000 = 360049
  expect(clean(s.summary!.inflows.actual)).toBe('+14 001 zł');
  expect(clean(s.summary!.inflows.plan)).toBe('z planu +14 001 zł');
  expect(s.expenseLines!.shown.find(l=>l.key==='c0')).toMatchObject({plan:'−3\u00a0000',actual:'−201',remaining:'2\u00a0800'});
 });
 it('AC40/R6 flagged expense is separate under its category and outside; multi-piece link carries category AND month',()=>{
  const i=input();i.monthData.rows=[row('a',10049,'DBIT',{categoryId:'c0'}),row('b',20050,'DBIT',{categoryId:'c0'})];i.flags=[{transaction_id:'a',part:null},{transaction_id:'b',part:null}];
  const s=screen(i),l=s.expenseLines!.shown.find(l=>l.key==='c0')!;
  expect(l.actual).toBe('0');expect(l.oneOffs).toHaveLength(1);expect(l.oneOffs[0]).toMatchObject({label:'jednorazowe',actual:'−301',meta:'poza linią · w „Nieplanowane”'}); // #216: section renamed
  const q=new URL(l.oneOffs[0]!.href,'http://local').searchParams;
  expect(q.get('miesiac')).toBe('2027-06');expect(q.get('kategoria')).toBe('c0');
  expect(s.outside!.rows.map(r=>r.key)).toHaveLength(2);expect(clean(s.outside!.total)).toBe('−301 zł');
 });
 it('AC51 only flagged expenses, zero-plan debits, retired-without-line pieces; no ordinary credit, pinned, excluded, uncategorised or outside-side piece',()=>{
  const i=input();i.sides=[...i.sides,{category_id:'outside',side:'poza_planem'}];
  i.monthData.rows=[row('flag',49,'DBIT',{categoryId:'c0'}),row('zero',49,'DBIT',{categoryId:'c6'}),row('credit',49,'CRDT',{categoryId:'c6'}),row('retired',150,'CRDT',{categoryId:'c5'}),row('normal',100,'DBIT',{categoryId:'c0'}),row('excluded',100,'DBIT',{categoryId:'c6',excludedFromTotals:true}),row('uncat',100,'DBIT',{categoryId:null}),row('outside',100,'DBIT',{categoryId:'outside'})];
  i.flags=[{transaction_id:'flag',part:null}];
  i.monthData.rows.push(row('pinned',999,'DBIT',{categoryId:'c6'}));i.itemRows=i.monthData.rows;i.items=[{id:'pin-target',plan_id:'p',name:'Invented target',kind:'wydatek',category_id:'c0',suggestion:false,budget_plans:{year:2027}}];i.payments=[{item_id:'pin-target',month:12,amount_minor:1000}];i.pins=[{transaction_id:'pinned',part:null,item_id:'pin-target'}];
  const s=screen(i);
  // Membership only; the order is /pm-cpo's 2026-10-28 rule, fixed in order.test.ts (/cto).
  expect(s.outside!.rows.map(r=>r.href.split('?')[0]).sort()).toEqual(['/transakcje/flag','/transakcje/retired','/transakcje/zero']);
  expect(clean(s.outside!.total)).toBe('+1 zł'); // −49−49+150 = +52 grosze; sum of rounded rows would be +2 zł
  expect(s.outside!.rows.map(r=>clean(r.amount)).sort()).toEqual(['+2 zł','0 zł','0 zł']);
 });
 it('AC52 uncategorised pieces counted, filtered link; absent at zero; count kept on mixed currency',()=>{
  const i=input();expect(screen(i).uncategorised).toBeNull();
  i.monthData.rows=[row('u',300,'DBIT',{categoryId:null}),row('u2',50,'CRDT',{categoryId:null})];
  const s=screen(i);expect(s.uncategorised!.text).toContain('2 transakcje');
  const q=new URL(s.uncategorised!.href,'http://local').searchParams;expect(q.get('bez')).toBe('1');expect(q.get('miesiac')).toBe('2027-06');
  i.monthData.rows.push(row('eur',100,'DBIT',{categoryId:'c0',currency:'EUR'}));
  const mixed=screen(i);expect(mixed.mixed).toBe(true);expect(mixed.uncategorised).toEqual(s.uncategorised);
  expect([mixed.summary,mixed.expenseLines,mixed.inflowLines,mixed.outside]).toEqual([null,null,null,null]);expect(mixed.items).toEqual([]);expect(mixed.overdue).toEqual([]);
 });
 it('AC53 Drobne exposes every member actual including zero and refund',()=>{
  const i=input();i.monthData.rows=[row('a',12000,'DBIT',{categoryId:'c2'}),row('b',9500,'DBIT',{categoryId:'c3'}),row('c',16500,'CRDT',{categoryId:'c4'})];
  const l=screen(i).expenseLines!.shown.find(l=>l.members!==null)!;
  expect(l.members!.map(m=>[m.name,m.actual])).toEqual([['Fryzjer','−120'],['Książki','−95'],['Kino i koncerty','+165']]);
  i.monthData.rows=[];expect(screen(i).expenseLines!.shown.find(l=>l.members!==null)!.members!.map(m=>m.actual)).toEqual(['0','0','0']);
 });
 it('AC54 frozen baseline beside changed current plan; never shown on a draft',()=>{
  const i=input();i.plan!.status='approved';i.baseline=[{source:'line',side:'wydatki',amount_minor:500050},{source:'line_refund',side:'wydatki',amount_minor:10000},{source:'item_payment',side:'przychody',amount_minor:700049}];
  const s=screen(i);expect(clean(s.summary!.expenses.baseline!)).toBe('bazowy −4 901 zł');expect(clean(s.summary!.inflows.baseline!)).toBe('bazowy +7 000 zł');
  expect(s.summary!.expenses.plan).not.toBe(s.summary!.expenses.baseline);
  i.plan!.status='draft';expect(screen(i).summary!.expenses.baseline).toBeNull();expect(screen(i).summary!.inflows.baseline).toBeNull();
 });
 it('AC55 pin-only items from previous and next year, payment/refund-only own-year items, statuses; irrelevant absent',()=>{
  const i=input();i.items=['old','next','payment','refund','irrelevant'].map((id,k)=>({id,plan_id:k<2?id:'p',name:`Invented ${id}`,kind:'wydatek',category_id:'c0',suggestion:false,budget_plans:{year:k===0?2026:k===1?2028:2027}}));
  i.payments=i.items.map(r=>({item_id:r.id,month:r.id==='payment'?6:12,amount_minor:10000}));i.refunds=[{item_id:'refund',month:6,amount_minor:5050}];
  i.monthData.rows=[row('old-pin',1000,'DBIT',{categoryId:'c0'}),row('next-pin',2000,'DBIT',{categoryId:'c0'})];i.itemRows=i.monthData.rows;i.pins=[{transaction_id:'old-pin',part:null,item_id:'old'},{transaction_id:'next-pin',part:null,item_id:'next'}];
  const s=screen(i);// Membership only; the order is /pm-cpo's 2026-10-28 rule, fixed in order.test.ts (/cto).
  expect(s.items.map(r=>r.name).sort()).toEqual(['Invented next','Invented old','Invented payment','Invented refund']);const by=(n:string)=>s.items.find(r=>r.name===n)!;expect(by('Invented old').left).toContain('plan 2026');expect(by('Invented next').left).toContain('plan 2028');expect(by('Invented next').chips).toEqual([{text:'w trakcie',tone:'w_trakcie'}]);
 });
 it('R7 retired flagged inflow appears exactly once with date, plus amount and net total',()=>{
  const i=input();i.sides=i.sides.map(s=>s.category_id==='c5'?{...s,side:'przychody'}:s);i.monthData.rows=[row('r',12550,'CRDT',{categoryId:'c5'})];i.flags=[{transaction_id:'r',part:null}];
  const s=screen(i);expect(s.outside!.rows).toHaveLength(1);expect(s.outside!.rows[0]).toMatchObject({meta:'kategoria wycofana · 15 cze',amount:'+126 zł'});expect(s.outside!.total).toBe('+126 zł');
 });
 // Package 6 AC3 (/pm-cpo + owner 2026-10-28) replaced R3's year-total order on the phone: the month's actual, largest
 // first, ties by the month's plan, then by name; Drobne as any line. Rewritten by the package-6 verifier to that
 // criterion; the full edge set is tests/package-6-ab/order.test.ts. The grid (W1) keeps the year order (decision 12).
 it('R3→package-6 AC3 the month’s actual orders the lines, Drobne an ordinary position, and the order follows each month',()=>{
  const i=input();
  // June: Drobne spends most, Żywność less; Bez planu (plan 0) stays still → hidden.
  i.monthData.rows=[row('d',50000,'DBIT',{categoryId:'c2'}),row('f',100,'DBIT',{categoryId:'c0'})];
  expect(screen(i).expenseLines!.shown.map(l=>l.name)).toEqual(['Drobne wydatki','Żywność i chemia']);
  // July: the other way round.
  i.month='2027-07';i.monthData.rows=[row('d',100,'DBIT',{categoryId:'c2',resolvedDate:'2027-07-15'}),row('f',50000,'DBIT',{categoryId:'c0',resolvedDate:'2027-07-15'})];
  expect(screen(i).expenseLines!.shown.map(l=>l.name)).toEqual(['Żywność i chemia','Drobne wydatki']);
 });
 it.each([[10000,12000,'przekroczono o 20 zł','ponad plan +20 zł','−20','+20'],[10000,10000,'zostało 0 zł','brakuje 0 zł','0','0'],[12000,10000,'zostało 20 zł','brakuje 20 zł','20','20']])('R4 header and line wording plan=%i actual=%i',(p,a,expense,inflow,el,il)=>{
  const i=input();i.lines=i.lines.slice(0,2);i.members=[];for(const l of i.lines) for(const m of l.budget_line_months)m.amount_minor=p;
  i.monthData.rows=[row('a',a,'DBIT',{categoryId:'c0'}),row('b',a,'CRDT',{categoryId:'c1'})];const s=screen(i);
  expect(s.summary!.expenses.remaining).toBe(expense);expect(s.summary!.inflows.remaining).toBe(inflow);expect(s.summary!.expenses.over).toBe(a>p);expect(s.summary!.inflows.above).toBe(a>p);
  expect(s.expenseLines!.shown[0]!.remaining).toBe(el);expect(s.inflowLines!.shown[0]!.remaining).toBe(il);
 });
 it('R8 B1e boundary dates, only current month, no next-year plan of either status',()=>{
  expect(showsNextYearCard('2027-10-31','2027-10',[])).toBe(false);expect(showsNextYearCard('2027-11-01','2027-11',[])).toBe(true);expect(showsNextYearCard('2027-12-31','2027-12',[])).toBe(true);expect(showsNextYearCard('2027-11-01','2027-10',[])).toBe(false);
  for(const status of ['draft','approved'] as const)expect(showsNextYearCard('2027-11-01','2027-11',[{year:2028,status}])).toBe(false);
 });
 it('R9 sheet includes only plan years plus current, descending; B2 suggestion clause only with previous plan',()=>{
  expect(sheetYears([{year:2024,status:'approved'},{year:2028,status:'draft'}],2027).map(s=>s.year)).toEqual([2028,2027,2024]);
  const d=data();d.plan=null;d.state='no-plan';d.view=null;
  expect(buildBudgetScreen(d,[]).empty!.body).not.toContain('propozycje');expect(buildBudgetScreen(d,[{year:2026,status:'draft'}]).empty!.body).toContain('pozycje z 2026 trafią jako propozycje');
 });
});
it('budget-e1 AC49 full §4.8 totals: line refund, item payment/refund, flagged expense, cross-side pins counted once',()=>{
 const i=input();i.lines=i.lines.slice(0,2);i.members=[];
 for(const l of i.lines)for(const m of l.budget_line_months){m.amount_minor=l.category_id==='c0'?10000:20000;m.refund_minor=l.category_id==='c0'?2500:0;}
 i.items=['e','in'].map((id,k)=>({id,plan_id:'p',name:`Invented ${id}`,kind:k===0?'wydatek':'wplyw',category_id:k===0?'c0':'c1',suggestion:false,budget_plans:{year:2027}}));i.payments=[{item_id:'e',month:6,amount_minor:5000},{item_id:'in',month:6,amount_minor:3000}];i.refunds=[{item_id:'e',month:6,amount_minor:500}];
 i.monthData.rows=[row('ordinary',1000,'DBIT',{categoryId:'c0'}),row('refund',200,'CRDT',{categoryId:'c0'}),row('flagged',300,'DBIT',{categoryId:'c0'}),row('out-to-in',700,'DBIT',{categoryId:'c0'}),row('in-to-out',400,'CRDT',{categoryId:'c1'}),row('debit-in-to-out',600,'DBIT',{categoryId:'c1'}),row('income',2000,'CRDT',{categoryId:'c1'}),row('income-refund',100,'DBIT',{categoryId:'c1'}),row('credit-out-to-in',300,'CRDT',{categoryId:'c0'})];
 i.flags=[{transaction_id:'flagged',part:null}];i.pins=[['out-to-in','in'],['in-to-out','e'],['debit-in-to-out','e'],['credit-out-to-in','in']].map(([transaction_id,item_id])=>({transaction_id:transaction_id!,item_id:item_id!,part:null}));i.itemRows=i.monthData.rows;
 const s=screen(i);expect(s.summary!.expenses).toMatchObject({actual:'−13 zł',plan:'z planu −120 zł',remaining:'zostało 107 zł'});expect(s.summary!.inflows).toMatchObject({actual:'+15 zł',plan:'z planu +230 zł',remaining:'brakuje 215 zł'});expect(s.expenseLines!.shown[0]!.actual).toBe('−8');
});

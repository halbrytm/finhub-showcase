import {expect,it} from 'vitest';
import {execFileSync} from 'node:child_process';
const {gridView}=await import(process.env.FINHUB_E4_VIEW??'../../src/lib/budget/grid-screen') as typeof import('../../src/lib/budget/grid-screen');
import {data,item,months} from './fixtures';
const {byPlannedYearTotal}=await import(process.env.FINHUB_E4_ROWS??'../../supabase/functions/_shared/budget/grid-rows.ts') as typeof import('../../supabase/functions/_shared/budget/grid-rows.ts');
import {routeTemplate} from '../../supabase/functions/_shared/usage/routes.ts';

it('AC57/58 twelve calendar months, year totals, monthly and cumulative net: independent arithmetic',()=>{
 const d=data();d.items=[item('holiday',{payments:[{month:1,amountMinor:80000},{month:2,amountMinor:80000}],refunds:[{month:1,amountMinor:30000,yearOffset:1}]})];
 const v=gridView(d,d);
 expect(v.expenseLines[0]!.amount).toEqual(Array(12).fill(300000));expect(v.expenseLines[0]!.amountTotal).toBe(3600000);
 expect(v.grid.plannedExpenses.totalMinor).toBe(3856000); // 36,000 + 960 + 1,600 zł
 expect(v.grid.net.months).toEqual([512000,512000,...Array(10).fill(592000)]);
 expect(v.grid.net.totalMinor).toBe(6944000);
 expect(v.grid.cumulativeNet).toEqual([512000,1024000,1616000,2208000,2800000,3392000,3984000,4576000,5168000,5760000,6352000,6944000]);
});
it('AC57a absolute net order, Drobne participates, ties Polish names; suggestions last even if much larger',()=>{
 const d=data();d.lines.push({id:'d',kind:'drobne',categoryId:null,mode:'average',refund:null,months:months(700000)});
 d.items=[item('Zeta'),item('Alfa'),item('Suggestion',{suggestion:true,payments:[{month:1,amountMinor:99999999}]})];
 const v=gridView(d,d);expect(v.expenseLines.map(l=>l.name)).toEqual(['Drobne wydatki','Żywność','Zdrowie']);expect(v.expenseItems.map(i=>i.name)).toEqual(['Alfa','Zeta','Suggestion']);
 const rows=[{name:'B',total:-100},{name:'A',total:100},{name:'C',total:200}];
 expect(byPlannedYearTotal(rows,{total:r=>r.total,counts:()=>true,name:r=>r.name},(a,b)=>a.localeCompare(b)).map(r=>r.name)).toEqual(['C','A','B']);
 expect(rows.map(r=>r.name)).toEqual(['B','A','C']);
});
it('AC57e payment plus refund is a balance, and several payments and refund-only are distinct non-inplace shapes',()=>{
 const d=data();d.items=[item('Mixed',{payments:[{month:4,amountMinor:320000},{month:5,amountMinor:100},{month:5,amountMinor:200}],refunds:[{month:4,amountMinor:100000},{month:6,amountMinor:5000}]})];
 const r=gridView(d,d).expenseItems[0]!;
 expect(r.months[3]).toMatchObject({balanceMinor:220000,shape:'mixed'});expect(r.months[4]).toMatchObject({balanceMinor:300,shape:'several'});expect(r.months[5]).toMatchObject({balanceMinor:-5000,shape:'refund'});expect(r.totalMinor).toBe(215300);
});
it('AC57d prior-year item shows only this-year refunds; not prior payments, suggestions, wpływ, or refunds in Y−1',()=>{
 const d=data();d.previousItems=[item('Old',{payments:[{month:2,amountMinor:999000}],refunds:[{month:2,amountMinor:1000},{month:3,amountMinor:25000,yearOffset:1}]}),item('Old suggestion',{suggestion:true,refunds:[{month:1,amountMinor:777,yearOffset:1}]}),item('Old income',{kind:'wplyw',refunds:[{month:1,amountMinor:888,yearOffset:1}]})];
 const v=gridView(d,d);expect(v.expenseItems).toHaveLength(1);expect(v.expenseItems[0]).toMatchObject({name:'Old · z planu 2026',fromPreviousYear:true,record:null,totalMinor:-25000});
 expect(v.expenseItems[0]!.months[1]!.balanceMinor).toBe(0);expect(v.expenseItems[0]!.months[2]!.balanceMinor).toBe(-25000);expect(v.grid.net.months[2]).toBe(617000);
});
it('AC8 suggestions affect no sums, W1d income items count, outside categories are names only',()=>{
 const d=data();const before=gridView(d,d);d.items=[item('Suggestion',{suggestion:true,payments:[{month:1,amountMinor:99999999}],refunds:[{month:2,amountMinor:88888}]}),item('Premia',{kind:'wplyw',payments:[{month:4,amountMinor:500000}]})];
 const v=gridView(d,d);expect(v.grid.plannedExpenses).toEqual(before.grid.plannedExpenses);expect(v.expenseItemsTotal.total).toBe(0);expect(v.inflowItemsTotal.total).toBe(500000);expect(v.grid.net.months[3]).toBe(1092000);expect(v.outsidePlan).toEqual([{categoryId:'outside',name:'Firmowe'}]);
});
// Across the budget work (de0e729 to 989bee0, the last budget deploy), not the file on disk: AC59 bounds the budget
// tasks, and the shell changed after them (the top band's room, owner 2026-10-29).
it('AC59 forbidden shell paths are unchanged from base',()=>{for(const p of ['src/app/(app)/layout.tsx','src/components/app-shell.tsx'])expect(execFileSync('git',['show',`989bee0:${p}`],{encoding:'utf8'})).toBe(execFileSync('git',['show',`de0e729:${p}`],{encoding:'utf8'}));});
// #212 N3 (Codex A7-4): /plan/[rok] is now a named screen in the usage catalogue (was: deliberately `other`).
it('route catalogue names /plan/[rok]',()=>{expect(routeTemplate('/plan/2027')).toBe('/plan/[rok]');});

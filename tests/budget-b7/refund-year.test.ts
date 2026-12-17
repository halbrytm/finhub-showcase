/** B7 expectations from AC30/30a, §4.5/4.8 and D-2/3; invented integers only. */
import { describe, expect, it } from 'vitest';
import { planGrid } from '../../supabase/functions/_shared/budget/grid.ts';
import { budgetMonthView } from '../../supabase/functions/_shared/budget/month.ts';
import { itemView, monthItems } from '../../supabase/functions/_shared/budget/items.ts';
import { refundYear } from '../../supabase/functions/_shared/budget/refund-year.ts';
import { prefillPlan } from '../../supabase/functions/_shared/budget/prefill.ts';
import type { ItemRefund, Plan, PlanItem } from '../../supabase/functions/_shared/budget/types.ts';
import { context, oldPlan } from '../budget-b4a/fixtures.ts';
export const expense = (changes: Partial<PlanItem> = {}): PlanItem => ({
  id:'invented-expense',kind:'wydatek',categoryId:'expense',suggestion:false,
  payments:[{month:12,amountMinor:10000}],
  refunds:[{month:12,amountMinor:1000},{month:1,amountMinor:3000,yearOffset:1},{month:12,amountMinor:2000,yearOffset:1}],...changes,
});
export const emptyPlan = (year:number, items:PlanItem[]=[], previousPlanItems:PlanItem[]=[]):Plan => ({
  year,items,previousPlanItems,sides:new Map(),lines:[],drobneMembers:[],categories:[],
});
describe('B7 pure refund-year criteria',()=>{
  it('AC30a every calendar-year grid figure excludes next-year refunds and counts them once next year',()=>{
    const i=expense();
    const a=planGrid(emptyPlan(2026,[i]));
    expect(a.itemExpenseRefunds).toEqual({months:[0,0,0,0,0,0,0,0,0,0,0,1000],totalMinor:1000});
    expect(a.plannedExpenses).toEqual({months:[0,0,0,0,0,0,0,0,0,0,0,9000],totalMinor:9000});
    expect(a.net.totalMinor).toBe(-9000);expect(a.cumulativeNet.at(-1)).toBe(-9000);
    const suggestion=expense({id:'invented-suggestion',suggestion:true});
    const b=planGrid(emptyPlan(2027,[],[i,suggestion]));
    expect(b.itemExpenseRefunds).toEqual({months:[3000,0,0,0,0,0,0,0,0,0,0,2000],totalMinor:5000});
    expect(b.plannedExpenses).toEqual({months:[-3000,0,0,0,0,0,0,0,0,0,0,-2000],totalMinor:-5000});
    expect(b.itemExpensePayments.totalMinor).toBe(0);expect(b.plannedInflows.totalMinor).toBe(0);
    expect(b.net.totalMinor).toBe(5000);expect(b.cumulativeNet).toEqual([3000,3000,3000,3000,3000,3000,3000,3000,3000,3000,3000,5000]);
    for(let month=1;month<=12;month++) {
      const figures=budgetMonthView({plan:emptyPlan(2027,[],[i,suggestion]),month,rows:[],pins:[],flags:[]}).figures;
      expect(figures).toMatchObject({plannedExpensesMinor:month===1?-3000:month===12?-2000:0,plannedInflowsMinor:0});
    }
  });
  it('D-2 resolved year: omitted and zero stay in Y, one reaches Y+1; invalid offsets reject',()=>{
    expect(refundYear(2026,{month:1,amountMinor:1})).toBe(2026);
    expect(refundYear(2026,{month:1,amountMinor:1,yearOffset:0})).toBe(2026);
    expect(refundYear(2026,{month:1,amountMinor:1,yearOffset:1})).toBe(2027);
    for(const yearOffset of [-1,2,99,0.5]) expect(()=>refundYear(2026,{month:1,amountMinor:1,yearOffset} as ItemRefund)).toThrow();
  });
  it('D-3 progress keeps every refund; overdue changes at the month boundary in the resolved year',()=>{
    const entry={planYear:2026,item:expense({refunds:[{month:1,amountMinor:3000,yearOffset:1}]})};
    for(const today of ['2026-02-01','2026-12-31','2027-01-31']) {
      const v=itemView(entry,{today,rows:[],pins:[]})!;
      expect(v.progress).toMatchObject({refundsPlannedMinor:3000});expect(v.refundOverdue).toBe(false);
    }
    expect(itemView(entry,{today:'2027-02-01',rows:[],pins:[]})!.refundOverdue).toBe(true);
    const all=itemView({planYear:2026,item:expense()},{today:'2027-01-01',rows:[],pins:[]})!;
    expect(all.progress).toMatchObject({plannedMinor:10000,refundsPlannedMinor:6000});
    expect(all.refundOverdue).toBe(true);
    const list=monthItems({year:2027,month:1,today:'2026-10-01',items:[entry],rows:[],pins:[]});
    expect(list).toHaveLength(1);expect(list[0]!.plannedInMonth).toBe(true);
  });
  it('AC48 suggestions shift both refund years one year on without mutating the source',()=>{
    const original={...expense(),name:'Invented journey'};
    const previous=oldPlan({items:[original]});const before=structuredClone(previous);
    const result=prefillPlan(context([],{previousPlan:previous}));
    expect(result.kind).not.toBe('mixed-currencies');
    if(result.kind==='mixed-currencies') throw new Error('PLN fixture');
    expect(result.items[0]).toMatchObject({name:'Invented journey',suggestion:true,refunds:[
      {month:12,amountMinor:1000},{month:1,amountMinor:3000,yearOffset:1},{month:12,amountMinor:2000,yearOffset:1},
    ]});
    expect(previous).toEqual(before);
  });
});

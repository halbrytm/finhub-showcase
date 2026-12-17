import {expect,it,vi} from 'vitest';
import type {Supabase} from '../../src/lib/transakcje/data.ts';
import {readLineYearTotals} from '../../src/lib/budget/year-totals.ts';
it('budget-e1 R3 one set-based year read, exact sum of twelve net months, negative net and Drobne keys',async()=>{
 const rows=[{kind:'category',category_id:'refunded',budget_line_months:Array.from({length:12},()=>({amount_minor:10049,refund_minor:9050}))},{kind:'category',category_id:'negative',budget_line_months:[{amount_minor:1000,refund_minor:5000}]},{kind:'drobne',category_id:null,budget_line_months:[{amount_minor:49,refund_minor:0},{amount_minor:49,refund_minor:0}]}];
 const q={select:vi.fn(),eq:vi.fn(),order:vi.fn(),range:vi.fn(async()=>({data:rows,error:null}))};q.select.mockReturnValue(q);q.eq.mockReturnValue(q);q.order.mockReturnValue(q);const from=vi.fn(()=>q);
 const totals=await readLineYearTotals({from} as unknown as Supabase,2027);
 expect([...totals]).toEqual([['refunded',11988],['negative',-4000],['drobne',98]]);expect(from).toHaveBeenCalledExactlyOnceWith('budget_lines');expect(q.eq).toHaveBeenCalledWith('budget_plans.year',2027);expect(q.range).toHaveBeenCalledOnce();expect(q.select.mock.calls[0]![0]).toContain('budget_line_months(amount_minor, refund_minor)');
});

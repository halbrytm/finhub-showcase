/** The existing E1 screen-data adapter also reads refunds. AC30a applies to every figure;
 * these are Vitest data/formatting tests, not browser layout assertions. */
import { expect,it } from 'vitest';
import { input,data,plans,row } from '../budget-e1/fixtures.ts';
import { buildBudgetScreen } from '../../src/lib/budget/screen.ts';
const clean=(s:string)=>s.replaceAll('\u00a0',' ');
function fixture(planYear=2027) {
  const i=input();
  i.items=[{id:'invented-trip',plan_id:planYear===2027?'p':'old',name:'Invented journey',kind:'wydatek',category_id:'c0',suggestion:false,budget_plans:{year:planYear}}];
  i.payments=[{item_id:'invented-trip',month:6,amount_minor:10000}];
  return i;
}
it('AC30a E1 item-month figure in Y excludes a same-month-number refund in Y+1',()=>{
  const i=fixture();i.refunds=[{item_id:'invented-trip',month:6,amount_minor:3000,year_offset:1}];
  const screen=buildBudgetScreen(data(i),plans);
  expect(clean(screen.items[0]!.right)).toContain('−100');
});
it('AC30a/§4.10 E1 prior-year item shows its planned refund this month, not a zero pinned figure',()=>{
  const i=fixture(2026);i.payments[0]!.month=12;
  i.refunds=[{item_id:'invented-trip',month:6,amount_minor:3000,year_offset:1}];
  const screen=buildBudgetScreen(data(i),plans);
  expect(screen.items).toHaveLength(1);
  expect(clean(screen.items[0]!.right)).toContain('+30');
});
it('D-3 E1 overdue refund figure excludes future-year refunds even if the month number is earlier',()=>{
  const i=fixture();i.payments[0]!.month=1;
  i.refunds=[{item_id:'invented-trip',month:5,amount_minor:1000,year_offset:0},{item_id:'invented-trip',month:5,amount_minor:9000,year_offset:1}];
  i.itemRows=[row('invented-paid',10000,'DBIT',{categoryId:'c0',resolvedDate:'2027-01-15'})];
  i.pins=[{transaction_id:'invented-paid',part:null,item_id:'invented-trip'}];
  const screen=buildBudgetScreen(data(i),plans);
  expect(screen.overdue).toHaveLength(1);
  expect(clean(screen.overdue[0]!.right)).toBe('+10 zł');
});

it('D-3 payment branch cannot mark a future-plan payment overdue when its month number is earlier',()=>{
  const i=fixture(2028);i.payments[0]!.month=1;
  i.itemRows=[row('invented-deposit',1000,'DBIT',{categoryId:'c0',resolvedDate:'2027-06-15'})];
  i.pins=[{transaction_id:'invented-deposit',part:null,item_id:'invented-trip'}];
  const assembled=data(i);
  expect(assembled.items[0]).toMatchObject({status:'w_trakcie',refundOverdue:false});
  const screen=buildBudgetScreen(assembled,plans);
  expect(screen.items).toHaveLength(1);
  expect(screen.overdue).toHaveLength(0);
});
it('D-3 payment branch includes all prior-year payments, including later month numbers',()=>{
  const i=fixture(2026);i.payments=[{item_id:'invented-trip',month:12,amount_minor:10000}];
  // A foreign item can be supplied by its overdue refund, without a current-month pin.
  i.refunds=[{item_id:'invented-trip',month:1,amount_minor:1000,year_offset:1}];
  const screen=buildBudgetScreen(data(i),plans);
  expect(screen.overdue).toHaveLength(1);
  expect(clean(screen.overdue[0]!.right)).toBe('−100 zł');
});

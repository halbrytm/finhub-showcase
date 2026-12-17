import { describe, expect, it } from 'vitest';
import type { AssemblyInput } from '../../src/lib/budget/assemble.ts';
const {assembleBudgetMonth,baselineFigures}:typeof import('../../src/lib/budget/assemble.ts') = await import(process.env.FINHUB_B5B2_ASSEMBLY_COPY ?? '../../src/lib/budget/assemble.ts');
function input():AssemblyInput {
  return {month:'2027-06',today:'2027-06-01',currentMonth:'2027-06',plan:{id:'p',year:2027,status:'draft'},
    monthData:{rows:[],categories:[{id:'c',name:'Invented category',active:true,isOwnTransfer:false,colorGroup:'neutral'}],accounts:[],pendingIds:[],newIds:[]},
    sides:[{category_id:'c',side:'wydatki'}],members:[],items:[],payments:[],refunds:[],pins:[],flags:[],itemRows:[],baseline:[],
    lines:[{id:'line',kind:'category',category_id:'c',budget_line_months:Array.from({length:12},(_,i)=>({month:12-i,amount_minor:(12-i)*100,refund_minor:12-i}))}]};
}
describe('#130 pure row assembly boundaries',()=>{
  it('out-of-order embedded months are selected by month number; inputs stay unchanged',()=>{
    const i=input(),before=structuredClone(i);
    const data=assembleBudgetMonth(i);
    expect(data.view!.figures).toMatchObject({plannedExpensesMinor:594,plannedInflowsMinor:0});
    expect(i).toEqual(before);expect(data.monthData).toBe(i.monthData);
  });
  it('fewer than twelve stored months is refused instead of showing a partial plan',()=>{
    const i=input();i.lines[0]!.budget_line_months.pop();
    expect(()=>assembleBudgetMonth(i)).toThrow('January through December');
  });
  it('twelve rows with a duplicate month and a missing month is refused',()=>{
    const i=input();i.lines[0]!.budget_line_months[0]!.month=11;
    expect(()=>assembleBudgetMonth(i)).toThrow('January through December');
  });
  it('baseline source signs and frozen sides are summed without current identities, including negative resolved amounts',()=>{
    const baseline:AssemblyInput['baseline']=[
      {source:'line',side:'wydatki',amount_minor:1000},
      {source:'line_refund',side:'wydatki',amount_minor:200},
      {source:'item_payment',side:'wydatki',amount_minor:300},
      {source:'item_refund',side:'wydatki',amount_minor:40},
      {source:'line',side:'przychody',amount_minor:5000},
      {source:'line_refund',side:'przychody',amount_minor:-50},
      {source:'item_payment',side:'przychody',amount_minor:700},
    ];
    expect(baselineFigures(baseline)).toEqual({plannedExpensesMinor:1060,plannedInflowsMinor:5750});
    const i=input();i.plan!.status='approved';i.baseline=baseline;
    expect(assembleBudgetMonth(i).baseline).toEqual({plannedExpensesMinor:1060,plannedInflowsMinor:5750});
  });
  it('current month lists overdue payments and refunds, excludes suggestions and unscheduled future items',()=>{
    const i=input();
    i.items=['due','refund','suggestion','future'].map(id=>({id,plan_id:'p',name:`Invented ${id}`,kind:'wydatek',category_id:'c',suggestion:id==='suggestion',budget_plans:{year:2027}}));
    i.payments=i.items.map(row=>({item_id:row.id,month:row.id==='future'?12:1,amount_minor:100}));
    i.refunds=[{item_id:'refund',month:5,amount_minor:20}];
    const data=assembleBudgetMonth(i);
    expect(data.items.map(row=>row.item.id)).toEqual(['due','refund']);
    expect(data.items.map(row=>row.status)).toEqual(['zalegla','zalegla']);
    expect(data.items.find(row=>row.item.id==='refund')!.refundOverdue).toBe(true);
    expect(data.view!.figures).toMatchObject({plannedExpensesMinor:594});
  });
});

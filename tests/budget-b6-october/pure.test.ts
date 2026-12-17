import { describe,expect,it } from 'vitest';
import { resolve } from 'node:path';
import type { OctoberInput } from '../../supabase/functions/_shared/budget/october.ts';
import type { ListRow } from '../../supabase/functions/_shared/transactions/filter.ts';
const path=resolve(process.env.OCTOBER_MUTATION_ROOT ?? process.cwd(),'supabase/functions/_shared/budget/october.ts');
const {octoberOnly,octoberOnlyRefusal}=await import(path) as typeof import('../../supabase/functions/_shared/budget/october.ts');
function fixture():OctoberInput {
  const rows:ListRow[]=[
    {id:'dbit',amountMinor:10001,direction:'DBIT',categoryId:'c'},
    {id:'crdt',amountMinor:2000,direction:'CRDT',categoryId:'c'},
    {id:'pin',amountMinor:555,direction:'DBIT',categoryId:'c'},
    {id:'flag',amountMinor:666,direction:'DBIT',categoryId:'c'},
    {id:'small-a',amountMinor:100,direction:'DBIT',categoryId:'a'},
    {id:'small-b',amountMinor:300,direction:'CRDT',categoryId:'b'},
  ].map(r=>({...r,accountId:'bank',resolvedDate:'2026-10-31',currency:'PLN',categoryIsOwnTransfer:false,
    excludedFromTotals:false,merchantDisplay:null,descriptionRaw:null} as ListRow));
  const months=Array.from({length:12},()=>({amountMinor:2000,edited:true,refundMinor:1000,refundEdited:false}));
  months[9]={...months[9]!,amountMinor:777};
  months[10]={...months[10]!,refundMinor:389};
  months[11]={...months[11]!,refundMinor:123,refundEdited:true};
  const next=Array.from({length:12},()=>({amountMinor:999,edited:true,refundMinor:500,refundEdited:false}));
  next[0]={...next[0]!,refundMinor:194};
  next[1]={...next[1]!,refundMinor:888,refundEdited:true};
  return {year:2026,pieces:{rows,sides:new Map([['c','wydatki'],['a','wydatki'],['b','wydatki']]),
    pins:[{transactionId:'pin',part:null,itemId:'item',itemKind:'wydatek'}],flags:[{transactionId:'flag',part:null}]},drobneMembers:['a','b'],
    lines:[{lineId:'line',kind:'category',categoryId:'c',refund:{percent:50,delay:1},months,
      previousAmounts:Array(12).fill(2222),next:{lineId:'next',refund:{percent:25,delay:3},months:next}},
    {lineId:'drobne',kind:'drobne',categoryId:null,refund:null,months:months.map(m=>({...m,refundMinor:0,refundEdited:false})),previousAmounts:null,next:null}]};
}
describe('October-only rules derived from §7 and AC17–AC19',()=>{
  it('base net excludes pins/flags, overwrites hand edits exactly, clears only October edited flag, sums Drobne signed nets',()=>{
    const input=fixture(), before=structuredClone(input),r=octoberOnly(input);
    expect(r.ok).toBe(true); if(!r.ok) throw Error('missing figures');
    expect(r.lines.map(l=>[l.lineId,l.newMinor,l.wasEdited])).toEqual([['line',8001,true],['drobne',-200,true]]);
    expect(r.cells.find(c=>c.lineId==='line'&&c.month===10)).toMatchObject({amountMinor:8001,edited:false});
    expect(input).toEqual(before);
    for(const c of r.cells) {
      if(c.year!==2026||c.month!==10) expect([c.amountMinor,c.edited]).toEqual([c.before.amountMinor,c.before.edited]);
      expect(c.before.refundEdited ? c.refundMinor===c.before.refundMinor : true).toBe(true);
    }
  });
  it('refunds half up and previous-year fallback, hand-edited refunds preserved, 2027 dependency follows',()=>{
    const input=fixture(),r=octoberOnly(input); if(!r.ok) throw Error('missing figures');
    expect(r.lines[0]!.refunds).toEqual([{month:1,oldMinor:1000,newMinor:1111},{month:11,oldMinor:389,newMinor:4001}]);
    expect(r.lines[0]!.next!.refunds).toEqual([{month:1,oldMinor:194,newMinor:2000}]);
    expect(r.cells.some(c=>c.lineId==='line'&&c.month===12)).toBe(false);
    input.lines[0]!.previousAmounts=null;
    const missing=octoberOnly(input); if(!missing.ok) throw Error('missing figures');
    expect(missing.lines[0]!.refunds[0]).toEqual({month:1,oldMinor:1000,newMinor:0});
  });
  it('all stored rows changed are explicitly enumerated; repeated computation yields zero changes',()=>{
    const input=fixture(),r=octoberOnly(input); if(!r.ok) throw Error('missing figures');
    for(const c of r.cells) {
      const l=input.lines.find(l=>l.lineId===c.lineId);
      const ms=l?.months ?? input.lines[0]!.next!.months;
      Object.assign(ms[c.month-1]!,{amountMinor:c.amountMinor,edited:c.edited,refundMinor:c.refundMinor});
    }
    expect(octoberOnly(input)).toMatchObject({ok:true,cells:[]});
  });
  it('refuses no plan/approved, and Warsaw instant boundary rather than UTC date',()=>{
    const base={year:2026,now:new Date('2026-10-31T23:00:00Z')};
    expect(octoberOnlyRefusal({...base,plan:null})).toBe('no-plan');
    expect(octoberOnlyRefusal({...base,plan:{status:'approved'}})).toBe('not-draft');
    expect(octoberOnlyRefusal({...base,plan:{status:'draft'}})).toBeNull();
    expect(octoberOnlyRefusal({...base,now:new Date('2026-10-31T22:59:59.999Z'),plan:{status:'draft'}})).toBe('october-open');
  });
});

import { expect,it } from 'vitest';
import { planOwnTransferPairs,type PairCandidate } from '../../supabase/functions/_shared/pairs/match.ts';
import { findLinkCandidates } from '../../supabase/functions/_shared/pairs/candidates.ts';
import { findGaps } from '../../supabase/functions/_shared/pairs/gaps.ts';
const a='PL11111111111111111111111111',b='PL22222222222222222222222222';
const accounts=[{id:'a',ownNumber:a},{id:'b',ownNumber:b}];
const h: PairCandidate={id:'h',accountId:'a',status:'HOLD',holdState:'pending',direction:'DBIT',amountMinor:12345,currency:'PLN',resolvedDate:'2026-10-15',categoryId:null,counterpartyNumber:b,paired:false,brokenByMember:false};
const r: PairCandidate={...h,id:'r',accountId:'b',status:'BOOK',holdState:null,direction:'CRDT',counterpartyNumber:null};
function plan(candidates:PairCandidate[]) { return planOwnTransferPairs({candidates,accounts,ownTransferCategoryIds:new Set(['own']),windowDays:3}); }
it('AC21/22/23/25/43: pending is not permission to bypass evidence or any candidate guard',()=>{
  expect(plan([h,r])).toEqual([{debitId:'h',creditId:'r',evidence:'number'}]);
  for(const change of [ {holdState:'expired'},{holdState:'paired'},{holdState:null},{holdState:undefined},
    {brokenByMember:true},{paired:true},{resolvedDate:'2025-12-31'}, {amountMinor:12346}, {currency:'EUR'},
    {direction:'CRDT' as const},{accountId:'b'},{resolvedDate:'2026-10-11'},{counterpartyNumber:null},
    {counterpartyNumber:'PL33333333333333333333333333',categoryId:'own'}]) {
    expect(plan([{...h,...change},r]),JSON.stringify(change)).toEqual([]);
  }
  expect(plan([{...h,counterpartyNumber:null,categoryId:'own'},{...r,categoryId:'own'}]))
    .toEqual([{debitId:'h',creditId:'r',evidence:'category'}]);
  expect(plan([{...h,counterpartyNumber:null,categoryId:'own'},r])).toEqual([]);
});
it('AC24/43: mixed hold/booked equal counts in date order; unequal counts none',()=>{
  const h2={...h,id:'h2',status:'BOOK',resolvedDate:'2026-10-16'};
  const r2={...r,id:'r2',status:'HOLD',holdState:'pending',resolvedDate:'2026-10-16'};
  expect(plan([r2,h2,r,h])).toEqual([{debitId:'h',creditId:'r',evidence:'number'},{debitId:'h2',creditId:'r2',evidence:'number'}]);
  expect(plan([h2,r,h])).toEqual([]);
});
it('AC33/44: from a pending side, pending and broken rows offered; expired/paired/old/bad fit never offered',()=>{
  const pending={...r,id:'pending',status:'HOLD',holdState:'pending',brokenByMember:true};
  expect(findLinkCandidates({row:h,others:[r,pending,{...pending,id:'expired',holdState:'expired'},
    {...pending,id:'paired',holdState:'paired'},{...r,id:'used',paired:true},{...r,id:'far',resolvedDate:'2026-10-19'}],windowDays:3}).map(x=>x.id)).toEqual(['pending','r']);
});
it('§4.6: a pending candidate with complete opposite coverage is never a gap',()=>{
  const covered=accounts.map(x=>({...x,coverage:{from:'2026-01-01',to:'2026-12-31'}}));
  expect(findGaps({candidates:[h],accounts:covered,windowDays:3})).toEqual([]);
  expect(findGaps({candidates:[{...h,status:'BOOK',holdState:null}],accounts:covered,windowDays:3})).toEqual(['h']);
});

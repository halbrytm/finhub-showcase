import { expect,it } from 'vitest';
import { itemView } from '@shared/budget/items.ts';
import type { PreviousPlanItem } from '@shared/budget/types.ts';
import { row,pin } from '../budget-b5b1/fixtures.ts';
const { buildItemScreen }=await import(process.env.FINHUB_E2_SCREEN_COPY??'../../src/lib/budget/item-screen.ts') as typeof import('../../src/lib/budget/item-screen.ts');
function screen({paid=0,refund=0,kind='wydatek',today='2027-06-01',excluded=false}:{paid?:number;refund?:number;kind?:'wydatek'|'wplyw';today?:string;excluded?:boolean}={}){
 const item:PreviousPlanItem={id:'item',name:'Invented journey',categoryId:'piece-category',kind,suggestion:false,payments:[{month:5,amountMinor:10001}],refunds:kind==='wydatek'?[{month:5,amountMinor:3001},{month:1,yearOffset:1,amountMinor:5001}]:[]};
 const rows=[...(paid?[row('paid',paid,kind==='wydatek'?'DBIT':'CRDT',{resolvedDate:'2027-05-20',excludedFromTotals:excluded})]:[]),...(refund?[row('refund',refund,kind==='wydatek'?'CRDT':'DBIT',{resolvedDate:'2027-05-21'})]:[])];
 const pins=rows.map(r=>pin(r.id,'item',null,kind));
 const view=itemView({planYear:2027,item},{today,rows,pins})!;
 return buildItemScreen({item,view,today,rows,pins,categories:new Map([['piece-category',{name:'Invented category',colorGroup:'dom'}]])});
}
it('AC36 completion at the exact grosz boundary survives a pinned refund',()=>{
 expect(screen({paid:10000}).chips.map(c=>c.text)).not.toContain('zrealizowana');
 for(const refund of [0,1,10001,20000]){const s=screen({paid:10001,refund});expect(s.chips.map(c=>c.text)).toContain('zrealizowana');expect(s.progress?.done).toBe(true);}
});
it.each(['wydatek','wplyw'] as const)('AC37 %s is overdue only before this month, not when complete',kind=>{
 expect(screen({kind,paid:1}).chips.map(c=>c.text)).toContain('zaległa');
 expect(screen({kind,paid:1,today:'2027-05-31'}).chips.map(c=>c.text)).not.toContain('zaległa');
 expect(screen({kind,paid:10001}).chips.map(c=>c.text)).not.toContain('zaległa');
});
it('AC38 refund overdue is independent of completion and respects year and exact boundaries',()=>{
 expect(screen({paid:10001,refund:3000}).chips.map(c=>c.text)).toEqual(['zrealizowana','zwrot zaległy']);
 expect(screen({paid:10001,refund:3001}).chips.map(c=>c.text)).toEqual(['zrealizowana']);
 expect(screen({today:'2027-05-31'}).chips.map(c=>c.text)).not.toContain('zwrot zaległy');
});
it('AC39 every pinned piece includes credits and excluded pieces, newest first; excluded is marked',()=>{
 const s=screen({paid:10001,refund:3001,excluded:true});expect(s.pieces.map(p=>p.transactionId)).toEqual(['refund','paid']);expect(s.pieces[1]!.meta).toContain('nie liczy się');expect(s.progress?.realised.replaceAll('\u00a0',' ')).toBe('0 zł');
});
it('B4c next-year refund shows its year and destination plan on B3',()=>{
 expect(screen().refunds[1]!.label).toBe('Styczeń 2028 · liczy się w planie 2028');
});

// Package 6 AC16 (/cto, light): every pinned piece carries its category with its colour group, not just a name.
it('AC16 a pinned piece carries its category name and colour group; the item carries its own group',()=>{
 const s=screen({paid:5000});
 expect(s.pieces.length).toBeGreaterThan(0);
 for(const p of s.pieces){expect(p.category).toEqual({name:'Invented category',colorGroup:'dom'});expect(p.meta).toBe(p.metaLead+p.category.name+p.metaTail);}
});

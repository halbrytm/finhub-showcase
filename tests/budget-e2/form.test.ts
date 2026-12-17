import { expect, it } from 'vitest';
import { formatAmountInput } from '@shared/cash/entry.ts';
const { evaluateItemForm, itemSavedProps } = await import(process.env.FINHUB_E2_FORM_COPY ?? '../../src/lib/budget/item-form.ts');
import type { ItemFormState } from '@/lib/budget/item-form';
export const state = (): ItemFormState => ({name:'Invented camp',kind:'wydatek',categoryId:'invented-category',payments:[{key:'p',month:11,yearOffset:0,text:'3200,01'}],refunds:[{key:'r',month:1,yearOffset:1,text:'1000,02'}]});
it('AC29 refuses zero payment rows with the exact member-facing message',()=>{
 const s=state();s.payments=[];const r=evaluateItemForm(s);expect(r.payload).toBeNull();expect(r.paymentsError).toBe('Dodaj co najmniej jedną płatność');
});
for(const list of ['payments','refunds'] as const)it.each(['0','0,00','-1','-0,01','','1,001','NaN','Infinity'])('AC30 refuses '+list+' amount %s',text=>{
 const s=state();s[list][0]!.text=text;const r=evaluateItemForm(s);expect(r.payload).toBeNull();expect(r.rowErrors[s[list][0]!.key]).toBeTruthy();
});
it('AC30c switching to income saves no refunds; switching back preserves the original typed values',()=>{
 const s=state();s.kind='wplyw';expect(evaluateItemForm(s).payload?.refunds).toEqual([]);s.kind='wydatek';expect(evaluateItemForm(s).payload?.refunds).toEqual([{month:1,yearOffset:1,amountMinor:100002}]);
});
// /cto round 2 (justified change): the largest case is the stored-row limit (15 digits), not MAX_SAFE_INTEGER.
it.each([1,99,100,101,320001,100002,99999999999999,999999999999999])('money unchanged edit round-trips exactly %s grosze',amount=>{
 const s=state();s.payments[0]!.text=formatAmountInput(amount);expect(evaluateItemForm(s).payload?.payments[0]?.amountMinor).toBe(amount);
});
it('Usage exact six properties, count buckets and next-year flag; income reports zero refunds',()=>{
 const p=evaluateItemForm(state()).payload!;
 expect(itemSavedProps(p,true,'pin_picker')).toEqual({kind:'wydatek',is_new:true,payments:'1',refunds:'1',from:'pin_picker',refund_next_year:true});
 expect(itemSavedProps({...p,kind:'wplyw'},false,'plan_grid')).toEqual({kind:'wplyw',is_new:false,payments:'1',refunds:'0',from:'plan_grid',refund_next_year:false});
});
it('money maximum persistable 15-digit row round-trips without losing a grosz',()=>{
 const s=state();s.payments[0]!.text=formatAmountInput(999999999999999);expect(evaluateItemForm(s).payload?.payments).toEqual([{month:11,amountMinor:999999999999999}]);
});

it.each([[2,'2-5'],[5,'2-5'],[6,'6-20'],[20,'6-20'],[21,'21+']] as const)('Usage never sends exact counts: %s becomes %s',(n,bucket)=>{
 const p=evaluateItemForm(state()).payload!;p.payments=Array.from({length:n},()=>({...p.payments[0]!}));p.refunds=Array.from({length:n},()=>({...p.refunds[0]!}));expect(itemSavedProps(p,false,'month')).toMatchObject({is_new:false,payments:bucket,refunds:bucket});
});
it('Usage saved event survives the actual catalogue sanitizer with exactly its six own fields',async()=>{
 const {sanitize}=await import('@shared/usage/sanitize.ts');const props=itemSavedProps(evaluateItemForm(state()).payload!,true,'pin_picker');expect(sanitize('budget_item_saved',props)).toEqual(props);
});

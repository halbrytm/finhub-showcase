/** Real local auth, RPCs and readers; only Next runtime adapters replaced. Every committed fixture restored. */
import {afterAll,beforeAll,beforeEach,expect,it,vi} from 'vitest';
import {anonClient,connect,dropUsers,realUser,snapshotPublic,type RealUser} from '../support/real-household.ts';
import {wipe,bank,tx,CUR} from '../budget-b4b1/support.ts';
import {fixture,itemInput,type Fixture} from '../budget-b4b2/support.ts';
import {formatAmountInput} from '@shared/cash/entry.ts';
import {evaluateItemForm} from '@/lib/budget/item-form';
const h=vi.hoisted(()=>({client:null as unknown}));
vi.mock('@/lib/supabase/server',()=>({createClient:async()=>h.client}));
vi.mock('next/cache',()=>({revalidatePath:vi.fn(),refresh:vi.fn()}));
vi.mock('next/navigation',()=>({redirect:(p:string)=>{throw Error(`redirect:${p}`);},notFound:()=>{throw Error('not-found');}}));
import {saveItem,deleteItem} from '@/app/(app)/budzet/actions';
const {saveItemAndPin}=await import(process.env.FINHUB_E2_ACTION_COPY??'../../src/app/(app)/budzet/item-actions.ts');
import {loadItemForEdit,loadItemScreen} from '@/lib/budget/item-data';
const sql=connect();let restore:()=>Promise<void>,member:RealUser,aal1:RealUser,outsider:RealUser,f:Fixture;
beforeAll(async()=>{restore=await snapshotPublic(sql);member=await realUser(sql,{member:true,totp:true});aal1=await realUser(sql,{member:true,totp:false});outsider=await realUser(sql,{member:false,totp:true});},120000);
beforeEach(async()=>{await wipe(sql);f=await fixture(sql);h.client=member.client;});
afterAll(async()=>{try{await restore?.();}finally{await dropUsers(sql,[member,aal1,outsider].filter(Boolean).map(u=>u.id));await sql.end();}},120000);
async function piece(){return tx(sql,await bank(sql),`${CUR}-05-15`,12345,f.c);}
async function rows(id:string){return {
 payments:await sql`select month,amount_minor::text from public.budget_item_payments where item_id=${id} order by month,amount_minor`,
 refunds:await sql`select month,year_offset,amount_minor::text from public.budget_item_refunds where item_id=${id} order by year_offset,month,amount_minor`,
};}
it('AC29 server exact refusal stores no item and creates no pin',async()=>{
 expect(await saveItemAndPin({item:{...itemInput(f),payments:[]},piece:{transactionId:await piece()}})).toEqual({ok:false,reason:'no-payment',message:'Dodaj co najmniej jedną płatność'});
 expect(await sql`select id from public.budget_items`).toHaveLength(0);expect(await sql`select id from public.budget_pins`).toHaveLength(0);
});
it.each([
 {payments:[{month:1,amountMinor:0}]},{payments:[{month:1,amountMinor:-1}]},{payments:[{month:0,amountMinor:1}]},{payments:[{month:13,amountMinor:1}]},
 {refunds:[{month:1,amountMinor:0}]},{refunds:[{month:1,amountMinor:-1}]},{refunds:[{month:0,amountMinor:1}]},{refunds:[{month:13,amountMinor:1}]},
 {refunds:[{month:1,amountMinor:1,yearOffset:-1}]},{refunds:[{month:1,amountMinor:1,yearOffset:2}]},
])('AC30 server rejects malformed schedule %j without a partial item',async change=>{
 expect(await saveItem({...itemInput(f),...change} as Parameters<typeof saveItem>[0])).toEqual({ok:false,reason:'invalid'});expect(await sql`select id from public.budget_items`).toHaveLength(0);
});
it('AC30c income with explicitly supplied refunds stores none in the database',async()=>{
 const saved=await saveItem({...itemInput(f),kind:'wplyw',refunds:[{month:1,amountMinor:123,yearOffset:1}]});expect(saved.ok).toBe(true);if(!saved.ok)return;
 expect((await rows(saved.itemId)).refunds).toEqual([]);expect((await sql`select kind from public.budget_items where id=${saved.itemId}`)[0]!.kind).toBe('wplyw');
});
it('money edit read -> formatted input -> save preserves every logical payment/refund row exactly',async()=>{
 const saved=await saveItem({...itemInput(f),payments:[{month:11,amountMinor:320001},{month:11,amountMinor:1}],refunds:[{month:1,amountMinor:100002,yearOffset:1}]});expect(saved.ok).toBe(true);if(!saved.ok)return;
 const before=await rows(saved.itemId),edit=(await loadItemForEdit(member.client,saved.itemId,new Date()))!.item!;
 const payload=evaluateItemForm({...edit,payments:edit.payments.map((p,i)=>({...p,key:`p${i}`,yearOffset:0,text:formatAmountInput(p.amountMinor)})),refunds:edit.refunds.map((r,i)=>({...r,key:`r${i}`,text:formatAmountInput(r.amountMinor)}))}).payload!;
 expect(await saveItem({id:saved.itemId,...payload})).toEqual({ok:true,itemId:saved.itemId});expect(await rows(saved.itemId)).toEqual(before);
 const s=await loadItemScreen(member.client,saved.itemId,new Date());expect(s!.screen.refunds[0]!.label).toContain(`Styczeń ${CUR+1} · liczy się w planie ${CUR+1}`);
});
it('B3 refuses a suggestion and a deleted item',async()=>{
 const saved=await saveItem(itemInput(f));expect(saved.ok).toBe(true);if(!saved.ok)return;
 await sql`update public.budget_items set suggestion=true where id=${saved.itemId}`;expect(await loadItemScreen(member.client,saved.itemId,new Date())).toBeNull();
 expect(await deleteItem({itemId:saved.itemId})).toEqual({ok:true});expect(await loadItemScreen(member.client,saved.itemId,new Date())).toBeNull();
});
it('E2-c save and pin persists exactly one item and the intended piece',async()=>{
 const transactionId=await piece();const result=await saveItemAndPin({item:itemInput(f),piece:{transactionId,part:null}});expect(result).toMatchObject({ok:true,pinError:null});if(!result.ok)return;
 expect(await sql`select item_id,transaction_id,part from public.budget_pins`).toEqual([{item_id:result.itemId,transaction_id:transactionId,part:null}]);
 expect(await sql`select id from public.budget_items`).toEqual([{id:result.itemId}]);
});
it('saveItemAndPin refuses existing id without editing it or pinning',async()=>{
 const saved=await saveItem(itemInput(f));expect(saved.ok).toBe(true);if(!saved.ok)return;
 expect(await saveItemAndPin({item:{...itemInput(f),id:saved.itemId,name:'Changed'},piece:{transactionId:await piece()}})).toEqual({ok:false,reason:'invalid'});
 expect((await sql`select name from public.budget_items where id=${saved.itemId}`)[0]!.name).toBe('Invented item');expect(await sql`select id from public.budget_pins`).toHaveLength(0);
});
it('refused pin returns a visible error string but keeps the one saved item',async()=>{
 const result=await saveItemAndPin({item:itemInput(f),piece:{transactionId:crypto.randomUUID()}});expect(result).toMatchObject({ok:true,pinError:expect.any(String)});expect(await sql`select id from public.budget_items`).toHaveLength(1);expect(await sql`select id from public.budget_pins`).toHaveLength(0);
});
for(const who of ['aal1','non-member','anonymous'] as const)it(`auth ${who} cannot call action or open any of the three item routes`,async()=>{
 h.client=who==='aal1'?aal1.client:who==='non-member'?outsider.client:anonClient();
 const expected=who==='aal1'?'redirect:/login/wlacz-kod':who==='non-member'?'redirect:/brak-dostepu/wyloguj':'redirect:/login';
 await expect(saveItemAndPin({item:itemInput(f),piece:{transactionId:crypto.randomUUID()}})).rejects.toThrow(expected);
 for(const Page of [(await import('../../src/app/(app)/miesiac/budzet/pozycja/nowa/page.tsx')).default,(await import('../../src/app/(app)/miesiac/budzet/pozycja/[id]/page.tsx')).default,(await import('../../src/app/(app)/miesiac/budzet/pozycja/[id]/edytuj/page.tsx')).default]){
 await expect(Page({params:Promise.resolve({id:crypto.randomUUID()}),searchParams:Promise.resolve({})})).rejects.toThrow(expected);
 }
 expect(await sql`select id from public.budget_items`).toHaveLength(0);
});
// /cto round 2 (justified change): the probe assumed MAX_SAFE_INTEGER was a storable row; the stored-row limit is
// 15 digits (999999999999999 grosze). Rewritten to that limit's intent: one grosz above it is refused and stores nothing.
it('money an amount above the stored-row limit is refused and stores no item',async()=>{
 const saved=await saveItem({...itemInput(f),payments:[{month:11,amountMinor:1000000000000000}]});expect(saved.ok).toBe(false);
 expect(await sql`select id from public.budget_items`).toHaveLength(0);
});
it('E2-c can pin an extra split piece, not the remainder or another part',async()=>{
 const transactionId=await piece();await sql`insert into public.transaction_split_parts(transaction_id,category_id,amount_minor) values (${transactionId},${f.other},678)`;
 const saved=await saveItemAndPin({item:{...itemInput(f),categoryId:f.other},piece:{transactionId,part:f.other}});expect(saved).toMatchObject({ok:true,pinError:null});if(!saved.ok)return;
 expect(await sql`select item_id,transaction_id,part from public.budget_pins`).toEqual([{item_id:saved.itemId,transaction_id:transactionId,part:f.other}]);
 const loaded=await loadItemScreen(member.client,saved.itemId,new Date());expect(loaded!.screen.pieces).toHaveLength(1);expect(loaded!.screen.pieces[0]!.meta).toContain('część podziału:');
});
it('money maximum persistable row saves, loads and saves unchanged at exact grosz precision',async()=>{
 const amount=999999999999999;const saved=await saveItem({...itemInput(f),payments:[{month:11,amountMinor:amount}]});expect(saved.ok).toBe(true);if(!saved.ok)return;
 const edit=(await loadItemForEdit(member.client,saved.itemId,new Date()))!.item!,before=await rows(saved.itemId);
 const payload=evaluateItemForm({...edit,payments:edit.payments.map((p,i)=>({...p,key:`p${i}`,yearOffset:0,text:formatAmountInput(p.amountMinor)})),refunds:edit.refunds.map((r,i)=>({...r,key:`r${i}`,text:formatAmountInput(r.amountMinor)}))}).payload;
 expect(payload?.payments).toEqual([{month:11,amountMinor:amount}]);expect(await saveItem({id:saved.itemId,...payload!})).toEqual({ok:true,itemId:saved.itemId});expect(await rows(saved.itemId)).toEqual(before);
});

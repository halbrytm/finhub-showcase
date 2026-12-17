/** Compose the actual editor payload with the verified RPC. Rolled back fixtures, no browser DB assertions. */
import { beforeAll, afterAll, expect, it } from 'vitest';
import type { Sql } from 'postgres';
import { connect } from '../rls/support.ts';
import { add, save, parts, whole } from '../part-comments-db/support.ts';
import { run, edit, settle, budget, pin, marks } from '../part-comments-save/support.ts';
import { buildCzesciSave, type EditorOrigin, type EditorState } from '../../supabase/functions/_shared/transactions/czesci-edit.ts';
let sql:Sql;beforeAll(async()=>{sql=await connect();});afterAll(async()=>{await sql.end({timeout:5});});
for(const changed of [false,true])it(`§8 removed / re-added same category, ${changed?'changed draft':'unchanged visible text'} must land on NEW part`,async()=>run(sql,async(tx,f)=>{
  await save(tx,f);const comment=await add(tx,f,f.part,'Stored invented text');
  const version=comment.updated_at.toISOString();
  const origin:EditorOrigin={amountMinor:100,remainderCategoryId:f.categoryId,parts:[{categoryId:f.part,amountMinor:40}],pieces:{[f.part]:{comment:{body:comment.body,updatedAt:version},place:'line',itemId:null}}};
  const state:EditorState={remainderCategoryId:f.categoryId,rows:[{key:'new',from:null,categoryId:f.part,text:'0,30'}],removed:[{part:f.part,comment:changed?'delete':'append',seenUpdatedAt:version}],appended:changed?[{part:f.part,body:'Changed visible text'}]:[]};
  const payload=buildCzesciSave(state,origin);expect(payload).not.toBeNull();await edit(tx,f,payload!);await settle(tx);
  // §8 accepted edge (/pm-cpo; /cto 2026-11-09): the appended text must not be lost — it may land on the new X part (as
  // §8 words it) or in the whole comment (what „Dopisz” means); both are accepted, never neither, never twice.
  { const text=changed?'Changed visible text':'Stored invented text'; const ps=(await parts(tx,f.transactionId)).map(p=>p.body); const w=(await whole(tx,f.transactionId))?.body??'';
    const onPart=ps.filter(b=>b===text).length; const inWhole=w.split(text).length-1; expect(onPart+inWhole).toBe(1); }
}));
it('AC23 swap two parts: comments AND pins follow row identity through composed payload',async()=>run(sql,async(tx,f)=>{
  const b=await budget(tx,f);await save(tx,f,[{categoryId:f.part,amountMinor:40},{categoryId:f.next,amountMinor:20}]);const a=await add(tx,f,f.part,'Comment A'),c=await add(tx,f,f.next,'Comment B');const [item2]=await tx`insert into public.budget_items(plan_id,name,kind,category_id) values(${b.plan},'Invented distinct second pin','wydatek',${f.next}) returning id`;await tx`insert into public.budget_item_payments(item_id,month,amount_minor) values(${item2!.id},2,100)`;await pin(tx,f,b.item,f.part);await pin(tx,f,item2!.id,f.next);
  const origin:EditorOrigin={amountMinor:100,remainderCategoryId:f.categoryId,parts:[{categoryId:f.part,amountMinor:40},{categoryId:f.next,amountMinor:20}],pieces:{[f.part]:{comment:{body:a.body,updatedAt:a.updated_at.toISOString()},place:'pin',itemId:b.item},[f.next]:{comment:{body:c.body,updatedAt:c.updated_at.toISOString()},place:'pin',itemId:item2!.id}}};
  const payload=buildCzesciSave({remainderCategoryId:f.categoryId,rows:[{key:'a',from:f.part,categoryId:f.next,text:'0,40'},{key:'b',from:f.next,categoryId:f.part,text:'0,20'}]},origin);await edit(tx,f,payload!);await settle(tx);
  expect((await parts(tx,f.transactionId)).map(p=>[p.part,p.body]).sort()).toEqual([[f.next,'Comment A'],[f.part,'Comment B']].sort());expect((await marks(tx,f)).pins.map(p=>[p.part,p.item_id]).sort()).toEqual([[f.next,b.item],[f.part,item2!.id]].sort());
}));
it('AC46 stale delete via built payload folds member B text rather than deleting it unseen',async()=>run(sql,async(tx,f)=>{
  await save(tx,f);const a=await add(tx,f,f.part,'Seen A',f.memberId,'2026-01-01T00:00:00Z');
  const o:EditorOrigin={amountMinor:100,remainderCategoryId:f.categoryId,parts:[{categoryId:f.part,amountMinor:40}],pieces:{[f.part]:{comment:{body:a.body,updatedAt:a.updated_at.toISOString()},place:'line',itemId:null}}};
  await tx`update public.transaction_part_comments set body='Unseen B',updated_by=${f.b},updated_at='2026-01-02T00:00:00Z' where id=${a.id}`;
  const p=buildCzesciSave({remainderCategoryId:f.categoryId,rows:[],removed:[{part:f.part,comment:'delete',seenUpdatedAt:a.updated_at.toISOString()}]},o);await edit(tx,f,p!);await settle(tx);expect((await whole(tx,f.transactionId))!.body).toBe(`${f.names.part}: Unseen B`);expect(await parts(tx,f.transactionId)).toEqual([]);
}));

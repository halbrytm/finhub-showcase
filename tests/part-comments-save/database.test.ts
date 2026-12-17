/** Acceptance-led tests for CZĘŚCI §6 steps 1–9 / §7, AC33/35/45/46/50/51/54/60–63/72. */
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Sql } from 'postgres';
import { attempt, become, becomeOwner, connect } from '../rls/support.ts';
import { add, parts, save, setWhole, whole } from '../part-comments-db/support.ts';
import { budget, edit, flag, marks, pin, run, settle, snapshot, storedParts, structure } from './support.ts';
let sql: Sql;
beforeAll(async () => { sql = await connect(); });
afterAll(async () => { if (sql) await sql.end({ timeout: 5 }); });

it('AC33 / steps 2–7: late BU019 rolls back structure, comments, removed, marks, stamp, cleared and logs', async () => run(sql, async (tx,f) => {
  const b = await budget(tx,f); await save(tx,f,[{categoryId:f.part,amountMinor:40},{categoryId:f.next,amountMinor:20}]);
  await add(tx,f,f.part,'Survivor'); await add(tx,f,f.next,'Delete me'); await setWhole(tx,f,'Existing'); await pin(tx,f,b.item);
  await tx`delete from public.transaction_cleared where transaction_id=${f.transactionId}`;
  const before = await snapshot(tx,f);
  await become(tx,'authenticated',f.memberId);
  const result = await attempt(tx, sp => sp`select public.save_czesci(${f.transactionId},${sp.json({
    structure:structure(f,[{categoryId:f.last,from:f.part,amountMinor:30}]),
    comments:[{part:f.last,body:'Replacement'}], removed:[{part:f.next,comment:'append'}],
    budget:[{part:f.last,place:'pin',itemId:crypto.randomUUID()}],
  })})`);
  expect(result.code).toBe('BU019'); await becomeOwner(tx); await settle(tx);
  expect(await snapshot(tx,f)).toEqual(before);
}));

it('AC33: successful save stores all four payload components together', async () => run(sql, async (tx,f) => {
  await budget(tx,f); await save(tx,f,[{categoryId:f.part,amountMinor:40},{categoryId:f.next,amountMinor:20}]);
  await add(tx,f,f.next,'Fold'); await add(tx,f,f.part,'Old');
  await edit(tx,f,{structure:structure(f,[{categoryId:f.last,from:f.part,amountMinor:35}]),comments:[{part:f.last,body:'New'}],budget:[{part:f.last,place:'one_off'}],removed:[{part:f.next,comment:'append'}]}); await settle(tx);
  expect((await storedParts(tx,f)).map(p => [p.category_id,Number(p.amount_minor)])).toEqual([[f.last,35]]);
  expect((await parts(tx,f.transactionId)).map(c => [c.part,c.body,c.updated_by])).toEqual([[f.last,'New',f.memberId]]);
  expect((await marks(tx,f)).flags).toMatchObject([{part:f.last,flagged_by:f.memberId}]);
  expect((await whole(tx,f.transactionId))!.body).toBe(`${f.names.next}: Fold`);
}));

it('AC35 / step 1: changed expected amount raises SP008 with no writes', async () => run(sql, async (tx,f) => {
  await save(tx,f); const before=await snapshot(tx,f);
  await become(tx,'authenticated',f.memberId);
  expect((await attempt(tx,sp => sp`select public.save_czesci(${f.transactionId},${sp.json({structure:{...structure(f),expectedAmountMinor:99},comments:[{part:f.part,body:'No'}]})})`)).code).toBe('SP008');
  await becomeOwner(tx); expect(await snapshot(tx,f)).toEqual(before);
}));

for (const state of ['paired','expired'] as const) it(`step 1: ${state} HOLD refuses SP002 even without structure`, async () => run(sql, async (tx,f) => {
  await tx`update public.transactions set status='HOLD',hold_state=${state},paired_with=${state==='paired'?f.booked:null} where id=${f.transactionId}`;
  await become(tx,'authenticated',f.memberId);
  expect((await attempt(tx,sp => sp`select public.save_czesci(${f.transactionId},'{"comments":[{"part":null,"body":"No"}]}'::jsonb)`)).code).toBe('SP002');
}));
it('step 1: unknown transaction raises SP001, including an empty payload', async () => run(sql, async (tx,f) => {
  await become(tx,'authenticated',f.memberId);
  expect((await attempt(tx,sp => sp`select public.save_czesci(${crypto.randomUUID()},'{}'::jsonb)`)).code).toBe('SP001');
}));
it('step 1: a pending hold remains editable', async () => run(sql, async (tx,f) => {
  await tx`update public.transactions set status='HOLD',hold_state='pending' where id=${f.transactionId}`;
  await edit(tx,f,{structure:structure(f,[{categoryId:f.part,from:null,amountMinor:40}]),comments:[{part:f.part,body:'Hold note'}]});
  expect((await parts(tx,f.transactionId))[0]!.body).toBe('Hold note');
}));

for (const [choice,seen,fold] of [
  ['append','2026-01-02T00:00:00Z',true], ['delete','2026-01-02T00:00:00Z',false],
  ['delete','2026-01-01T00:00:00Z',true], ['delete','2026-01-02T00:00:00.000001Z',true],
  ['delete','2026-01-02T01:00:00+01:00',false],
] as const) it(`AC45/46 / step 2: ${choice}, seen ${seen}, fold=${fold} (exact instant comparison)`, async () => run(sql, async (tx,f) => {
  await save(tx,f); await add(tx,f,f.part,'Removed text',f.b);
  await edit(tx,f,{structure:structure(f,[]),removed:[{part:f.part,comment:choice,seenUpdatedAt:seen}]});
  expect(await parts(tx,f.transactionId)).toEqual([]);
  expect((await whole(tx,f.transactionId))?.body).toBe(fold ? `${f.names.part}: Removed text` : undefined);
}));

it('steps 2/4: moving into the removed category keeps the moved comment, folding only the removed one', async () => run(sql, async (tx,f) => {
  await save(tx,f,[{categoryId:f.part,amountMinor:40},{categoryId:f.next,amountMinor:20}]);
  const keep=await add(tx,f,f.part,'Moved',f.b); await add(tx,f,f.next,'Removed');
  await edit(tx,f,{structure:structure(f,[{categoryId:f.next,from:f.part,amountMinor:40}]),removed:[{part:f.next,comment:'append'}]}); await settle(tx);
  expect(await parts(tx,f.transactionId)).toEqual([{...keep,part:f.next}]);
  expect((await whole(tx,f.transactionId))!.body).toBe(`${f.names.next}: Removed`);
}));

it('steps 3/4/7: category swap carries comments and both mark kinds with their original author/time', async () => run(sql, async (tx,f) => {
  const b=await budget(tx,f); await save(tx,f,[{categoryId:f.part,amountMinor:40},{categoryId:f.next,amountMinor:20}]);
  const a=await add(tx,f,f.part,'First',f.b), c=await add(tx,f,f.next,'Second'); await pin(tx,f,b.item); await flag(tx,f,f.next);
  const old=await marks(tx,f);
  await edit(tx,f,{structure:structure(f,[{categoryId:f.next,from:f.part,amountMinor:40},{categoryId:f.part,from:f.next,amountMinor:20}])}); await settle(tx);
  expect(await parts(tx,f.transactionId)).toEqual([{...a,part:f.next},{...c,part:f.part}].sort((x,y)=>x.id.localeCompare(y.id)));
  const m=await marks(tx,f);
  expect(m.pins).toMatchObject([{part:f.next,item_id:b.item,pinned_by:f.b,pinned_at:old.pins[0]!.pinned_at}]);
  expect(m.flags).toMatchObject([{part:f.part,flagged_by:f.b,flagged_at:old.flags[0]!.flagged_at}]);
}));

it('AC60 / step 5: amount-only edits preserve exact comments and unchanged marks; only own entry replaces B text', async () => run(sql, async (tx,f) => {
  await budget(tx,f); await save(tx,f,[{categoryId:f.part,amountMinor:40},{categoryId:f.next,amountMinor:20}]);
  const a=await add(tx,f,f.part,'B wrote this',f.b), r=await add(tx,f,null,'B remainder',f.b); await add(tx,f,f.next,'B next',f.b); await flag(tx,f);
  const old=await marks(tx,f);
  await edit(tx,f,{structure:structure(f,[{categoryId:f.part,from:f.part,amountMinor:30},{categoryId:f.next,from:f.next,amountMinor:20}]),comments:[{part:f.next,body:' \tA replacement\r\n '}]});
  const cs=await parts(tx,f.transactionId);
  expect(cs.find(c=>c.part===f.part)).toEqual(a); expect(cs.find(c=>c.part===null)).toEqual(r);
  expect(cs.find(c=>c.part===f.next)).toMatchObject({body:'A replacement',updated_by:f.memberId,updated_at:(await tx`select now() at`)[0]!.at});
  expect(await marks(tx,f)).toEqual(old);
}));

it('AC61 / step 5: trimmed empty entry deletes only its own key', async () => run(sql, async (tx,f) => {
  await save(tx,f); await add(tx,f,f.part,'Delete'); const r=await add(tx,f,null,'Keep',f.b);
  const before=await storedParts(tx,f);
  await edit(tx,f,{comments:[{part:f.part,body:' \t\r\n '}]});
  expect(await parts(tx,f.transactionId)).toEqual([r]); expect(await storedParts(tx,f)).toEqual(before);
}));

it('AC62 / step 6: missing-key text folds under its own category, not the remainder; missing budget entries drop', async () => run(sql, async (tx,f) => {
  await save(tx,f); const a=await add(tx,f,f.part,'Unchanged'); const before=await storedParts(tx,f);
  await edit(tx,f,{comments:[{part:f.next,body:' \tVanished\nmultiline\r\n '}],budget:[{part:f.next,place:'pin',itemId:crypto.randomUUID()}]});
  expect((await whole(tx,f.transactionId))!.body).toBe(`${f.names.next}: Vanished\nmultiline`);
  expect(await parts(tx,f.transactionId)).toEqual([a]); expect(await marks(tx,f)).toEqual({pins:[],flags:[]}); expect(await storedParts(tx,f)).toEqual(before);
}));

for (const body of [undefined,'Replacement',' \t\r\n ']) it(`AC51/61 / steps 6/8: un-split remainder entry ${JSON.stringify(body)} replaces or folds stored text; NULL budget drops`, async () => run(sql, async (tx,f) => {
  await budget(tx,f); await save(tx,f); await add(tx,f,null,'Stored remainder',f.b);
  await edit(tx,f,{structure:structure(f,[]),comments:body===undefined?[]:[{part:null,body}],budget:[{part:null,place:'one_off'}],removed:[]});
  expect(await storedParts(tx,f)).toEqual([]); expect(await parts(tx,f.transactionId)).toEqual([]);
  expect((await whole(tx,f.transactionId))?.body).toBe(body===undefined?`${f.names.remainder}: Stored remainder`:body==='Replacement'?`${f.names.remainder}: Replacement`:undefined);
  expect(await marks(tx,f)).toEqual({pins:[],flags:[]});
}));

it('AC62 / stale unsplit editor: NULL and vanished comment fold; all budget entries drop, preexisting whole mark stays', async () => run(sql, async (tx,f) => {
  await budget(tx,f); await flag(tx,f,null); const old=await marks(tx,f);
  await edit(tx,f,{comments:[{part:null,body:'Rest draft'},{part:f.part,body:'Part draft'}],budget:[{part:null,place:'line'},{part:f.part,place:'one_off'}]});
  expect((await whole(tx,f.transactionId))!.body).toBe(`${f.names.remainder}: Rest draft\n${f.names.part}: Part draft`);
  expect(await marks(tx,f)).toEqual(old);
}));

it('AC63 / step 2: unseen part folds but seen survivor and remainder stay exact; unseen marks go', async () => run(sql, async (tx,f) => {
  await budget(tx,f); await save(tx,f,[{categoryId:f.part,amountMinor:20},{categoryId:f.next,amountMinor:40}]);
  const a=await add(tx,f,f.part,'Keep',f.b), r=await add(tx,f,null,'Rest',f.b); await add(tx,f,f.next,'Unseen',f.b); await flag(tx,f,f.next);
  await edit(tx,f,{structure:structure(f,[{categoryId:f.part,from:f.part,amountMinor:25}])});
  expect(await parts(tx,f.transactionId)).toEqual([a,r].sort((x,y)=>x.id.localeCompare(y.id)));
  expect(await whole(tx,f.transactionId)).toMatchObject({body:`${f.names.next}: Unseen`}); expect((await marks(tx,f)).flags).toEqual([]);
}));

it('step 4: a from that vanished is new and inherits no unrelated comment or mark', async () => run(sql, async (tx,f) => {
  await save(tx,f); const a=await add(tx,f,f.part,'Keep');
  await edit(tx,f,{structure:structure(f,[{categoryId:f.part,from:f.part,amountMinor:40},{categoryId:f.last,from:f.next,amountMinor:10}])});
  expect(await parts(tx,f.transactionId)).toEqual([a]); expect(await whole(tx,f.transactionId)).toBeUndefined();
}));

for (const place of ['line','pin','one_off'] as const) it(`step 7 M2/M3: explicit ${place} overrides a moved mark with member attribution`, async () => run(sql, async (tx,f) => {
  const b=await budget(tx,f); await save(tx,f); await pin(tx,f,b.item);
  await edit(tx,f,{structure:structure(f,[{categoryId:f.next,from:f.part,amountMinor:40}]),budget:[{part:f.next,place,itemId:place==='pin'?b.item:null}]});
  const m=await marks(tx,f), now=(await tx`select now() at`)[0]!.at;
  expect(m.pins).toHaveLength(place==='pin'?1:0); expect(m.flags).toHaveLength(place==='one_off'?1:0);
  if(place==='pin') expect(m.pins[0]).toMatchObject({part:f.next,pinned_by:f.memberId,pinned_at:now});
  if(place==='one_off') expect(m.flags[0]).toMatchObject({part:f.next,flagged_by:f.memberId,flagged_at:now});
}));

it('step 7 M3: ineligible moved mark drops, does not refuse structure or lose comment', async () => run(sql, async (tx,f) => {
  const b=await budget(tx,f); await save(tx,f); await pin(tx,f,b.item); const a=await add(tx,f,f.part,'Moved');
  await tx`update public.categories set counts_in_totals=false where id=${f.next}`;
  await edit(tx,f,{structure:structure(f,[{categoryId:f.next,from:f.part,amountMinor:40}])});
  expect(await marks(tx,f)).toEqual({pins:[],flags:[]}); expect(await parts(tx,f.transactionId)).toEqual([{...a,part:f.next}]);
}));

it('AC54 / step 9: one ordered fold uses PRE-save amounts, member author/time and preserves multiline', async () => run(sql, async (tx,f) => {
  await save(tx,f,[{categoryId:f.part,amountMinor:20},{categoryId:f.next,amountMinor:30}]);
  await setWhole(tx,f,'Existing'); await add(tx,f,f.part,'Removed\nline',f.b); await add(tx,f,f.next,'Unseen',f.b); await add(tx,f,null,'Remainder',f.b);
  await edit(tx,f,{structure:structure(f,[]),removed:[{part:f.part,comment:'append'}]});
  expect(await whole(tx,f.transactionId)).toMatchObject({body:`Existing\n${f.names.remainder}: Remainder\n${f.names.next}: Unseen\n${f.names.part}: Removed\nline`,updated_by:f.memberId,updated_at:(await tx`select now() at`)[0]!.at});
}));
for (const n of [1996,1998,1999,2000]) it(`step 9: whole ${n} characters respects helper cap / no-room rule`, async () => run(sql, async (tx,f) => {
  await save(tx,f); await setWhole(tx,f,'X'.repeat(n)); await add(tx,f,f.part,'A'.repeat(500),f.b);
  const before=await whole(tx,f.transactionId); await edit(tx,f,{structure:structure(f,[])});
  expect((await whole(tx,f.transactionId))!.body).toBe(n===1996?'X'.repeat(n)+'\nŁą…':before!.body);
  if(n>=1998) expect(await whole(tx,f.transactionId)).toEqual(before);
  expect(await parts(tx,f.transactionId)).toEqual([]);
}));

for (const kind of ['comments','budget','removed','structure','empty'] as const) it(`§6 cleared ruling: ${kind} payload clears only when structure/comments/removed nonempty`, async () => run(sql, async (tx,f) => {
  await budget(tx,f); await save(tx,f); await tx`delete from public.transaction_cleared where transaction_id=${f.transactionId}`;
  const payload=kind==='comments'?{comments:[{part:f.part,body:'Note'}]}:kind==='budget'?{budget:[{part:f.part,place:'one_off'}]}:kind==='structure'?{structure:structure(f)}:kind==='removed'?{removed:[{part:f.next,comment:'append'}]}:{};
  await edit(tx,f,payload);
  expect(await tx`select user_id from public.transaction_cleared where transaction_id=${f.transactionId}`).toEqual(['budget','empty'].includes(kind)?[]:[{user_id:f.memberId}]);
}));

for (const [role,identity,aal] of [ ['authenticated','outsiderId','aal2'],['authenticated','memberId','aal1'],['anon',null,'aal2'],['service_role',null,'aal2'] ] as const) it(`AC72: ${role} ${identity} ${aal} cannot execute save`, async () => run(sql, async (tx,f) => {
  await save(tx,f); await add(tx,f,f.part,'Secret invented'); const before=await snapshot(tx,f);
  await become(tx,role,identity?f[identity]:null,aal);
  expect((await attempt(tx,sp=>sp`select public.save_czesci(${f.transactionId},'{"comments":[{"part":null,"body":"No"}]}'::jsonb)`)).code).toBe('42501');
  await becomeOwner(tx); expect(await snapshot(tx,f)).toEqual(before);
}));

it('§7: RPC is void, definer with empty search_path; application roles cannot call private validators', async () => run(sql, async (tx) => {
  const [fn]=await tx`select prosecdef,proconfig,prorettype::regtype::text as returns from pg_proc where oid='public.save_czesci(uuid,jsonb)'::regprocedure`;
  expect(fn).toEqual({prosecdef:true,proconfig:['search_path=""'],returns:'void'});
  const [acl]=await tx`select has_function_privilege('authenticated','public.save_czesci(uuid,jsonb)','EXECUTE') member, has_function_privilege('anon','public.save_czesci(uuid,jsonb)','EXECUTE') anon, has_function_privilege('service_role','public.save_czesci(uuid,jsonb)','EXECUTE') service`;
  expect(acl).toEqual({member:true,anon:false,service:false});
  for(const role of ['anon','authenticated','service_role'] as const) {
    const funcs=await tx`select p.oid::regprocedure::text as name from pg_proc p where p.pronamespace='private'::regnamespace and (p.proname like 'czesci_%' or p.proname like 'split_%') and has_function_privilege(${role},p.oid,'EXECUTE')`;
    expect(funcs).toEqual([]);
  }
}));

for (const key of ['existing','vanished'] as const) it(`§8: over-500 ${key} comment refuses 23514 atomically`, async () => run(sql,async(tx,f)=>{
  await save(tx,f);const before=await snapshot(tx,f);await become(tx,'authenticated',f.memberId);
  expect((await attempt(tx,sp=>sp`select public.save_czesci(${f.transactionId},${sp.json({comments:[{part:key==='existing'?f.part:f.next,body:'X'.repeat(501)}]})})`)).code).toBe('23514');
  await becomeOwner(tx);expect(await snapshot(tx,f)).toEqual(before);
}));

for (const kind of ['pin','one_off'] as const) it(`§6 M2: explicit ${kind} entry stamps the saving member even if B set the same place meanwhile`,async()=>run(sql,async(tx,f)=>{
  const b=await budget(tx,f);await save(tx,f);if(kind==='pin')await pin(tx,f,b.item);else await flag(tx,f);
  await edit(tx,f,{budget:[{part:f.part,place:kind,itemId:kind==='pin'?b.item:null}]});
  const m=await marks(tx,f),now=(await tx`select now() at`)[0]!.at;
  if(kind==='pin')expect(m.pins[0]).toMatchObject({pinned_by:f.memberId,pinned_at:now});
  else expect(m.flags[0]).toMatchObject({flagged_by:f.memberId,flagged_at:now});
}));

it('§7/§8: 500 Unicode characters after trimming are accepted without counting UTF-16 units',async()=>run(sql,async(tx,f)=>{
  await save(tx,f);await edit(tx,f,{comments:[{part:f.part,body:' \t'+ '😀'.repeat(500)+'\r\n '}]});
  expect((await parts(tx,f.transactionId))[0]!.body).toBe('😀'.repeat(500));
}));
it('AC50 equal structure: old stamp and no activity entries even within a transaction',async()=>run(sql,async(tx,f)=>{
  await save(tx,f);await tx`update public.transaction_split_parts set updated_at='2026-01-01T00:00:00Z',updated_by=${f.b} where transaction_id=${f.transactionId}`;
  const before=await snapshot(tx,f);await edit(tx,f,{structure:structure(f)});
  expect(await snapshot(tx,f)).toEqual(before);
}));
it('M3 catches only BU010–BU017: a moved pin now targeting a suggestion refuses BU018 and rolls back',async()=>run(sql,async(tx,f)=>{
  const b=await budget(tx,f);await save(tx,f);await pin(tx,f,b.item);await add(tx,f,f.part,'Keep');
  await tx`update public.budget_items set suggestion=true where id=${b.item}`;const before=await snapshot(tx,f);
  await become(tx,'authenticated',f.memberId);
  expect((await attempt(tx,sp=>sp`select public.save_czesci(${f.transactionId},${sp.json({structure:structure(f,[{categoryId:f.next,from:f.part,amountMinor:40}])})})`)).code).toBe('BU018');
  await becomeOwner(tx);expect(await snapshot(tx,f)).toEqual(before);
}));

for(const kind of ['pin','one_off'] as const)it(`§7 budget guard: explicit existing ${kind} must revalidate BU014 after eligibility changes`,async()=>run(sql,async(tx,f)=>{
  const b=await budget(tx,f);await save(tx,f);if(kind==='pin')await pin(tx,f,b.item);else await flag(tx,f);
  await tx`update public.categories set counts_in_totals=false where id=${f.part}`;const before=await snapshot(tx,f);
  await become(tx,'authenticated',f.memberId);
  expect((await attempt(tx,sp=>sp`select public.save_czesci(${f.transactionId},${sp.json({comments:[{part:f.part,body:'Must not save'}],budget:[{part:f.part,place:kind,itemId:kind==='pin'?b.item:null}]})})`)).code).toBe('BU014');
  await becomeOwner(tx);expect(await snapshot(tx,f)).toEqual(before);
}));
it('§7 structure write restores the guarded marker; direct part insert and category update remain refused',async()=>run(sql,async(tx,f)=>{
  await save(tx,f);await edit(tx,f,{structure:structure(f,[{categoryId:f.part,from:f.part,amountMinor:30}])});
  await become(tx,'authenticated',f.memberId);
  expect((await tx`select coalesce(current_setting('finhub.split_save',true),'') marker`)[0]!.marker).toBe('');
  expect((await attempt(tx,sp=>sp`insert into public.transaction_split_parts(transaction_id,category_id,amount_minor,currency) values (${f.transactionId},${f.next},1,'PLN')`)).code).toBe('SP015');
  expect((await attempt(tx,sp=>sp`update public.transactions set category_id=${f.next} where id=${f.transactionId}`)).code).toBe('SP013');
}));

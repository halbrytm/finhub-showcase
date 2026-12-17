/** §7 malformed shapes must fail SP006; shared SP001–SP012 semantics must survive extraction. */
import { afterAll,beforeAll,expect,it } from 'vitest';
import type { Sql } from 'postgres';
import { attempt,become,becomeOwner,connect } from '../rls/support.ts';
import { save } from '../part-comments-db/support.ts';
import { run,snapshot,structure } from './support.ts';
let sql:Sql;
beforeAll(async()=>{sql=await connect();}); afterAll(async()=>{if(sql)await sql.end({timeout:5});});
const bad: [string,(f:Parameters<typeof structure>[0])=>unknown][] = [
  ['array root',()=>[]],['unknown root',()=>({other:1})],['comments not array',()=>({comments:{}})],
  ['comment unknown key',f=>({comments:[{part:f.part,body:'Text',extra:true}]})],
  ['comment body missing',f=>({comments:[{part:f.part}]})],['comment body number',f=>({comments:[{part:f.part,body:123}]})],
  ['invalid comment key',()=>({comments:[{part:'bad-uuid',body:'Text'}]})],
  ['budget unknown place',f=>({budget:[{part:f.part,place:'unknown'}]})],['pin without item',f=>({budget:[{part:f.part,place:'pin'}]})],
  ['removed null key',()=>({removed:[{part:null,comment:'append'}]})],['removed invalid time',f=>({removed:[{part:f.part,comment:'delete',seenUpdatedAt:'bad'}]})],
  ['unknown structure key',f=>({structure:{...structure(f),unexpected:1}})],
  ['noninteger expected',f=>({structure:{...structure(f),expectedAmountMinor:0.5}})],
  ['part unknown key',f=>({structure:structure(f,[{categoryId:f.part,from:f.part,amountMinor:30,unexpected:1} as never])})],
  ['part fractional amount',f=>({structure:structure(f,[{categoryId:f.part,from:f.part,amountMinor:0.5}])})],
  ['repeated from',f=>({structure:structure(f,[{categoryId:f.part,from:f.part,amountMinor:30},{categoryId:f.next,from:f.part,amountMinor:20}])})],
  ['from also removed',f=>({structure:structure(f),removed:[{part:f.part,comment:'append'}]})],
];
for(const [name,build] of bad) it(`§7 malformed payload: ${name} -> SP006, unchanged state`,async()=>run(sql,async(tx,f)=>{
  await save(tx,f);const before=await snapshot(tx,f);await become(tx,'authenticated',f.memberId);
  expect((await attempt(tx,sp=>sp`select public.save_czesci(${f.transactionId},${sp.json(JSON.parse(JSON.stringify(build(f))))})`)).code).toBe('SP006');
  await becomeOwner(tx);expect(await snapshot(tx,f)).toEqual(before);
}));
for(const [name,build,code] of [
  ['zero amount',f=>({structure:structure(f,[{categoryId:f.part,from:f.part,amountMinor:0}])}),'SP007'],
  ['zero remainder',f=>({structure:structure(f,[{categoryId:f.part,from:f.part,amountMinor:100}])}),'SP008'],
  ['duplicate category',f=>({structure:structure(f,[{categoryId:f.part,from:null,amountMinor:20},{categoryId:f.part,from:f.part,amountMinor:30}])}),'SP010'],
  ['unknown category',f=>({structure:structure(f,[{categoryId:crypto.randomUUID(),from:null,amountMinor:20}])}),'SP012'],
] as [string,(f:Parameters<typeof structure>[0])=>object,string][]) it(`shared validator: ${name} -> ${code}`,async()=>run(sql,async(tx,f)=>{
  await save(tx,f);await become(tx,'authenticated',f.memberId);
  expect((await attempt(tx,sp=>sp`select public.save_czesci(${f.transactionId},${sp.json(JSON.parse(JSON.stringify(build(f))))})`)).code).toBe(code);
}));

/** AC50 across transactions and §6 two concurrent saves. Invented fixtures committed for visibility;
 * finally restores the exact public snapshot and removes all three invented auth/membership rows. */
import { afterAll,beforeAll,expect,it } from 'vitest';
import type { Sql } from 'postgres';
import { connect } from '../rls/support.ts';
import { snapshotPublic } from '../support/real-household.ts';
import { add,parts,save,whole } from '../part-comments-db/support.ts';
import { budget,edit,fixture,settle,snapshot,storedParts,structure,type Fixture } from './support.ts';
let sql:Sql;
beforeAll(async()=>{sql=await connect();});afterAll(async()=>{if(sql)await sql.end({timeout:5});});
async function committed(body:(f:Fixture)=>Promise<void>){
  const restore=await snapshotPublic(sql);let f:Fixture|undefined;
  try{f=await sql.begin(async tx=>{const row=await fixture(tx);await budget(tx,row);await save(tx,row);return row;});await body(f);}
  finally{
    await restore();if(f)await sql.begin(async tx=>{
      await tx`delete from public.household_members where user_id in (${f!.memberId},${f!.b})`;
      await tx`delete from auth.users where id in (${f!.memberId},${f!.b},${f!.outsiderId})`;
    });
  }
}
it('AC50: equal structure across transactions writes NO parts, stamp, transaction or activity log',async()=>committed(async f=>{
  const before=await sql.begin(tx=>snapshot(tx,f));
  await sql.begin(tx=>edit(tx,f,{structure:structure(f)},f.b));
  const after=await sql.begin(tx=>snapshot(tx,f));
  // Cleared is per-member bookkeeping, not the split. All persisted financial/comment/log rows must be byte equal.
  expect({...after,cleared:before.cleared}).toEqual(before);
}));
for(const kind of ['comment','budget'] as const)it(`AC50: ${kind}-only save in a later transaction never touches parts or stamp`,async()=>committed(async f=>{
  const before=await sql.begin(tx=>storedParts(tx,f));
  const logs=await sql`select * from public.activity_log where entity_id=${f.transactionId} order by id`;
  await sql.begin(tx=>edit(tx,f,kind==='comment'?{comments:[{part:f.part,body:'New'}]}:{budget:[{part:f.part,place:'one_off'}]},f.b));
  expect(await sql.begin(tx=>storedParts(tx,f))).toEqual(before);
  expect(await sql`select * from public.activity_log where entity_id=${f.transactionId} order by id`).toEqual(logs);
}));

it('§6 locks: two save_czesci calls serialize and commit with no orphan; second sees the first save’s state',async()=>committed(async f=>{
  await sql.begin(async tx=>{await add(tx,f,f.part,'Original');});
  let second:Promise<unknown>|undefined;let secondPid=0;
  try{
    await sql.begin(async first=>{
      await edit(first,f,{structure:structure(f,[{categoryId:f.next,from:f.part,amountMinor:30}]),comments:[{part:f.next,body:'First member'}]});
      // First RPC returned but its transaction keeps both locks. Start the second RPC now.
      second=sql.begin(async tx=>{
        await tx`set local statement_timeout='4s'`;
        secondPid=(await tx`select pg_backend_pid() pid`)[0]!.pid;
        await edit(tx,f,{structure:structure(f,[{categoryId:f.last,from:f.part,amountMinor:20}]),comments:[{part:f.last,body:'Second member'}]},f.b);
      });
      // Positive barrier: observe the second session waiting on the *pairing advisory lock*, not a sleep guess.
      const deadline=Date.now()+2500;
      while(!(await first`select exists(select 1 from pg_locks where locktype='advisory'
        and not granted and pid=${secondPid}
        and classid::bigint=((hashtextextended('apply_own_transfer_pairs',0)>>32)&4294967295)
        and objid::bigint=(hashtextextended('apply_own_transfer_pairs',0)&4294967295)) as waiting`)[0]!.waiting){
        if(Date.now()>deadline)throw Error('Second editor did not block on the pairing lock');
        await new Promise(resolve=>setTimeout(resolve,10));
      }
    });
  }finally{if(second)await second;}
  await sql.begin(async tx=>{
    await settle(tx);
    expect((await storedParts(tx,f)).map(p=>p.category_id)).toEqual([f.last]);
    expect((await parts(tx,f.transactionId)).map(c=>[c.part,c.body])).toEqual([[f.last,'Second member']]);
    expect((await whole(tx,f.transactionId))!.body).toBe(`${f.names.next}: First member`);
    expect(await tx`select c.id from public.transaction_part_comments c where c.transaction_id=${f.transactionId}
      and not exists(select 1 from public.transaction_split_parts p where p.transaction_id=c.transaction_id and (c.part is null or p.category_id=c.part))`).toEqual([]);
  });
}));

it('§6 step 1: even an empty save holds the transaction row against direct writers until commit',async()=>committed(async f=>{
  await sql.begin(async first=>{
    await edit(first,f,{});
    let code:string|undefined;
    try{await sql.begin(async other=>{await other`select id from public.transactions where id=${f.transactionId} for no key update nowait`;});}
    catch(error){code=(error as {code?:string}).code;}
    expect(code).toBe('55P03');
  });
}));

/** Real two-session waits, no timing-only claim; explicit snapshot cleanup for committed fixtures. */
import {afterAll,afterEach,beforeAll,beforeEach,expect,it} from 'vitest';
import type {Sql,TransactionSql} from 'postgres';
import {snapshotPublic,dropUsers} from '../support/real-household.ts';
import {connection,fixture,row,linked,become,type Fixture} from './support.ts';
let sql:Sql,f:Fixture,restore:()=>Promise<void>;
beforeAll(()=>{sql=connection();});
beforeEach(async()=>{restore=await snapshotPublic(sql);f=await sql.begin(tx=>fixture(tx));});
afterEach(async()=>{await restore();await dropUsers(sql,[f.memberId,f.outsiderId,f.second]);});
afterAll(async()=>{await sql.end({timeout:5});});
function gate(){let resolve!:()=>void;const promise=new Promise<void>(r=>{resolve=r;});return {promise,resolve};}
async function blocked(pid:number) {
  for(let n=0;n<160;n++) {
    const [r]=await sql`select cardinality(pg_blocking_pids(${pid}))>0 as waiting`;
    if(r!.waiting)return;
    await new Promise(r=>setTimeout(r,10));
  }
  throw Error('Expected actual PostgreSQL blocking wait');
}
for(const first of ['run','carry'] as const) {
  it(`AC41/45 race: ${first} first, stale pairing plan vs pair_hold leaves one complete pair`,async()=>{
    const {h,r,b}=await sql.begin(async tx=>({h:await row(tx,f,{status:'HOLD'}),r:await row(tx,f,{account:f.b,direction:'CRDT'}),b:await row(tx,f)}));
    const ready=gate(),release=gate(),secondStarted=gate();let pid=0;
    const run=(tx: TransactionSql)=>tx`select public.apply_own_transfer_pairs(${tx.json([{debitId:h,creditId:r,evidence:'number'}])}) as n`;
    const a=sql.begin(async tx=>{
      await become(tx,'service_role',null);
      await tx`select pg_advisory_xact_lock(hashtextextended('apply_own_transfer_pairs',0))`;
      if(first==='run')await run(tx);else await tx`select public.pair_hold(${h},${b})`;
      ready.resolve();await release.promise;
    });
    await ready.promise;
    const btask=sql.begin(async tx=>{
      await become(tx,'service_role',null);pid=Number((await tx`select pg_backend_pid() as pid`)[0]!.pid);secondStarted.resolve();
      if(first==='run')await tx`select public.pair_hold(${h},${b})`;else expect((await run(tx))[0]!.n).toBe(0);
    });
    try{await secondStarted.promise;await blocked(pid);}finally{release.resolve();}
    await Promise.all([a,btask]);
    if(first==='carry')await sql.begin(async tx=>{await become(tx,'service_role',null);expect((await tx`select public.apply_own_transfer_pairs(${tx.json([{debitId:b,creditId:r,evidence:'number'}])}) as n`)[0]!.n).toBe(1);});
    const pairs=await sql`select id,debit_id,credit_id from transaction_pairs where debit_id in (${h},${b})`;
    expect(pairs).toMatchObject([{debit_id:b,credit_id:r}]);
    expect(await sql`select transaction_id from transaction_pair_members where pair_id=${pairs[0]!.id}`).toHaveLength(2);
    expect(await sql`select transaction_id from transaction_pair_breaks where transaction_id in (${h},${b},${r})`).toEqual([]);
  });
}
it('AC44 race: member Połącz waits for pairing lock, expiry commits, re-read rejects PR007',async()=>{
  const {h,r}=await sql.begin(async tx=>({h:await row(tx,f,{status:'HOLD'}),r:await row(tx,f,{account:f.b,direction:'CRDT'})}));
  const ready=gate(),release=gate(),started=gate();let pid=0;
  const blocker=sql.begin(async tx=>{await tx`select pg_advisory_xact_lock(hashtextextended('apply_own_transfer_pairs',0))`;ready.resolve();await release.promise;});
  await ready.promise;
  const member=sql.begin(async tx=>{await become(tx,'authenticated',f.memberId);pid=Number((await tx`select pg_backend_pid() as pid`)[0]!.pid);started.resolve();await tx`select public.link_own_transfer_pair(${h},${r})`;}).then(()=>null,e=>(e as {code:string}).code);
  try{await started.promise;await blocked(pid);await sql`update transactions set hold_state='expired' where id=${h}`;}finally{release.resolve();}
  await blocker;expect(await member).toBe('PR007');
  expect(await sql`select id from transaction_pairs where debit_id=${h}`).toEqual([]);
});
for(const first of ['drop','carry'] as const) {
  it(`AC47 race: ${first} first at expired boundary preserves movable pair`,async()=>{
    const h=await sql.begin(tx=>linked(tx,f));
    const b=await sql.begin(tx=>row(tx,f));
    await sql`update transactions set hold_state='expired' where id=${h.hold}`;
    const ready=gate(),release=gate(),started=gate();let pid=0;
    const run=async(tx:TransactionSql,kind:string)=>{
      await become(tx,'service_role',null);
      if(kind==='carry')await tx`select public.pair_hold(${h.hold},${b})`;
      else await tx`select public.budget_drop_stale_hold_marks('2026-10-15')`;
    };
    const a=sql.begin(async tx=>{await tx`select pg_advisory_xact_lock(hashtextextended('apply_own_transfer_pairs',0))`;await run(tx,first);ready.resolve();await release.promise;});
    await ready.promise;
    const bt=sql.begin(async tx=>{pid=Number((await tx`select pg_backend_pid() as pid`)[0]!.pid);started.resolve();await run(tx,first==='drop'?'carry':'drop');});
    try{await started.promise;await blocked(pid);}finally{release.resolve();}
    await Promise.all([a,bt]);
    expect(await sql`select debit_id,credit_id from transaction_pairs where id=${h.pair}`).toEqual([{debit_id:b,credit_id:h.partner}]);
  });
}
it('AC44/47 race: stale drop holds lock; member cannot re-link expired hold after removal',async()=>{
  const h=await sql.begin(tx=>linked(tx,f));
  await sql`update transactions set hold_state='expired' where id=${h.hold}`;
  const ready=gate(),release=gate(),started=gate();let pid=0;
  const a=sql.begin(async tx=>{await become(tx,'service_role',null);await tx`select public.budget_drop_stale_hold_marks('2026-10-16')`;ready.resolve();await release.promise;});
  await ready.promise;
  const b=sql.begin(async tx=>{await become(tx,'authenticated',f.memberId);pid=Number((await tx`select pg_backend_pid() as pid`)[0]!.pid);started.resolve();await tx`select public.link_own_transfer_pair(${h.hold},${h.partner})`;}).then(()=>null,e=>(e as {code:string}).code);
  try{await started.promise;await blocked(pid);}finally{release.resolve();}
  await a;expect(await b).toBe('PR007');
  expect(await sql`select transaction_id from transaction_pair_breaks where transaction_id in (${h.hold},${h.partner})`).toEqual([]);
});

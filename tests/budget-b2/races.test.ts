import { beforeAll, afterAll, beforeEach, afterEach, it, expect } from 'vitest';
import type { Sql } from 'postgres';
import { become } from '../rls/support.ts';
import { snapshotPublic, dropUsers } from '../support/real-household.ts';
import { connection, seed, approve, baseline, type Fixture } from './support.ts';
let sql: Sql, f: Fixture, restore: () => Promise<void>;
beforeAll(()=>{sql=connection();});
beforeEach(async()=>{restore=await snapshotPublic(sql);f=await sql.begin(tx=>seed(tx));});
afterEach(async()=>{await restore();if(f)await dropUsers(sql,[f.member,f.second,f.outsider]);});
afterAll(async()=>{await sql.end();});
function deferred<T>() { let resolve!: (value:T)=>void; const promise=new Promise<T>(r=>{resolve=r;}); return {promise,resolve}; }
async function waitBlocked(pid: number) {
  const until=Date.now()+3000;
  while(Date.now()<until) {
    const [r]=await sql`select wait_event_type from pg_stat_activity where pid=${pid}`;
    if(r?.wait_event_type==='Lock')return;
    await new Promise(r=>setTimeout(r,15));
  }
  throw new Error('Expected actual PostgreSQL lock wait, not a timing guess');
}
async function gate(tableOrPlan: 'baseline'|'plan') {
  const entered=deferred<void>(), release=deferred<void>();
  const done=sql.begin(async tx=>{
    await tx`set local statement_timeout='5s'`;
    if(tableOrPlan==='baseline')await tx`lock table public.budget_baseline in share mode`;
    else await tx`select * from public.budget_plans where id=${f.plan} for no key update`;
    entered.resolve(); await release.promise;
  });
  await entered.promise;
  return {release:()=>release.resolve(),done};
}
async function queuedApproval(count=2) {
  const started=deferred<number>();
  const result=sql.begin(async tx=>{
    await tx`set local statement_timeout='5s'`;
    const [pid]=await tx`select pg_backend_pid() as id`; started.resolve(pid!.id);
    return approve(tx,f,count);
  }).then(()=>({code:null}),(e:unknown)=>({code:(e as {code:string}).code}));
  await waitBlocked(await started.promise);
  return { result };
}
it('AC6: two concurrent approvals have exactly one winner and one final baseline',async()=>{
  const g=await gate('plan');
  let a!:Promise<{code:string|null}>, b!:Promise<{code:string|null}>;
  try {
    a=(await queuedApproval()).result; b=(await queuedApproval()).result;
  } finally {g.release();await g.done;}
  const results=await Promise.all([a,b]);
  expect(results.map(r=>r.code).sort()).toEqual(['BU022',null].sort());
  expect(await baseline(sql,f)).toHaveLength(103);
  expect(await sql`select * from public.activity_log where entity='budget_plan' and entity_id=${f.plan} and field='status'`).toHaveLength(1);
});
for(const keep of [true,false]) it(`AC7 concurrent ${keep?'keep':'unkeep'} before the plan lock is obtained refuses stale confirmation`,async()=>{
  const g=await gate('plan'); let result!:Promise<{code:string|null}>;
  try {
    // Do not await queuedApproval (it resolves when approval finishes); observe its wait directly.
    const started=deferred<number>();
    result=sql.begin(async tx=>{
      await tx`set local statement_timeout='5s'`;
      started.resolve((await tx`select pg_backend_pid() as id`)[0]!.id);
      return approve(tx,f);
    }).then(()=>({code:null}),(e:unknown)=>({code:(e as {code:string}).code}));
    await waitBlocked(await started.promise);
    await sql.begin(async tx=>{
      await become(tx,'authenticated',f.second);
      await tx`update public.budget_items set suggestion=${!keep} where id=${keep?f.items[2]!:f.items[0]!}`;
    });
  } finally {g.release();await g.done;}
  expect((await result).code).toBe('BU023');
  expect(await baseline(sql,f)).toHaveLength(0);
  expect(await sql`select * from public.budget_items where plan_id=${f.plan}`).toHaveLength(4);
});
it('add_category commits while approval holds its plan lock, without deadlock',async()=>{
  const g=await gate('baseline'); let result!:Promise<{code:string|null}>;
  try {
    const started=deferred<number>();
    result=sql.begin(async tx=>{
      await tx`set local statement_timeout='5s'`;
      started.resolve((await tx`select pg_backend_pid() as id`)[0]!.id);
      return approve(tx,f);
    }).then(()=>({code:null}),(e:unknown)=>({code:(e as {code:string}).code}));
    await waitBlocked(await started.promise);
    await sql.begin(async tx=>{
      await tx`set local statement_timeout='3s'`; await become(tx,'authenticated',f.second);
      await tx`select public.add_category('Invented B2 race','neutral')`;
    });
  } finally {g.release();await g.done;}
  expect((await result).code).toBeNull();
  expect((await sql`select status from public.budget_plans where id=${f.plan}`)[0]!.status).toBe('approved');
});
it('AC4: concurrent multirow plan edit never freezes a mixed line/payment/refund version',async()=>{
  // A relation lock pauses before snapshot acquisition and cannot detect four separate INSERTs.
  // This test-only BEFORE trigger pauses at the first tuple, AFTER that statement's snapshot.
  // It is removed in finally; it neither modifies values nor grants authority.
  const controller=await sql.reserve();
  let result!:Promise<{code:string|null}>;
  try {
    await controller`create function pg_temp.b2_snapshot_pause() returns trigger language plpgsql as $$
      begin perform pg_advisory_xact_lock(124,2094); return new; end; $$`;
    await controller`create trigger b2_snapshot_pause before insert on public.budget_baseline
      for each row execute function pg_temp.b2_snapshot_pause()`;
    await controller`begin`;
    await controller`select pg_advisory_xact_lock(124,2094)`;
    try {
      const started=deferred<number>();
      result=sql.begin(async tx=>{
        await tx`set local statement_timeout='5s'`;
        started.resolve((await tx`select pg_backend_pid() as id`)[0]!.id);
        return approve(tx,f);
      }).then(()=>({code:null}),(e:unknown)=>({code:(e as {code:string}).code}));
      await waitBlocked(await started.promise);
      await sql.begin(async tx=>{
        await become(tx,'authenticated',f.second);
        await tx`update public.budget_line_months set amount_minor=amount_minor*10 where line_id=${f.lineIds[0]!}`;
        await tx`update public.budget_item_payments set amount_minor=amount_minor*10 where item_id=${f.items[0]!}`;
        await tx`update public.budget_item_refunds set amount_minor=amount_minor*10 where item_id=${f.items[0]!}`;
      });
    } finally { await controller`commit`; await result; }
  } finally {
    await controller`drop trigger if exists b2_snapshot_pause on public.budget_baseline`;
    await controller`drop function if exists pg_temp.b2_snapshot_pause()`;
    controller.release();
  }
  expect((await result).code).toBeNull();
  const frozen=await baseline(sql,f);
  const line=Number(frozen.find(r=>r.category_id===f.cats[0] && r.source==='line' && r.month===1)!.amount_minor);
  const rows=frozen.filter(r=>r.item_id===f.items[0]);
  const payment=rows.filter(r=>r.source==='item_payment').reduce((n,r)=>n+Number(r.amount_minor),0);
  const refund=rows.filter(r=>r.source==='item_refund').reduce((n,r)=>n+Number(r.amount_minor),0);
  expect([[1000,1211,83],[10000,12110,830]]).toContainEqual([line,payment,refund]);
});

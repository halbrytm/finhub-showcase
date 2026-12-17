/** Deterministic two-session races: observe the waiter in pg_blocking_pids before commit. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";
import { dropUsers, snapshotPublic } from "../support/real-household.ts";
import { connection, seed, row, member, pin, flag, split, type Fixture } from "./support.ts";
let sql:Sql,f:Fixture,restore:(()=>Promise<void>)|undefined;
beforeAll(async()=>{sql=connection();restore=await snapshotPublic(sql);f=await seed(sql);});
afterAll(async()=>{try{await restore?.();}finally{if(f)await dropUsers(sql,[f.member,f.second,f.outsider]);await sql?.end({timeout:5});}});
function deferred<T>() { let resolve!:(value:T)=>void;const promise=new Promise<T>(r=>{resolve=r;});return {promise,resolve}; }
async function race(first:(tx:TransactionSql)=>Promise<unknown>,second:(tx:TransactionSql)=>Promise<unknown>){
  const held=deferred<void>(),release=deferred<void>(),pid=deferred<number>();
  const a=sql.begin(async tx=>{await tx`set local statement_timeout='8s'`;await member(tx,f);await first(tx);held.resolve();await release.promise;});
  await held.promise;
  const b=sql.begin(async tx=>{await tx`set local statement_timeout='8s'`;await member(tx,f,true);
    pid.resolve((await tx`select pg_backend_pid() as pid`)[0]!.pid);return second(tx);
  }).then(()=>({code:null}), (error: {code:string})=>({code:error.code}));
  try{
    const waitingPid=await pid.promise;
    let blocked=false;const deadline=Date.now()+4000;
    while(Date.now()<deadline){
      const [s]=await sql`select cardinality(pg_blocking_pids(${waitingPid})) > 0 as blocked`;
      if(s!.blocked){blocked=true;break;}
      await new Promise(r=>setTimeout(r,10));
    }
    expect(blocked,'second writer must wait for the first transaction').toBe(true);
  } finally {release.resolve();await a;}
  return b;
}
describe('B3a concurrent writes at READ COMMITTED',()=>{
  it('AC32: two members moving an existing pin — later wins, never 23505',async()=>{
    const id=await row(sql,f);await sql.begin(async tx=>{await member(tx,f);await pin(tx,id,f.item);});
    expect(await race(tx=>pin(tx,id,f.otherItem),tx=>pin(tx,id,f.item))).toEqual({code:null});
    expect(await sql`select item_id,pinned_by from public.budget_pins where transaction_id=${id}`).toEqual([{item_id:f.item,pinned_by:f.second}]);
  });
  for(const first of ['pin','flag'] as const) for(const direct of [false,true]) it(`AC33/34 ${direct?'direct guard':'RPC'} ${first} first: never pinned and flagged together`,async()=>{
    const id=await row(sql,f);
    const doPin=(tx:TransactionSql)=>direct?tx`insert into public.budget_pins(transaction_id,item_id) values (${id},${f.item})`:pin(tx,id,f.item);
    const doFlag=(tx:TransactionSql)=>direct?tx`insert into public.budget_one_offs(transaction_id) values (${id})`:flag(tx,id);
    const result=await race(first==='pin'?doPin:doFlag,first==='pin'?doFlag:doPin);
    expect(result.code).toBe(first==='pin'||direct?'BU012':null);
    const pins=await sql`select * from public.budget_pins where transaction_id=${id}`,flags=await sql`select * from public.budget_one_offs where transaction_id=${id}`;
    expect(pins.length+flags.length).toBe(1);
    expect(first==='flag'&&direct?flags:pins).toHaveLength(1);
  });
  for(const first of ['pin','save'] as const) it(`part pin versus split removal, ${first} first: serialises without deadlock`,async()=>{
    const id=await row(sql,f);await sql.begin(async tx=>{await member(tx,f);await split(tx,f,id);});
    const pinPart=(tx:TransactionSql)=>pin(tx,id,f.item,f.drobneCategory),save=(tx:TransactionSql)=>split(tx,f,id,false);
    expect((await race(first==='pin'?pinPart:save,first==='pin'?save:pinPart)).code).toBe(first==='pin'?null:'BU011');
    expect(await sql`select * from public.transaction_split_parts where transaction_id=${id}`).toHaveLength(0);
    // B3b (#126, AC15) removes a vanished part's pin on the split save; before B3b this was 1 for pin-first.
    // Updated by /cto when B3b landed (.ai/review/budget-b3b.round1-cto.md).
    expect(await sql`select * from public.budget_pins where transaction_id=${id}`).toHaveLength(0);
  });
  it('item becoming a suggestion while pin waits is rechecked',async()=>{
    const id=await row(sql,f);
    expect((await race(tx=>tx`update public.budget_items set suggestion=true where id=${f.item}`,tx=>pin(tx,id,f.item))).code).toBe('BU018');
    expect(await sql`select * from public.budget_pins where transaction_id=${id}`).toHaveLength(0);
    await sql`update public.budget_items set suggestion=false where id=${f.item}`;
  });
});

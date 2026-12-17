import { readFileSync } from 'node:fs';
/** #100 §6a.4: real committed sessions, both orders; explicit fixture/settings cleanup. */
import { beforeAll, afterAll, it, expect } from 'vitest';
import type { Sql, TransactionSql } from 'postgres';
// CZĘŚCI 3.4 revoked save_split from members; these tests are of its own rules, run as its owner (tests/czesci-ui/split-seed.ts).
import { legacySaveSplitAsOwner } from '../czesci-ui/split-seed.ts';
import { connect, attempt, insertTransaction } from '../rls/support.ts';
import { fixture, cleanup, become, save, split, type Fixture } from '../split-s1/support.ts';
let sql: Sql;
let original: string | undefined;
beforeAll(async()=>{
  sql=await connect();
  const path=process.env.FINHUB_HOLD_RACE_MUTATION;
  if(path){
    if(!path.startsWith('/tmp/finhub-hold-verifier/')) throw Error('mutation must be outside checkout');
    original=(await sql`select pg_get_functiondef('public.pair_hold(uuid,uuid)'::regprocedure) as def`)[0]!.def;
    await sql.unsafe(readFileSync(path,'utf8'));
  }
});
afterAll(async()=>{if(sql){if(original)await sql.unsafe(original);await sql.end({timeout:5});}});
function gate(){let resolve!:()=>void;const promise=new Promise<void>(r=>{resolve=r;});return {promise,resolve};}
const delay=(ms:number)=>new Promise(r=>setTimeout(r,ms));
type Operation='save hold'|'save booked'|'link'|'apply';
async function op(tx:TransactionSql,f:Fixture,booked:string,which:Operation){
  if(which==='save hold') return save(tx,f);
  if(which==='save booked') return legacySaveSplitAsOwner(tx,booked,f.next,[{categoryId:f.part,amountMinor:20}]);
  if(which==='link') return tx`select link_own_transfer_pair(${booked}::uuid,${f.credit}::uuid)`;
  return tx`select apply_own_transfer_pairs(${tx.json([{debitId:booked,creditId:f.credit,evidence:'number'}])}::jsonb)`;
}
for(const which of ['save hold','save booked','link','apply'] as const) for(const firstCarry of [true,false]) it(`§6a.4 ${which} vs pair_hold: ${firstCarry?'carry':'other'} first, waits, no deadlock or paired+split`,async()=>{
  const old=(await sql`select enabled,window_days from pairing_settings`)[0]!;
  const carryOld=(await sql`select carry from private.carry_settings`)[0]!.carry;
  let f:Fixture|undefined; const a=await connect(),b=await connect();
  const ready=gate(),release=gate();
  try{
    const setup=await sql.begin(async tx=>{
      const f=await fixture(tx),booked=await insertTransaction(tx,f.accountId,f.rawPayloadId);
      await tx`update transactions set amount_minor=100,category_id=${f.next},category_source='import',counterparty_number=${'PL'+'2'.repeat(26)} where id=${booked}`;
      await tx`update transactions set status='HOLD',hold_state='pending' where id=${f.transactionId}`;
      await tx`update private.carry_settings set carry=true`;
      if(which!=='save hold'){await become(tx,'authenticated',f.memberId);await save(tx,f);}
      return {f,booked};
    });
    f=setup.f; const booked=setup.booked; const current=f;
    const start=(connection:Sql,isCarry:boolean,wait:boolean)=>connection.begin(async tx=>{
      await tx`set local statement_timeout='4s'`; await tx`set local deadlock_timeout='100ms'`;
      await become(tx,isCarry||which==='apply'?'service_role':'authenticated',isCarry||which==='apply'?null:current.b);
      const result=await attempt(tx,sp=>isCarry?sp`select pair_hold(${current.transactionId}::uuid,${booked}::uuid)`:op(sp,current,booked,which));
      if(wait){ready.resolve();await release.promise;}
      return result;
    });
    const first=start(a,firstCarry,true);first.catch(()=>ready.resolve());await ready.promise;
    const second=start(b,!firstCarry,false);
    let waiting:string;try{waiting=await Promise.race([second.then(()=>'settled'),delay(150).then(()=>'waiting')]);}finally{release.resolve();}
    const [x,y]=await Promise.all([first,second]);
    expect(x.code,'first path must complete').toBeNull();
    expect([x.code,y.code]).not.toContain('40P01'); expect([x.code,y.code]).not.toContain('57014');
    expect(waiting).toBe('waiting');
    const overlap=await sql`select p.transaction_id from transaction_split_parts p join transaction_pair_members m using(transaction_id) where p.transaction_id in (${current.transactionId},${booked},${current.credit})`;
    expect(overlap,'a row never ends own-transfer paired and split').toEqual([]);
    const carryResult=firstCarry?x:y;expect(carryResult.code).toBeNull();
    const other=firstCarry?y:x;
    if(firstCarry && which==='save hold') expect(other.code).toBe('SP002');
    else if(firstCarry && which==='link') expect(other.code).toBe('PR015');
    else expect(other.code).toBeNull();
    if(which==='apply' && firstCarry) expect(other.rows[0]!.apply_own_transfer_pairs).toBe(0);
    if(which==='save hold' && !firstCarry){expect(await split(sql,current.transactionId)).toEqual([]);expect(await split(sql,booked)).toHaveLength(1);}
  }finally{
    release.resolve();await a.end({timeout:5});await b.end({timeout:5});
    if(f){await sql`delete from transaction_pairs where debit_id in (select id from transactions where account_id=${f.accountId}) or credit_id=${f.credit}`;const txids=(await sql`select id from transactions where account_id in (${f.accountId},${f.accountB})`).map(r=>r.id as string);await cleanup(sql,f);if(txids.length)await sql`delete from activity_log where entity_id in ${sql(txids)}`;}
    await sql`update pairing_settings set enabled=${old.enabled},window_days=${old.window_days}`;
    await sql`update private.carry_settings set carry=${carryOld}`;
  }
},20_000);

it('§6a.4 lock order: save holds advisory before row; carry must not hold row while waiting for advisory',async()=>{
  const old=(await sql`select enabled,window_days from pairing_settings`)[0]!;
  const carryOld=(await sql`select carry from private.carry_settings`)[0]!.carry;
  let f:Fixture|undefined;const a=await connect(),b=await connect();
  const advisoryReady=gate(),proceed=gate();
  try{
    const setup=await sql.begin(async tx=>{const f=await fixture(tx),booked=await insertTransaction(tx,f.accountId,f.rawPayloadId);await tx`update transactions set status='HOLD',hold_state='pending' where id=${f.transactionId}`;await tx`update private.carry_settings set carry=true`;return {f,booked};});
    f=setup.f;const current=f;
    const first=a.begin(async tx=>{
      await tx`set local statement_timeout='4s'`;await tx`set local deadlock_timeout='100ms'`;await become(tx,'authenticated',current.memberId);
      await tx`select pg_advisory_xact_lock(hashtextextended('apply_own_transfer_pairs',0))`;
      advisoryReady.resolve();await proceed.promise;
      return attempt(tx,sp=>save(sp,current));
    });
    first.catch(()=>advisoryReady.resolve());await advisoryReady.promise;
    const second=b.begin(async tx=>{await tx`set local statement_timeout='4s'`;await tx`set local deadlock_timeout='100ms'`;await become(tx,'service_role',null);return attempt(tx,sp=>sp`select pair_hold(${current.transactionId}::uuid,${setup.booked}::uuid)`);});
    const waiting=await Promise.race([second.then(()=>'settled'),delay(150).then(()=>'waiting')]);
    proceed.resolve();const results=await Promise.all([first,second]);
    expect(waiting).toBe('waiting');expect(results.map(r=>r.code),'both real paths must return without deadlock').toEqual([null,null]);
    expect(await split(sql,current.transactionId)).toEqual([]);expect(await split(sql,setup.booked)).toHaveLength(1);
  }finally{proceed.resolve();await a.end({timeout:5});await b.end({timeout:5});if(f){const txids=(await sql`select id from transactions where account_id in (${f.accountId},${f.accountB})`).map(r=>r.id as string);await cleanup(sql,f);if(txids.length)await sql`delete from activity_log where entity_id in ${sql(txids)}`;}await sql`update pairing_settings set enabled=${old.enabled},window_days=${old.window_days}`;await sql`update private.carry_settings set carry=${carryOld}`;}
},20_000);

/** #100: real local Auth/TOTP and PostgREST; clean all committed fixture ids. */
import {beforeAll,afterAll,it,expect,vi} from 'vitest';
vi.mock('@/lib/supabase/server',()=>({createClient:async()=>{throw Error('unexpected server client');}}));
import {readTransactions,toListRow} from '../../src/lib/transakcje/data.ts';
import {expandSplits} from '../../supabase/functions/_shared/transactions/split.ts';
import {computeTotals} from '../../supabase/functions/_shared/month/net.ts';
import {createClient,type SupabaseClient} from '@supabase/supabase-js';
import type {Sql} from 'postgres';
import {API_URL,connect,insertTransaction} from '../rls/support.ts';
import {fixture,cleanup,split,type Fixture} from '../split-s1/support.ts';
import {localKeys,login} from '../split-s1/local-client.ts';
import { saveSplitViaClient } from '../czesci-ui/split-seed.ts';
let sql:Sql,f:Fixture,booked:string,keys:ReturnType<typeof localKeys>,member:Awaited<ReturnType<typeof login>>,service:SupabaseClient;
const extraIds:string[]=[];
let settings:{enabled:boolean;window_days:number|null},oldCarry:boolean;
beforeAll(async()=>{
  sql=await connect();keys=localKeys();settings=(await sql`select enabled,window_days from pairing_settings`)[0] as typeof settings;
  oldCarry=(await sql`select carry from private.carry_settings`)[0]!.carry;
  f=await sql.begin(tx=>fixture(tx));member=await login(sql,f.memberId,keys);f.memberId=member.userId;
  booked=await sql.begin(tx=>insertTransaction(tx,f.accountId,f.rawPayloadId));
  await sql`update transactions set amount_minor=100,category_id=null,category_source=null where id=${booked}`;
  await sql`update transactions set status='HOLD',hold_state='pending' where id=${f.transactionId}`;
  await sql`update private.carry_settings set carry=true`;
  service=createClient(API_URL,keys.secret,{auth:{persistSession:false}});
},30_000);
afterAll(async()=>{
  if(sql&&f){
    // Delete both holds and booked rows together, satisfying paired_with's FK.
    await cleanup(sql,f);
    if(booked)await sql`delete from activity_log where entity_id=${booked}`;
    if(extraIds.length)await sql`delete from activity_log where entity_id in ${sql(extraIds)}`;await sql`update pairing_settings set enabled=${settings.enabled},window_days=${settings.window_days}`;
    await sql`update private.carry_settings set carry=${oldCarry}`;
  }if(sql)await sql.end({timeout:5});
});
// CZĘŚCI 3.4 (migration 20261109200600): save_split is revoked from members; the member's save of a pending hold goes
// through save_czesci (tests/czesci-ui/split-seed.ts). The refusal is asserted, then the member's current path.
it('PostgREST pending member save and service carry succeed; authenticated cannot call pair_hold',async()=>{
  expect((await member.client.rpc('save_split',{p_transaction_id:f.transactionId,p_remainder_category_id:f.categoryId,p_parts:[{categoryId:f.part,amountMinor:40}]})).error?.code).toBe('42501');
  expect((await saveSplitViaClient(member.client,f.transactionId,f.categoryId,[{categoryId:f.part,amountMinor:40}])).error).toBeNull();
  expect((await member.client.rpc('pair_hold',{hold_id:f.transactionId,booked_id:booked})).error?.code).toBe('42501');
  expect((await service.rpc('pair_hold',{hold_id:f.transactionId,booked_id:booked})).error).toBeNull();
  expect(await split(sql,f.transactionId)).toEqual([]);expect(await split(sql,booked)).toMatchObject([{category_id:f.part,amount_minor:'40',updated_by:f.memberId}]);
});
it('PostgREST forged carry headers give no parts/category write path to either role; stamps stable',async()=>{
  const before=await split(sql,booked);
  for(const client of [member.client,service]){
    const insert=await client.from('transaction_split_parts').insert({transaction_id:booked,category_id:f.next,amount_minor:1,currency:'PLN'});expect(insert.error).not.toBeNull();
    const update=await client.from('transaction_split_parts').update({amount_minor:1}).eq('transaction_id',booked);expect(update.error).not.toBeNull();
    const del=await client.from('transaction_split_parts').delete().eq('transaction_id',booked);expect(del.error).not.toBeNull();
    expect((await client.from('transactions').update({category_id:f.next}).eq('id',booked)).error?.code).toBe('SP013');
  }
  const response=await fetch(`${API_URL}/rest/v1/transaction_split_parts`,{method:'POST',headers:{apikey:keys.publishable,Authorization:`Bearer ${member.aal2}`,'Content-Type':'application/json','finhub.pair_hold':booked,'finhub.split_save':booked},body:JSON.stringify({transaction_id:booked,category_id:f.next,amount_minor:1,currency:'PLN'})});
  expect(response.status).toBe(400);expect((await response.json()).code).toBe('SP015');
  expect(await split(sql,booked)).toEqual(before);
});
it('catalogue: list split policies; only service invokes pair_hold, stamp trigger functions revoked',async()=>{
  const policies=await sql`select policyname,cmd,qual,with_check from pg_policies where schemaname='public' and tablename in ('transaction_split_parts','split_save_requests') order by tablename,policyname`;
  expect(policies).toHaveLength(4);for(const policy of policies)expect(String(policy.qual??policy.with_check)).toContain('is_household_member()');
  const funcs=await sql`select proname,has_function_privilege('anon',oid,'execute') as anon,has_function_privilege('authenticated',oid,'execute') as member,has_function_privilege('service_role',oid,'execute') as service from pg_proc where pronamespace='public'::regnamespace and proname in ('pair_hold','stamp_carried_split_part','stamp_transaction_split_part') order by proname`;
  expect(funcs).toEqual([{proname:'pair_hold',anon:false,member:false,service:true},{proname:'stamp_carried_split_part',anon:false,member:false,service:false},{proname:'stamp_transaction_split_part',anon:false,member:false,service:false}]);
});

it('AC35/AC28 hidden hold parts do not enter actual transaction/figure readers, expired or paired',async()=>{
  // One booked row has at most one hold (existing paired_with uniqueness). Remove the
  // earlier hidden fixture hold; this case tests a new hold onto an already-split row.
  await sql`delete from transactions where id=${f.transactionId}`;
  const hold=await sql.begin(tx=>insertTransaction(tx,f.accountId,f.rawPayloadId));extraIds.push(hold);
  await sql`update transactions set status='HOLD',hold_state='pending',amount_minor=100,category_id=${f.next},category_source='import' where id=${hold}`;
  expect((await saveSplitViaClient(member.client,hold,f.next,[{categoryId:f.categoryId,amountMinor:20}])).error).toBeNull();
  const bookedBefore=await split(sql,booked);
  for(const state of ['expired','paired']){
    if(state==='expired')await sql`update transactions set hold_state='expired' where id=${hold}`;
    else expect((await service.rpc('pair_hold',{hold_id:hold,booked_id:booked})).error).toBeNull();
    const records=await readTransactions(member.client,q=>q.eq('account_id',f.accountId));
    expect(records.map(r=>r.id)).toEqual([booked]);
    const expanded=expandSplits(records.map(r=>toListRow(r,new Map())));
    expect(computeTotals(expanded,'PLN')).toMatchObject({expensesMinor:-100});
    expect(await split(sql,hold)).toHaveLength(1);expect(await split(sql,booked)).toEqual(bookedBefore);
  }
});

/** Deployed local Edge Function with an in-process empty bank feed; never a bank API. */
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {afterAll,afterEach,beforeAll,beforeEach,expect,it} from 'vitest';
import type {Sql} from 'postgres';
import {readLocalEdgeCredentials} from '../sync/local-edge-credentials.ts';
import {snapshotPublic,dropUsers} from '../support/real-household.ts';
import {connection,fixture,row,become,type Fixture} from './support.ts';
let sql:Sql,f:Fixture,restore:()=>Promise<void>;
beforeAll(()=>{sql=connection();});
beforeEach(async()=>{restore=await snapshotPublic(sql);f=await sql.begin(tx=>fixture(tx));});
afterEach(async()=>{await restore();await dropUsers(sql,[f.memberId,f.outsiderId,f.second]);});
afterAll(async()=>{await sql.end({timeout:5});});
it('AC47 actual sync drops old expired pair, retains boundary pair, expires vanished old pending pair',async()=>{
  if(process.env.FINHUB_141_DB)throw Error('HTTP test requires ordinary local stack');
  const env=execFileSync('docker',['exec','supabase_edge_runtime_FinHubClaude','env'],{encoding:'utf8'});
  const base=env.split('\n').find(x=>x.startsWith('EB_BASE_URL='))?.slice('EB_BASE_URL='.length);
  if(!base||!/^http:\/\/(host\.docker\.internal|host\.orb\.internal):54390\/?$/.test(base))throw Error('Refusing any bank endpoint except local stub');
  if(env.split('\n').includes('HOLDS_ENABLED=false'))throw Error('This test requires holds enabled');
  await sql`update bank_connections set institution_name='Lazur' where id=${f.connectionId}`;
  const today=new Date();
  const day=(age:number)=>new Date(today.getTime()-age*86400000).toISOString().slice(0,10);
  const cases=[];
  for(const [age,expired] of [[8,true],[7,true],[8,false]] as const) {
    const c=await sql.begin(async tx=>{
      const h=await row(tx,f,{status:'HOLD',day:day(age),amount:12345+cases.length});
      const r=await row(tx,f,{account:f.b,direction:'CRDT',day:day(age),amount:12345+cases.length});
      await become(tx,'authenticated',f.memberId);
      const [p]=await tx`select public.link_own_transfer_pair(${h},${r}) as id`;
      return {h,r,pair:p!.id as string,age};
    });
    if(expired)await sql`update transactions set hold_state='expired' where id=${c.h}`;
    cases.push(c);
  }
  let holdCalls=0;
  const server=createServer((request,response)=>{
    const url=new URL(request.url??'/','http://127.0.0.1:54390');
    if(url.searchParams.get('transaction_status')==='HOLD')holdCalls++;
    response.setHeader('content-type','application/json');response.end(JSON.stringify(url.pathname.endsWith('/balances')?{balances:[]}:{transactions:[]}));
  });
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(54390,'0.0.0.0',resolve);});
  try {
    const c=readLocalEdgeCredentials();
    const response=await fetch(`${c.functionsUrl}/sync`,{method:'POST',headers:{apikey:c.publishableKey,'x-finhub-sync-trigger':c.syncTriggerSecret},body:JSON.stringify({connection_id:f.connectionId})});
    expect(response.status).toBe(200);expect(await response.json()).toMatchObject({status:'completed'});expect(holdCalls).toBeGreaterThan(0);
    for(const c of cases) {
      expect(await sql`select id from transaction_pairs where id=${c.pair}`).toHaveLength(c.age>7?0:1);
      expect(await sql`select transaction_id from transaction_pair_breaks where transaction_id in (${c.h},${c.r})`).toEqual([]);
      if(c.age>7)expect(await sql`select actor,source,new_value from activity_log where field='pair' and new_value is null and entity_id in (${c.h},${c.r})`)
        .toEqual([{actor:null,source:'app',new_value:null},{actor:null,source:'app',new_value:null}]);
    }
    expect((await sql`select hold_state from transactions where id=${cases[2]!.h}`)[0]!.hold_state).toBe('expired');
  } finally {await new Promise<void>(resolve=>server.close(()=>resolve()));}
},30000);

/** Real local GoTrue sessions and RLS, not stubbed answers to the guard. */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { anonClient, bankRow, connect, dropUsers, realUser, seedBank, snapshotPublic, type RealUser } from '../support/real-household.ts';
const state=vi.hoisted(()=>({client:null as unknown}));
vi.mock('@/lib/supabase/server',()=>({createClient:async()=>state.client}));
import { GET } from '../../src/app/(app)/transakcje/wszystkie/route.ts';
const sql=connect();let restore:()=>Promise<void>;const users:RealUser[]=[];
beforeAll(async()=>{restore=await snapshotPublic(sql);users.push(await realUser(sql,{member:true,totp:true}),await realUser(sql,{member:false,totp:true}),await realUser(sql,{member:true,totp:false}));},60_000);
afterAll(async()=>{try{await restore?.();}finally{await dropUsers(sql,users.map(u=>u.id));await sql.end({timeout:5});}});
it('AC9 real sessions: anonymous and aal1 get 401, aal2 outsider gets 403; member alone reads the matching id',async()=>{
  const bank=await seedBank(sql), id=await bankRow(sql,bank,'Invented guarded P6');
  for(const [client,status,body] of [[anonClient(),401,{error:'not signed in'}],[users[2]!.client,401,{error:'not signed in'}],[users[1]!.client,403,{error:'no access'}],[users[0]!.client,200,{ids:[id],months:['2026-03']}]] as const) {
    state.client=client; const response=await GET(new NextRequest('http://localhost/transakcje/wszystkie?q=Invented%20guarded%20P6'));
    expect(response.status).toBe(status);expect(await response.json()).toEqual(body);
  }
});

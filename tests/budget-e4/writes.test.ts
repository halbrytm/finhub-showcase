import {beforeAll,beforeEach,afterAll,expect,it,vi} from 'vitest';
import {connect,realUser,dropUsers,snapshotPublic,type RealUser,anonClient} from '../support/real-household';
import {wipe,CUR} from '../budget-b4b1/support';
import {fixture,refunded,lineState,type Fixture} from '../budget-b4b2/support';
const h=vi.hoisted(()=>({client:null as unknown,revalidate:vi.fn()}));
vi.mock('@/lib/supabase/server',()=>({createClient:async()=>h.client}));
vi.mock('next/navigation',()=>({redirect:(p:string)=>{throw new Error(`redirect:${p}`);},notFound:()=>{throw new Error('notFound');}}));
vi.mock('next/cache',()=>({revalidatePath:h.revalidate,refresh:()=>{}}));
import {performSaveLineMonths} from '../../src/lib/budget/edit';
import {loadPlanGrid} from '../../src/lib/budget/plan-grid';
import {saveLineMonths} from '../../src/app/(plan)/plan/[rok]/actions';
const sql=connect();let restore:()=>Promise<void>,member:RealUser,outsider:RealUser,aal1:RealUser,f:Fixture;
beforeAll(async()=>{restore=await snapshotPublic(sql);member=await realUser(sql,{member:true,totp:true});outsider=await realUser(sql,{member:false,totp:true});aal1=await realUser(sql,{member:true,totp:false});},120000);
beforeEach(async()=>{await wipe(sql);f=await fixture(sql);h.client=member.client;h.revalidate.mockClear();});
afterAll(async()=>{try{await restore?.();}finally{await dropUsers(sql,[member,outsider,aal1].filter(Boolean).map(u=>u.id));await sql.end();}},120000);
const patch=(month:number,amountMinor:number,edited=true)=>({month,amountMinor,edited});
it('AC57b drag and undo restore amounts AND mixed pre-existing edited/refundEdited flags through reload',async()=>{
 await refunded(sql,f.line,50,2);await sql`update public.budget_line_months set edited=(month=2), refund_edited=(month=3),refund_minor=777 where line_id=${f.line}`;
 const before=(await lineState(sql,f.line))!;
 expect(await saveLineMonths({lineId:f.line,amounts:[patch(1,1001),patch(2,1001)],refunds:[{month:3,refundMinor:3003,refundEdited:true}]})).toEqual({ok:true});
 const loaded=await loadPlanGrid(member.client,CUR);const line=loaded!.lines.find(l=>l.id===f.line)!;
 expect(line.months.slice(0,2).map(m=>[m.amountMinor,m.edited])).toEqual([[1001,true],[1001,true]]);expect(line.months[2]).toMatchObject({refundMinor:3003,refundEdited:true});
 expect(await saveLineMonths({lineId:f.line,amounts:[1,2].map(m=>patch(m,before.months[m-1]!.amountMinor,before.months[m-1]!.edited)),refunds:[{month:3,refundMinor:777,refundEdited:true}]})).toEqual({ok:true});
 const restored=(await lineState(sql,f.line))!;expect(restored.months.slice(0,2).map(m=>[m.amountMinor,m.edited])).toEqual([[101,false],[202,true]]);expect(restored.months[2]).toMatchObject({refundMinor:777,refundEdited:true});expect(h.revalidate).toHaveBeenCalledTimes(2);
});
it('AC17–19 new write recalculates auto refunds with half-up, preserves manual; Y+1 own first n months follow',async()=>{
 await refunded(sql,f.line,50,2);await refunded(sql,f.nextLine,25,3);
 await sql`update public.budget_line_months set refund_minor=999,refund_edited=true where line_id=${f.nextLine} and month=2`;
 await sql`update public.budget_line_months set refund_minor=777,refund_edited=true where line_id=${f.line} and month=4`;
 expect(await performSaveLineMonths(member.client,{lineId:f.line,amounts:[patch(1,1003),patch(10,2003),patch(11,3003),patch(12,4003)]})).toEqual({ok:true});
 const a=(await lineState(sql,f.line))!.months,b=(await lineState(sql,f.nextLine))!.months;
 expect(a[2]!.refundMinor).toBe(502);expect(a[3]!.refundMinor).toBe(777);expect(b.slice(0,3).map(m=>m.refundMinor)).toEqual([501,999,1001]);
 expect(await performSaveLineMonths(member.client,{lineId:f.line,refunds:[{month:4,refundMinor:123456,refundEdited:false}]})).toEqual({ok:true});expect((await lineState(sql,f.line))!.months[3]).toMatchObject({refundMinor:101,refundEdited:false});
});
it('atomicity: a database refusal in second covered month rolls back every month and activity log',async()=>{
 const before=await lineState(sql,f.line),logs=await sql`select * from public.activity_log order by id`;
 await sql`alter table public.budget_line_months add constraint e4_verifier_refuse check (month<>5 or amount_minor<>1234567)`;
 try{expect(await performSaveLineMonths(member.client,{lineId:f.line,amounts:[patch(4,7654321),patch(5,1234567),patch(6,7654321)]})).toEqual({ok:false,reason:'invalid'});expect(await lineState(sql,f.line)).toEqual(before);expect(await sql`select * from public.activity_log order by id`).toEqual(logs);}finally{await sql`alter table public.budget_line_months drop constraint e4_verifier_refuse`;}
});
it.each([
 null,{}, {lineId:'not-uuid',amounts:[patch(1,100)]},
 {amounts:[patch(1,100),patch(1,200)]},{amounts:Array.from({length:13},(_,i)=>patch(i+1,100))},
 {amounts:[patch(0,100)]},{amounts:[patch(13,100)]},{amounts:[patch(1,1.2)]},{amounts:[patch(1,Number.MAX_SAFE_INTEGER)]},
 {amounts:[{month:1,amountMinor:100,edited:'true'}]},{refunds:[{month:1,refundMinor:100,refundEdited:true},{month:1,refundMinor:200,refundEdited:true}]},
])('untrusted malformed input %j refuses without writes',async bad=>{
 const before=await lineState(sql,f.line);expect(await performSaveLineMonths(member.client,bad===null?null:{lineId:f.line,...bad})).toEqual({ok:false,reason:'invalid'});expect(await lineState(sql,f.line)).toEqual(before);
});
it('refund on unrefunded line refused, zero accepted, no partial amount write',async()=>{const before=await lineState(sql,f.line);expect(await performSaveLineMonths(member.client,{lineId:f.line,amounts:[patch(1,999)],refunds:[{month:1,refundMinor:100,refundEdited:true}]})).toEqual({ok:false,reason:'not-refunded'});expect(await lineState(sql,f.line)).toEqual(before);expect(await performSaveLineMonths(member.client,{lineId:f.line,amounts:[patch(12,0)]})).toEqual({ok:true});});
it.each(['outsider','aal1','anon'] as const)('access: %s action refused by real requireMember and direct writer cannot write',async role=>{
 h.client=role==='outsider'?outsider.client:role==='aal1'?aal1.client:anonClient();const input={lineId:f.line,amounts:[patch(1,999)]};const before=await lineState(sql,f.line);
 await expect(saveLineMonths(input)).rejects.toThrow(role==='outsider'?'redirect:/brak-dostepu/wyloguj':role==='aal1'?'redirect:/login/wlacz-kod':'redirect:/login');expect(h.revalidate).not.toHaveBeenCalled();expect((await performSaveLineMonths(h.client as RealUser['client'],input)).ok).toBe(false);expect(await lineState(sql,f.line)).toEqual(before);
});
it('AC5 approved current plan changes, baseline stays immutable',async()=>{expect((await member.client.rpc('budget_approve',{p_plan_id:f.plan,p_expected_discarded:0})).error).toBeNull();const baseline=await sql`select * from public.budget_baseline where plan_id=${f.plan} order by id`;expect(await saveLineMonths({lineId:f.line,amounts:[patch(6,98765)]})).toEqual({ok:true});expect((await loadPlanGrid(member.client,CUR))!.status).toBe('approved');expect((await lineState(sql,f.line))!.months[5]!.amountMinor).toBe(98765);expect(await sql`select * from public.budget_baseline where plan_id=${f.plan} order by id`).toEqual(baseline);});

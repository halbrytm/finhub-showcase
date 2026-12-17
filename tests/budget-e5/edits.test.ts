/** E5's writes against the real DB; no browser assertion of database state. */
import {beforeAll,beforeEach,afterAll,expect,it} from 'vitest';
import {connect,realUser,snapshotPublic,dropUsers,type RealUser} from '../support/real-household';
import {wipe} from '../budget-b4b1/support';
import {fixture,lineState,refunded,type Fixture} from '../budget-b4b2/support';
import {performSaveLineAmount,performSaveLineRefund,performSetLineRefundSettings,performMoveDrobne,performSwitchLineMode,readLineOverwrites} from '@/lib/budget/edit';
import {readRefundPercent,readRefundDelay,overwritesOf} from '@/lib/budget/plan-settings';
const sql=connect();let restore:()=>Promise<void>,user:RealUser,f:Fixture;
beforeAll(async()=>{restore=await snapshotPublic(sql);user=await realUser(sql,{member:true,totp:true});},120000);
beforeEach(async()=>{await wipe(sql);f=await fixture(sql);});
afterAll(async()=>{try{await restore?.();}finally{if(user)await dropUsers(sql,[user.id]);await sql.end();}},120000);
it('AC17 half-up grosze, AC18 previous December versus missing previous line, AC19 hand refund survives changed percentage',async()=>{
 await refunded(sql,f.line,50,1);
 expect(await performSetLineRefundSettings(user.client,{lineId:f.line,percent:50,delay:1})).toEqual({ok:true});
 expect((await lineState(sql,f.line))!.months.map(m=>m.refundMinor)).toEqual([606,51,101,152,202,253,303,354,404,455,505,556]);
 expect(await performSaveLineRefund(user.client,{lineId:f.line,month:4,refundMinor:777})).toEqual({ok:true});
 expect(await performSetLineRefundSettings(user.client,{lineId:f.line,percent:100,delay:1})).toEqual({ok:true});
 expect((await lineState(sql,f.line))!.months.map(m=>m.refundMinor)).toEqual([1212,101,202,777,404,505,606,707,808,909,1010,1111]);
 await sql`delete from public.budget_lines where id=${f.previous}`;
 expect(await performSetLineRefundSettings(user.client,{lineId:f.line,percent:50,delay:1})).toEqual({ok:true});expect((await lineState(sql,f.line))!.months[0]!.refundMinor).toBe(0);
 expect(await performSaveLineAmount(user.client,{lineId:f.line,month:1,amountMinor:3})).toEqual({ok:true});expect((await lineState(sql,f.line))!.months[1]!.refundMinor).toBe(2);
});
// Round 1b: AC18 at n=6 — six months reach into the previous year's line (amount(m)=m×101 there too);
// AC17 at p=0 (all zero) and p=100, n=0 (refund equals the month's own amount). Expected values derived by
// hand from the criterion, not read from the implementation.
it('AC18 n=6 takes Jan–Jun from previous year Jul–Dec; AC17 p=0 zero, p=100 n=0 equals amount',async()=>{
 await refunded(sql,f.line,50,1);
 expect(await performSetLineRefundSettings(user.client,{lineId:f.line,percent:50,delay:6})).toEqual({ok:true});
 // previous Jul..Dec = 707,808,909,1010,1111,1212 → 353.5→354, 404, 454.5→455, 505, 555.5→556, 606; this Jan..Jun = 101..606
 expect((await lineState(sql,f.line))!.months.map(m=>m.refundMinor)).toEqual([354,404,455,505,556,606,51,101,152,202,253,303]);
 expect(await performSetLineRefundSettings(user.client,{lineId:f.line,percent:0,delay:6})).toEqual({ok:true});
 expect((await lineState(sql,f.line))!.months.map(m=>m.refundMinor)).toEqual(Array(12).fill(0));
 expect(await performSetLineRefundSettings(user.client,{lineId:f.line,percent:100,delay:0})).toEqual({ok:true});
 expect((await lineState(sql,f.line))!.months.map(m=>m.refundMinor)).toEqual(Array.from({length:12},(_,i)=>(i+1)*101));
});
it.each([[0,0],[100,6]])('AC20 valid endpoints p=%s n=%s accepted',async(percent,delay)=>{await refunded(sql,f.line);expect(await performSetLineRefundSettings(user.client,{lineId:f.line,percent,delay})).toEqual({ok:true});});
it.each([[-1,0],[101,0],[50,-1],[50,7],[0.5,0],[50,0.5]])('AC20 rejects p=%s n=%s without writes',async(percent,delay)=>{await refunded(sql,f.line);const before=await lineState(sql,f.line);expect(await performSetLineRefundSettings(user.client,{lineId:f.line,percent,delay})).toEqual({ok:false,reason:'invalid'});expect(await lineState(sql,f.line)).toEqual(before);});
it.each(['-1','101','1.5','NaN','','1e2'])('AC20 percent field rejects %s',value=>expect(readRefundPercent(value)).toEqual({ok:false,message:'Wpisz liczbę od 0 do 100'}));
it.each(['-1','7','0.5','Infinity','','6e0'])('AC20 delay field rejects %s',value=>expect(readRefundDelay(value)).toEqual({ok:false,message:'Wpisz liczbę od 0 do 6'}));
it('AC23 in adds every month to Drobne; AC24 out makes zeros and leaves Drobne unchanged, repeats do not double-add',async()=>{
 await sql`insert into public.budget_lines(plan_id,kind) values (${f.plan},'drobne')`;
 const drobne=(await sql`select id from public.budget_lines where plan_id=${f.plan} and kind='drobne'`)[0]!.id;
 await sql`insert into public.budget_line_months(line_id,month,amount_minor) select ${drobne},m,700+m from generate_series(1,12)g(m)`;
 expect(await performMoveDrobne(user.client,{planId:f.plan,categoryId:f.c,direction:'in'})).toEqual({ok:true});
 const expected=[802,904,1006,1108,1210,1312,1414,1516,1618,1720,1822,1924];expect((await lineState(sql,drobne))!.months.map(m=>m.amountMinor)).toEqual(expected);expect(await lineState(sql,f.line)).toBeNull();
 await performMoveDrobne(user.client,{planId:f.plan,categoryId:f.c,direction:'in'});expect((await lineState(sql,drobne))!.months.map(m=>m.amountMinor)).toEqual(expected);
 expect(await performMoveDrobne(user.client,{planId:f.plan,categoryId:f.c,direction:'out'})).toEqual({ok:true});
 const id=(await sql`select id from public.budget_lines where plan_id=${f.plan} and category_id=${f.c}`)[0]!.id;
 expect((await lineState(sql,id))!.months.map(m=>m.amountMinor)).toEqual(Array(12).fill(0));expect((await lineState(sql,drobne))!.months.map(m=>m.amountMinor)).toEqual(expected);
});
it('W4 distinct month count is one while real server confirms two cells; stale count refuses with new count',async()=>{
 await sql`update public.budget_line_months set edited=true,refund_edited=true where line_id=${f.line} and month=3`;
 const flags=overwritesOf((await lineState(sql,f.line))!.months);expect(flags).toEqual({count:2,months:[3]});
 expect(await performSwitchLineMode(user.client,{lineId:f.line,mode:'last_year',confirmedOverwrites:1})).toEqual({ok:false,reason:'overwrites-changed',overwrites:2});
 expect(await performSwitchLineMode(user.client,{lineId:f.line,mode:'last_year',confirmedOverwrites:flags.count})).toEqual({ok:true});
 expect((await lineState(sql,f.line))!.months.every(m=>!m.edited&&!m.refundEdited)).toBe(true);
});
// Round 2: what W4 shown again names is read from the database after the refusal — every month with a hand-edited
// amount or refund, once, ascending, and the count the server checks (cells). Malformed or unknown ids give nothing.
it('round 2 readLineOverwrites names the database\'s hand-edited months once each with the server\'s cell count',async()=>{
 await sql`update public.budget_line_months set edited=true where line_id=${f.line} and month in (11,3)`;await sql`update public.budget_line_months set edited=true,refund_edited=true where line_id=${f.line} and month=5`;await sql`update public.budget_line_months set refund_edited=true where line_id=${f.line} and month=12`;
 expect(await readLineOverwrites(user.client,f.line)).toEqual({overwrites:5,months:[3,5,11,12]});
 expect(await performSwitchLineMode(user.client,{lineId:f.line,mode:'last_year',confirmedOverwrites:4})).toEqual({ok:false,reason:'overwrites-changed',overwrites:5});
 expect(await performSwitchLineMode(user.client,{lineId:f.line,mode:'last_year',confirmedOverwrites:5})).toEqual({ok:true});
 expect(await readLineOverwrites(user.client,f.line)).toEqual({overwrites:0,months:[]});
 for(const bad of [null,'x',42,{},crypto.randomUUID()])expect(await readLineOverwrites(user.client,bad)).toBeNull();
});

/** #123 committed SQL races. Invented fixtures only. Explicit fixture cleanup plus full public
 * snapshot restoration in afterAll, including audit rows. No HTTP, bank or Edge Function calls. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";
import { become } from "../rls/support.ts";
import { dropUsers, snapshotPublic } from "../support/real-household.ts";
import { connection, fixture, type Fixture } from "./support.ts";
let sql: Sql, restore: (()=>Promise<void>) | undefined, f: Fixture;
const users: string[] = [];
beforeAll(async()=>{sql=connection();restore=await snapshotPublic(sql);});
beforeEach(async()=>{
  f=await sql.begin(async tx=>{
    const value=await fixture(tx);
    // BU062: either contender may win; a winning Drobne INSERT needs its plan's Drobne line.
    const [d]=await tx`insert into public.budget_lines(plan_id,kind) values (${value.plan},'drobne') returning id`;
    await tx`insert into public.budget_line_months(line_id,month) select ${d!.id},m from generate_series(1,12) g(m)`;
    return value;
  });
  users.push(f.member,f.second,f.outsider);
});
afterEach(async()=>{
  if(!f) return;
  await sql`delete from public.budget_plans where year in (2091,2092,2093,2094)`;
  await sql`delete from public.categories where id in (${f.category},${f.drobneCategory},${f.freeCategory},${f.noSideCategory}) or name like 'Invented race %'`;
  await dropUsers(sql,[f.member,f.second,f.outsider]);
});
afterAll(async()=>{if(!sql)return;try{await restore?.();}finally{await dropUsers(sql,users);await sql.end({timeout:5});}});

/** Barrier held until pg_blocking_pids proves the second connection is actually waiting.
 * Fixed sleeps alone can produce a sequential test masquerading as concurrency.
 */
async function untilBlocked(pid: number) {
  const deadline = Date.now()+5000;
  while(Date.now()<deadline) {
    const [r] = await sql`select cardinality(pg_blocking_pids(${pid})) > 0 as blocked`;
    if(r!.blocked) return;
    await new Promise(resolve=>setTimeout(resolve,10));
  }
  throw new Error("The competing transaction never waited on a database lock");
}
async function race(first:(tx:TransactionSql)=>Promise<unknown>,second:(tx:TransactionSql)=>Promise<unknown>) {
  let release!:()=>void, ready!:()=>void;
  const gate = new Promise<void>(r=>release=r), started = new Promise<void>(r=>ready=r);
  const a = sql.begin(async tx=>{await tx`set local statement_timeout='8s'`; await become(tx,"authenticated",f.member); await first(tx); ready(); await gate;});
  await started;
  let pidReady!: (pid:number)=>void;
  const pidPromise = new Promise<number>(r=>pidReady=r);
  const b = sql.begin(async tx=>{await tx`set local statement_timeout='8s'`;pidReady((await tx`select pg_backend_pid() as pid`)[0]!.pid);await become(tx,"authenticated",f.second);await second(tx);});
  // Attach a rejection handler now, not after a delayed await.
  const outcome = Promise.allSettled([a,b]);
  try {await untilBlocked(await pidPromise);} finally {release();}
  return outcome;
}
function codes(results: PromiseSettledResult<unknown>[]) {
  return results.map(r=>r.status==="fulfilled" ? "committed" : String((r.reason as {code?:string}).code));
}
describe("B1 concurrent writes — actual two-session lock contention",()=>{
  for(const lineFirst of [true,false]) it(`exactly one of category line and Drobne survives (${lineFirst ? "line" : "Drobne"} first)`,async()=>{
    const line=async(tx:TransactionSql)=>{
      // BU062/I2: the member's competing line is complete before COMMIT; race assertions unchanged.
      const [l]=await tx`insert into public.budget_lines(plan_id,kind,category_id) values (${f.plan},'category',${f.freeCategory}) returning id`;
      await tx`insert into public.budget_line_months(line_id,month) select ${l!.id},m from generate_series(1,12) g(m)`;
    };
    const drobne=(tx:TransactionSql)=>tx`insert into public.budget_drobne_members values (${f.plan},${f.freeCategory})`;
    const result=await race(lineFirst?line:drobne,lineFirst?drobne:line);
    expect(codes(result)).toEqual(["committed",lineFirst?"BU004":"BU003"]);
    const [n]=await sql`select (select count(*) from public.budget_lines where plan_id=${f.plan} and category_id=${f.freeCategory})+(select count(*) from public.budget_drobne_members where plan_id=${f.plan} and category_id=${f.freeCategory}) as n`;
    expect(Number(n!.n)).toBe(1);
  },15_000);
  it("two members deleting one of two payments cannot leave an empty item",async()=>{
    const result=await race(async tx=>{await tx`delete from public.budget_item_payments where id=${f.payment}`;await tx`set constraints budget_items_need_payment immediate`;},async tx=>{await tx`delete from public.budget_item_payments where id=${f.secondPayment}`;await tx`set constraints budget_items_need_payment immediate`;});
    expect(codes(result)).toEqual(["committed","BU009"]);
    expect(await sql`select id from public.budget_item_payments where item_id=${f.item}`).toHaveLength(1);
  },15_000);
  it("two deferred payment deletions race at COMMIT itself; exactly one commits",async()=>{
    let arrived=0, release!:()=>void;
    const bothDeleted=new Promise<void>(r=>release=r);
    const result=await Promise.allSettled([f.payment,f.secondPayment].map((payment,i)=>sql.begin(async tx=>{
      await tx`set local statement_timeout='8s'`;
      await become(tx,"authenticated",i===0?f.member:f.second);
      await tx`delete from public.budget_item_payments where id=${payment}`;
      if(++arrived===2) release();
      await bothDeleted;
      // The callback returns with the constraint still deferred: postgres.js sends COMMIT.
    })));
    expect(arrived).toBe(2);
    expect(codes(result).sort()).toEqual(["BU009","committed"]);
    expect(await sql`select id from public.budget_item_payments where item_id=${f.item}`).toHaveLength(1);
  },15_000);
  it("two members adding categories simultaneously do not deadlock",async()=>{
    let arrivals=0, release!:()=>void;
    const bothInserted=new Promise<void>(r=>release=r);
    await Promise.all([f.member,f.second].map((id,i)=>sql.begin(async tx=>{
      await tx`set local statement_timeout='5s'`;await become(tx,"authenticated",id);
      await tx`select public.add_category(${`Invented race parallel ${i} ${crypto.randomUUID().slice(0,8)}`},'neutral')`;
      // Both transactions stay uncommitted until both complete the trigger; proves overlap.
      if(++arrivals===2) release();
      await bothInserted;
    })));
    expect(arrivals).toBe(2);
    const lines=await sql`select l.id from public.budget_lines l join public.categories c on c.id=l.category_id where c.name like 'Invented race parallel %'`;
    expect(lines).toHaveLength(4);
    const months=await sql`select m.line_id from public.budget_line_months m join public.budget_lines l on l.id=m.line_id join public.categories c on c.id=l.category_id where c.name like 'Invented race parallel %'`;
    expect(months).toHaveLength(48);
  },15_000);
  it("category added while an uncommitted plan exists waits then seeds that plan",async()=>{
    const name=`Invented race plan ${crypto.randomUUID().slice(0,8)}`;
    const result=await race(async tx=>{
      // BU062/I1: finish the member's new plan with sides; concurrent category still seeds its own line.
      const [p]=await tx`insert into public.budget_plans(year) values (2094) returning id`;
      await tx`insert into public.budget_category_sides(plan_id,category_id,side) select ${p!.id},id,'poza_planem' from public.categories`;
    },tx=>tx`select public.add_category(${name},'neutral')`);
    expect(codes(result)).toEqual(["committed","committed"]);
    const rows=await sql`select s.side,l.id from public.budget_plans p join public.categories c on c.name=${name} join public.budget_category_sides s on s.plan_id=p.id and s.category_id=c.id join public.budget_lines l on l.plan_id=p.id and l.category_id=c.id where p.year=2094`;
    expect(rows).toHaveLength(1); expect(rows[0]!.side).toBe("wydatki");
    expect(await sql`select month from public.budget_line_months where line_id=${rows[0]!.id}`).toHaveLength(12);
  },15_000);
  it("plan creation waits for an uncommitted category; its later category read sees it (B4b boundary)",async()=>{
    const name=`Invented race reverse ${crypto.randomUUID().slice(0,8)}`;
    const result=await race(tx=>tx`select public.add_category(${name},'neutral')`,async tx=>{
      // BU062/I1: complete the member's plan in the same transaction after the table lock wait.
      const [p]=await tx`insert into public.budget_plans(year) values (2094) returning id`;
      await tx`insert into public.budget_category_sides(plan_id,category_id,side) select ${p!.id},id,'poza_planem' from public.categories`;
      expect(await tx`select id from public.categories where name=${name}`).toHaveLength(1);
    });
    expect(codes(result)).toEqual(["committed","committed"]);
  },15_000);
  for(const refundFirst of [true,false]) it(`line refund vs disabling refunds serializes (${refundFirst ? "refund" : "disable"} first)`,async()=>{
    await sql`update public.budget_lines set refunded=true,refund_percent=50,refund_delay=0 where id=${f.line}`;
    const refund=(tx:TransactionSql)=>tx`update public.budget_line_months set refund_minor=100 where line_id=${f.line}`;
    const disable=(tx:TransactionSql)=>tx`update public.budget_lines set refunded=false,refund_percent=null,refund_delay=null where id=${f.line}`;
    const result=await race(refundFirst?refund:disable,refundFirst?disable:refund);
    expect(codes(result)).toEqual(["committed",refundFirst?"BU006":"BU005"]);
  },15_000);
  for(const refundFirst of [true,false]) it(`item refund vs inflow kind serializes (${refundFirst ? "refund" : "kind"} first)`,async()=>{
    const refund=(tx:TransactionSql)=>tx`insert into public.budget_item_refunds(item_id,month,amount_minor) values (${f.otherItem},1,10)`;
    const kind=(tx:TransactionSql)=>tx`update public.budget_items set kind='wplyw' where id=${f.otherItem}`;
    const result=await race(refundFirst?refund:kind,refundFirst?kind:refund);
    expect(codes(result)).toEqual(["committed",refundFirst?"BU008":"BU007"]);
  },15_000);
  it("AC29 owner identity repair cannot commit an item with no payment",async()=>{
    await expect(sql.begin(async tx=>{
      const id=crypto.randomUUID();
      await tx`insert into public.budget_items(id,plan_id,name,kind,category_id)
        values (${id},${f.plan},'Rekey without payment','wydatek',${f.category})`;
      // Owner identity repair is explicitly allowed. It must not erase the deferred obligation.
      await tx`update public.budget_items set id=${crypto.randomUUID()} where id=${id}`;
    })).rejects.toMatchObject({code:"BU009"});
  });
  it("AC29 no-payment commit and last-payment-delete commit fail without SET CONSTRAINTS",async()=>{
    await expect(sql.begin(async tx=>{await become(tx,"authenticated",f.member);await tx`insert into public.budget_items(plan_id,name,kind,category_id) values (${f.plan},'Commit refusal','wydatek',${f.category})`;})).rejects.toMatchObject({code:"BU009"});
    await expect(sql.begin(async tx=>{await become(tx,"authenticated",f.member);await tx`delete from public.budget_item_payments where item_id=${f.item}`;})).rejects.toMatchObject({code:"BU009"});
    expect(await sql`select id from public.budget_item_payments where item_id=${f.item}`).toHaveLength(2);
  });
});

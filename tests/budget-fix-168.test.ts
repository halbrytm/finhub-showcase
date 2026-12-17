/** #168 R1–R3. Invented data, real local aal2 sessions; snapshot/restore after this file. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { connect, dropUsers, realUser, snapshotPublic, type RealUser } from './support/real-household.ts';
import { at, bank, CUR, tx, wipe, ymd } from './budget-b4b1/support.ts';
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));
import { performSetLineRefunded, performSwitchLineMode } from '../src/lib/budget/edit.ts';

const sql = connect();
let restore: () => Promise<void>, member: RealUser, outsider: RealUser, aal1: RealUser;
let plan: string, nextPlan: string, category: string, drobneCategory: string;
let line: string, drobne: string, nextLine: string;
type Operation = 'average' | 'last_year' | 'drobne-average' | 'drobne-last_year' | 'refund';
const operations: Operation[] = ['average', 'last_year', 'drobne-average', 'drobne-last_year', 'refund'];
const now = at(10);

beforeAll(async () => {
  restore = await snapshotPublic(sql);
  member = await realUser(sql, { member: true, totp: true });
  outsider = await realUser(sql, { member: false, totp: true });
  aal1 = await realUser(sql, { member: true, totp: false });
}, 120000);
beforeEach(async () => {
  await wipe(sql);
  [category, drobneCategory] = (await sql`insert into public.categories(name)
    values ('Invented #168 category'), ('Invented #168 small expense') returning id`).map(r => r.id);
  [plan, nextPlan] = (await sql`insert into public.budget_plans(year) values (${CUR}), (${CUR + 1}) returning id`).map(r => r.id);
  for (const p of [plan, nextPlan]) {
    await sql`insert into public.budget_category_sides(plan_id,category_id,side)
      values (${p},${category},'wydatki'), (${p},${drobneCategory},'wydatki')`;
    await sql`insert into public.budget_drobne_members values (${p},${drobneCategory})`;
  }
  line = (await sql`insert into public.budget_lines(plan_id,kind,category_id)
    values (${plan},'category',${category}) returning id`)[0]!.id;
  drobne = (await sql`insert into public.budget_lines(plan_id,kind) values (${plan},'drobne') returning id`)[0]!.id;
  nextLine = (await sql`insert into public.budget_lines(plan_id,kind,category_id,refunded,refund_percent,refund_delay)
    values (${nextPlan},'category',${category},true,37,6) returning id`)[0]!.id;
  for (const id of [line, drobne, nextLine]) {
    // All columns are compared below, including currency. Include negative, zero, large and odd amounts.
    await sql`insert into public.budget_line_months(line_id,month,amount_minor,refund_minor)
      select ${id},m,case when m=1 then -12345 when m=2 then 0 when m=12 then 999999999999999 else m*10103 end,
        case when ${id}<>${nextLine} then 0 when m=3 then -707 else m*919 end from generate_series(1,12) as g(m)`;
  }
  await sql`update public.budget_line_months set refund_edited=true where line_id=${nextLine} and month=2`;
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  try { await restore?.(); }
  finally { await dropUsers(sql, [member, outsider, aal1].filter(Boolean).map(u => u.id)); await sql.end(); }
}, 120000);

const months = async (id: string) => [...await sql`select * from public.budget_line_months where line_id=${id} order by month`];
const baseline = async () => [...await sql`select * from public.budget_baseline order by id`];
const settings = async (id: string) => (await sql`select mode,refunded,refund_percent,refund_delay from public.budget_lines where id=${id}`)[0]!;
function target(op: Operation) { return op.startsWith('drobne') ? drobne : line; }
function mode(op: Operation) { return op.endsWith('last_year') ? 'last_year' : 'average'; }
async function prepare(op: Operation, edited: boolean) {
  const id = target(op);
  if (op !== 'refund') {
    await sql`update public.budget_lines set mode=${mode(op) === 'average' ? 'last_year' : 'average'} where id=${id}`;
    if (id === line) {
      await sql`update public.budget_lines set refunded=true,refund_percent=61,refund_delay=3 where id=${id}`;
      await sql`update public.budget_line_months set refund_minor=case when month=3 then -707 else month*919 end where line_id=${id}`;
    }
  }
  if (edited) await sql`update public.budget_line_months set edited=(month in (2,12)),refund_edited=(month=2) where line_id=${id}`;
}
function invoke(op: Operation, confirmed: unknown = undefined, client = member.client) {
  // Extra client fields are hostile claims: the server must ignore both variants.
  const input = { lineId: target(op), confirmedOverwrites: confirmed, previousYearEmpty: true, keepMonths: true };
  return op === 'refund'
    ? performSetLineRefunded(client, { ...input, refunded: true, percent: 43, delay: 6 }, now)
    : performSwitchLineMode(client, { ...input, mode: mode(op) }, now);
}
async function assertKept(op: Operation, confirmed: unknown) {
  const id = target(op), before = await months(id), next = await months(nextLine), frozen = await baseline();
  const members = [...await sql`select * from public.budget_drobne_members order by plan_id,category_id`];
  expect(before).toHaveLength(12);
  expect(await invoke(op, confirmed)).toEqual({ ok: true });
  expect(await months(id)).toEqual(before);
  expect(await months(nextLine)).toEqual(next);
  expect(await baseline()).toEqual(frozen);
  expect([...await sql`select * from public.budget_drobne_members order by plan_id,category_id`]).toEqual(members);
  expect(await settings(id)).toEqual(op === 'refund'
    ? { mode: 'average', refunded: true, refund_percent: 43, refund_delay: 6 }
    : { mode: mode(op), refunded: id === line, refund_percent: id === line ? 61 : null, refund_delay: id === line ? 3 : null });
}

describe('#168 R1/R3 empty Y−1: exact persisted rows, settings, Y+1 and no W4 loop', () => {
  for (const op of operations) for (const edited of [false, true]) {
    for (const confirmed of [undefined, null, 0, 3, -1, 999, 0.5, NaN, Infinity]) {
      it(`${op}; edited=${edited}; confirmed=${String(confirmed)}`, async () => {
        await prepare(op, edited);
        await assertKept(op, confirmed);
      });
    }
  }
  for (const op of operations) it(`${op}: frozen nonempty approved baseline stays byte-for-byte`, async () => {
    await prepare(op, true);
    const approved = await member.client.rpc('budget_approve', { p_plan_id: plan, p_expected_discarded: 0 });
    expect(approved.error).toBeNull();
    expect((await baseline()).length).toBeGreaterThan(0);
    await assertKept(op, undefined);
  });
  it('refund-on keeps all-zero refunds as zero, including flags', async () => {
    await sql`update public.budget_line_months set refund_minor=0,refund_edited=(month=5) where line_id=${line}`;
    await assertKept('refund', undefined);
  });
  it('rows just outside [Y−1-01-01,Y-01-01) and a Y−2 plan do not enable prefill', async () => {
    const b = await bank(sql);
    await tx(sql,b,ymd(CUR-2,12,31),120000,category);
    await tx(sql,b,ymd(CUR,1,1),240000,category);
    await sql`insert into public.budget_plans(year) values (${CUR-2})`;
    await prepare('last_year', true);
    await assertKept('last_year', 999);
  });
  it('refund-on on an already refunded line with nonzero refunds refuses without changing anything', async () => {
    await prepare('last_year',true);
    const before=await months(line), setting=await settings(line), next=await months(nextLine);
    expect(await invoke('refund',999)).toEqual({ok:false,reason:'already-refunded'});
    expect(await months(line)).toEqual(before); expect(await settings(line)).toEqual(setting);
    expect(await months(nextLine)).toEqual(next);
  });
  it('same-mode request with edited months is a successful no-op', async () => {
    await prepare('last_year', true);
    await sql`update public.budget_lines set mode='last_year' where id=${line}`;
    const before = await months(line), next = await months(nextLine), setting = await settings(line);
    expect(await invoke('last_year',999)).toEqual({ ok:true });
    expect(await months(line)).toEqual(before); expect(await months(nextLine)).toEqual(next);
    expect(await settings(line)).toEqual(setting);
  });
  it('BU051 retry uses fresh stored months and fresh flags, not the old copy', async () => {
    await prepare('last_year', true);
    const rpc = member.client.rpc.bind(member.client);
    let calls=0;
    const racing = new Proxy(member.client, { get(target, key) {
      if (key === 'rpc') return async (name: string, params: Record<string, unknown>) => {
      if(name==='budget_save_line' && calls++===0) {
        await sql`update public.budget_line_months set amount_minor=54321,edited=true,refund_minor=2468,refund_edited=true
          where line_id=${line} and month=3`;
      }
      return rpc(name,params);
      };
      const value=Reflect.get(target,key); return typeof value==='function' ? value.bind(target) : value;
    }});
    expect(await invoke('last_year',-1,racing)).toEqual({ok:true});
    expect(calls).toBe(2);
    const after = await months(line);
    expect(after[2]).toMatchObject({amount_minor:'54321',refund_minor:'2468',edited:true,refund_edited:true});
    expect((await settings(line)).mode).toBe('last_year');
  });
});

async function addDecember(op: Operation) {
  const b=await bank(sql), cat=op.startsWith('drobne') ? drobneCategory : category;
  await tx(sql,b,ymd(CUR-1,12,31),120000,cat);
  if(op==='refund') await tx(sql,b,ymd(CUR-1,12,31),24000,cat,{direction:'CRDT'});
}
async function assertPrefilled(op: Operation) {
  const after=await months(target(op));
  const average=mode(op)==='average';
  expect(after.map(m=>m.amount_minor)).toEqual(Array.from({length:12},(_,i)=>String(average ? 10000 : i===11 ? 120000 : 0)));
  expect(after.map(m=>m.refund_minor)).toEqual(Array.from({length:12},()=>String(op==='refund' ? 2000 : 0)));
  expect(after.every(m=>m.edited===false && m.refund_edited===false)).toBe(true);
}

describe('#168 R2/R3 with source data: exact arithmetic and W4 still enforced', () => {
  for(const op of operations) {
    it(`${op}: lone December transaction is not empty and prefill still runs`, async () => {
      await prepare(op,false); await addDecember(op);
      expect(await invoke(op,0)).toEqual({ok:true});
      await assertPrefilled(op);
    });
    for(const confirmed of [undefined,null,0,-1,999,0.5,NaN,Infinity]) {
      it(`${op}: client cannot skip W4 with ${String(confirmed)}`, async () => {
        await prepare(op,true); await addDecember(op);
        const before=await months(target(op)), setting=await settings(target(op)), next=await months(nextLine);
        expect(await invoke(op,confirmed)).toEqual({ok:false,reason:confirmed===undefined || confirmed===null ? 'confirm' : 'overwrites-changed',overwrites:3});
        expect(await months(target(op))).toEqual(before); expect(await settings(target(op))).toEqual(setting);
        expect(await months(nextLine)).toEqual(next);
      });
    }
    it(`${op}: correct W4 count allows prefill and resets flags`, async () => {
      await prepare(op,true); await addDecember(op);
      expect(await invoke(op,3)).toEqual({ok:true});
      await assertPrefilled(op);
    });
    it(`${op}: Y−1 plan alone (no transactions) still prefills, after W4`, async () => {
      await sql`insert into public.budget_plans(year) values (${CUR-1})`;
      await prepare(op,true);
      expect(await invoke(op)).toEqual({ok:false,reason:'confirm',overwrites:3});
      expect(await invoke(op,3)).toEqual({ok:true});
      expect((await months(target(op))).every(m=>m.amount_minor==='0' && m.refund_minor==='0' && !m.edited && !m.refund_edited)).toBe(true);
    });
  }
  for (const op of operations) for (const confirmed of [undefined,999])
    it(`${op}: a Y−1 holding only an expired HOLD has nothing to prefill from, so the months are kept; confirmed=${String(confirmed)}`, async () => {
    await prepare(op,true);
    const b=await bank(sql);
    await tx(sql,b,ymd(CUR-1,12,31),120000,op.startsWith('drobne') ? drobneCategory : category,
      {status:'HOLD',holdState:'expired'});
    const [count]=await sql`select count(*)::int as n from public.transactions
      where transaction_date_resolved>=make_date(${CUR-1},1,1) and transaction_date_resolved<make_date(${CUR},1,1)`;
    expect(count!.n).toBe(1);
    const before=await months(target(op)), setting=await settings(target(op));
    // /cto ruling 2026-10-29 (verdict round 1, F1): R1's "no transactions" means none the prefill reads —
    // an expired HOLD is no transaction anywhere in the app (not listed, not counted, not a prefill basis),
    // so a re-prefill from it would zero the line exactly as #168 did. Keep-months is the intended result.
    expect(await invoke(op,confirmed)).toEqual({ok:true});
    expect(await months(target(op))).toEqual(before); expect(await settings(target(op))).not.toEqual(setting);
  });
  it('one transaction in January at inclusive lower boundary enables prefill', async () => {
    const b=await bank(sql); await tx(sql,b,ymd(CUR-1,1,1),120000,category);
    await prepare('last_year',false);
    expect(await invoke('last_year',0)).toEqual({ok:true});
    expect((await months(line)).map(m=>m.amount_minor)).toEqual(['120000',...Array(11).fill('0')]);
  });
  it('a transaction in another category still makes Y−1 nonempty', async () => {
    const b=await bank(sql); await tx(sql,b,ymd(CUR-1,12,31),120000,drobneCategory);
    await prepare('last_year',true);
    expect(await invoke('last_year')).toEqual({ok:false,reason:'confirm',overwrites:3});
    expect(await invoke('last_year',3)).toEqual({ok:true});
    expect((await months(line)).every(m=>m.amount_minor==='0')).toBe(true);
  });
  it('RPC basis race still refuses a stale W4 confirmation', async () => {
    await prepare('last_year',true); await addDecember('last_year');
    const rpc=member.client.rpc.bind(member.client); let calls=0;
    const racing = new Proxy(member.client, { get(target, key) {
      if (key === 'rpc') return async (name: string, params: Record<string, unknown>) => {
      if(name==='budget_save_line' && calls++===0) await sql`update public.budget_line_months set edited=true where line_id=${line} and month=3`;
      return rpc(name,params);
      };
      const value=Reflect.get(target,key); return typeof value==='function' ? value.bind(target) : value;
    }});
    expect(await invoke('last_year',3,racing)).toEqual({ok:false,reason:'overwrites-changed',overwrites:4});
    expect(calls).toBe(1); expect((await settings(line)).mode).toBe('average');
    expect((await months(line))[2]!.edited).toBe(true);
  });
});

describe('#168 access boundary',()=>{
  for(const who of ['outsider','aal1'] as const) for(const op of ['last_year','refund'] as const)
    it(`${who} cannot change ${op} through the empty-year branch`,async()=>{
      await prepare(op,true); const before=await months(line), setting=await settings(line);
      expect((await invoke(op,3,who==='outsider'?outsider.client:aal1.client)).ok).toBe(false);
      expect(await months(line)).toEqual(before); expect(await settings(line)).toEqual(setting);
    });
});

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connect, DB_URL, seedBank, type Bank } from '../support/real-household.ts';
import { cat, tx, wipe } from '../budget-b4b1/support.ts';
import { become, createUser, provision } from '../rls/support.ts';
import { dropUsers } from '../support/real-household.ts';
import { planGrid } from '../../supabase/functions/_shared/budget/grid.ts';
import type { ItemKind, Plan, PlanItem, Side } from '../../supabase/functions/_shared/budget/types.ts';
import { exactSum } from '../../supabase/functions/_shared/budget/pieces.ts';

const sql = connect();
const root = process.env.OCTOBER_MUTATION_ROOT ?? process.cwd();
const script = resolve(root, 'scripts/budget-import-2026/index.ts');
const now = '2026-10-31T23:00:00Z'; // Exactly 1 November, Warsaw (UTC+1).
const dir = mkdtempSync(join(tmpdir(), 'finhub-october-test-'));
let bank: Bank;
let c: Record<string, string>;
let lines: Record<string, string>;
let plan: string;
let member: string;

function env(clock = now) {
  return { ...process.env, FINHUB_BUDGET_IMPORT_DB_URL: DB_URL, FINHUB_BUDGET_IMPORT_NOW: clock };
}
// Round 2: `--apply` takes the dry run's fingerprint. `apply` is that fingerprint (false = dry run).
function run(apply: false | string = false, clock = now, extra: string[] = []) {
  const r = spawnSync(process.execPath, [script, '--october-only', ...(apply !== false ? ['--apply', apply] : []), ...extra], {
    encoding: 'utf8', timeout: 25000, env: env(clock),
  });
  if (r.error) throw r.error;
  return { status: r.status, output: r.stdout + r.stderr };
}
/** A well-formed fingerprint no dry run produced: lets an apply reach its in-database refusals. */
const ANY_FP = '0123456789abcdef';
const MAX = BigInt(Number.MAX_SAFE_INTEGER);
function fp(output: string): string {
  const m = output.match(/Odcisk planu zapisu: ([0-9a-f]{16})/);
  expect(m, output).not.toBeNull();
  return m![1]!;
}
function dryFp(): string { const d = run(); expect(d.status, d.output).toBe(0); return fp(d.output); }
async function snapshot() {
  const tables = await sql<{ tablename: string }[]>`select tablename from pg_tables where schemaname='public'
    and (tablename like 'budget_%' or tablename like 'transaction_%' or tablename='transactions'
    or tablename='categories' or tablename='activity_log') order by tablename`;
  const out: Record<string, Record<string, unknown>[]> = {};
  for (const { tablename } of tables) out[tablename] = (await sql.unsafe(
    `select to_jsonb(t) as row from public."${tablename}" t order by to_jsonb(t)::text`)).map(r => r.row);
  return out;
}
async function makeLine(p: string, category: string | null, key: string) {
  const [l] = await sql`insert into public.budget_lines(plan_id,kind,category_id)
    values (${p},${category === null ? 'drobne' : 'category'},${category}) returning id`;
  lines[key] = l!.id;
  await sql`insert into public.budget_line_months(line_id,month,amount_minor)
    select ${l!.id}, m, 2000 from generate_series(1,12) m`;
  return l!.id as string;
}
async function seed() {
  await wipe(sql);
  bank = await seedBank(sql, 'Invented October bank');
  c = {}; lines = {};
  for (const key of ['expense','smallA','smallB','income','retired','outside','zero','own'])
    c[key] = await cat(sql, `Invented October ${key}`, { own: key === 'own' });
  const [p] = await sql`insert into public.budget_plans(year) values(2026) returning id`; plan = p!.id;
  for (const key of Object.keys(c)) {
    const side = key === 'income' ? 'przychody' : ['outside','own'].includes(key) ? 'poza_planem' : 'wydatki';
    await sql`insert into public.budget_category_sides(plan_id,category_id,side) values(${plan},${c[key]!},${side})`;
    if (!['smallA','smallB','own'].includes(key)) await makeLine(plan, c[key]!, key);
  }
  await makeLine(plan, null, 'drobne');
  for (const key of ['smallA','smallB'])
    await sql`insert into public.budget_drobne_members(plan_id,category_id) values(${plan},${c[key]!})`;
  await sql`update public.budget_line_months set amount_minor=777,edited=true where line_id=${lines.expense!} and month=10`;
  for (const [year, key] of [[2025,'prev'], [2027,'next']] as const) {
    const [q] = await sql`insert into public.budget_plans(year) values(${year}) returning id`;
    await sql`insert into public.budget_category_sides(plan_id,category_id,side) values(${q!.id},${c.expense!},'wydatki')`;
    await makeLine(q!.id, c.expense!, key);
  }
  await sql`update public.budget_line_months set amount_minor=4444 where line_id=${lines.prev!} and month=12`;
  await sql`update public.budget_lines set refunded=true,refund_percent=50,refund_delay=1 where id=${lines.expense!}`;
  await sql`update public.budget_line_months set refund_minor=case month when 1 then 2222 when 11 then 389 else 1000 end
    where line_id=${lines.expense!}`;
  await sql`update public.budget_line_months set refund_minor=17 where line_id=${lines.expense!} and month=4`;
  await sql`update public.budget_line_months set refund_minor=999,refund_edited=true where line_id=${lines.expense!} and month=12`;
  await sql`update public.budget_lines set refunded=true,refund_percent=25,refund_delay=3 where id=${lines.next!}`;
  await sql`update public.budget_line_months set refund_minor=case month when 1 then 194 else 500 end where line_id=${lines.next!}`;
  await sql`update public.budget_line_months set refund_minor=888,refund_edited=true where line_id=${lines.next!} and month=2`;
  await sql`update public.budget_line_months set refund_minor=17 where line_id=${lines.next!} and month=3`;
  await tx(sql,bank,'2026-10-01',10001,c.expense!);
  await tx(sql,bank,'2026-10-31',2001,c.expense!,{direction:'CRDT'});
  const split = await tx(sql,bank,'2026-10-10',1200,c.expense!);
  await sql`insert into public.transaction_split_parts(transaction_id,category_id,amount_minor,currency)
    values(${split},${c.smallA!},300,'PLN')`;
  await tx(sql,bank,'2026-10-11',200,c.smallA!,{direction:'CRDT'});
  await tx(sql,bank,'2026-10-12',345,c.smallB!);
  await tx(sql,bank,'2026-10-13',567,c.retired!);
  await sql`update public.categories set active=false where id=${c.retired!}`;
  await tx(sql,bank,'2026-10-14',9999,c.income!,{direction:'CRDT'});
  await tx(sql,bank,'2026-10-15',1999,c.income!);
  await tx(sql,bank,'2026-09-30',98765,c.expense!);
  await tx(sql,bank,'2026-11-01',98765,c.expense!);
  await tx(sql,bank,'2026-10-16',98765,c.expense!,{excluded:true});
  await tx(sql,bank,'2026-10-16',98765,c.own!);
  await tx(sql,bank,'2026-10-16',98765,c.outside!);
  const pin = await tx(sql,bank,'2026-10-17',555,c.expense!);
  const flag = await tx(sql,bank,'2026-10-18',666,c.expense!);
  await sql.begin(async t => {
    const [i] = await t`insert into public.budget_items(plan_id,name,kind,category_id)
      values(${plan},'Invented untouched item','wydatek',${c.expense!}) returning id`;
    await t`insert into public.budget_item_payments(item_id,month,amount_minor) values(${i!.id},11,555)`;
    await t`insert into public.budget_item_refunds(item_id,month,amount_minor) values(${i!.id},12,123)`;
    await t`insert into public.budget_pins(transaction_id,item_id) values(${pin},${i!.id})`;
  });
  await sql`insert into public.budget_one_offs(transaction_id) values(${flag})`;
}
function reportLines(s: string) { return s.split('\n').filter(l => l.startsWith('  ')); }
function expectedChanges(before: Awaited<ReturnType<typeof snapshot>>) {
  const expected = structuredClone(before);
  const amounts: Record<string, number> = { expense:8900, drobne:445, income:8000, retired:567, zero:0 };
  for (const m of expected.budget_line_months!) {
    const key = Object.keys(amounts).find(k => lines[k] === m.line_id);
    if (m.month === 10 && key) { m.amount_minor = amounts[key]; m.edited = false; }
    if (m.line_id === lines.expense && m.month === 4) m.refund_minor = 1000;
    if (m.line_id === lines.expense && m.month === 11) m.refund_minor = 4450;
    if (m.line_id === lines.next && m.month === 1) m.refund_minor = 2225;
    if (m.line_id === lines.next && m.month === 3) m.refund_minor = 500;
  }
  expected.budget_line_months!.sort((a,b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return expected;
}
function canonical(s: Awaited<ReturnType<typeof snapshot>>) {
  return Object.fromEntries(Object.entries(s).filter(([k]) => k !== 'activity_log').map(([k,v]) => [k, v.map(r=>JSON.stringify(r)).sort()]));
}
beforeAll(async () => { member=await sql.begin(async t=>{const id=await createUser(t,'october-member'); await provision(t,id);return id;}); });
beforeEach(seed);
afterEach(async () => { await wipe(sql); });
afterAll(async () => { await dropUsers(sql,[member]); await sql.end(); rmSync(dir,{recursive:true,force:true}); });

describe('October-only owner CLI acceptance', () => {
  it('dry run and apply list identical exact cells; all other tables and flags unchanged; import actor; repeat is a no-op', async () => {
    const before = await snapshot();
    const dry = run(); expect(dry.status,dry.output).toBe(0);
    expect(dry.output).toContain('nic nie zapisano');
    expect(await snapshot()).toEqual(before);
    const apply = run(fp(dry.output)); expect(apply.status,apply.output).toBe(0);
    expect(reportLines(apply.output)).toEqual(reportLines(dry.output));
    expect(dry.output).toContain('Do zapisania komórki miesięcy: 9');
    for (const value of ['89,00 zł','4,45 zł','80,00 zł','5,67 zł','44,50 zł','22,25 zł']) expect(dry.output).toContain(value);
    for (const month of ['Kwiecień 2026','Listopad 2026','Styczeń 2027','Marzec 2027']) expect(dry.output).toContain(month);
    const after = await snapshot();
    expect(canonical(after)).toEqual(canonical(expectedChanges(before)));
    const oldLogs = new Set(before.activity_log!.map(r=>r.id));
    const newLogs = after.activity_log!.filter(r=>!oldLogs.has(r.id));
    expect(newLogs.length).toBeGreaterThan(0);
    expect(newLogs.every(r=>r.source==='import' && r.actor===null)).toBe(true);
    // Round 2: the first fingerprint is stale once applied — refused, nothing written.
    const reused = run(fp(dry.output)); expect(reused.status,reused.output).toBe(1);
    expect(reused.output).toContain('Plan zmienił się od podglądu'); expect(await snapshot()).toEqual(after);
    const dry2 = run(); expect(dry2.status,dry2.output).toBe(0);
    expect(dry2.output).toContain('Do zapisania komórki miesięcy: 0');
    const second = run(fp(dry2.output)); expect(second.status,second.output).toBe(0);
    expect(second.output).toContain('Zapisane komórki miesięcy: 0');
    expect(await snapshot()).toEqual(after);
  });

  it('dry preview independently lists exact October nets, Drobne and all derived refunds including stale months',async()=>{
    const before=await snapshot(); const r=run(); expect(r.status,r.output).toBe(0);
    expect(r.output).toContain('Do zapisania komórki miesięcy: 9');
    for(const value of ['89,00 zł','4,45 zł','80,00 zł','5,67 zł','44,50 zł','22,25 zł']) expect(r.output).toContain(value);
    for(const month of ['Kwiecień 2026','Listopad 2026','Styczeń 2027','Marzec 2027']) expect(r.output).toContain(month);
    expect(r.output).toContain('poza planem, pominięte bez zmian: 1');
    expect(r.output).toContain('wycofanych kategorii ze zmienionym październikiem: 1');
    expect(await snapshot()).toEqual(before);
  });
  it('hand-edited October cells are listed separately FIRST, before computed October cells', () => {
    const r=run(); expect(r.status,r.output).toBe(0);
    expect(r.output.indexOf('Ręcznie wpisane komórki października')).toBeLessThan(r.output.indexOf('Październik, Wydatki'));
  });

  it.each(['2026-10-31T22:59:59.999Z','2026-10-31T23:59:59+01:00'])('refuses before Warsaw midnight: %s', async clock => {
    const before=await snapshot(); const r=run(ANY_FP,clock);
    expect(r.status,r.output).toBe(1); expect(r.output).toContain('jeszcze trwa'); expect(await snapshot()).toEqual(before);
  });
  it.each(['bad','2026-11-01','2026-11-01T01:00:00'])('refuses invalid or zoneless clock: %s', async clock => {
    const before=await snapshot(); const r=run(ANY_FP,clock);
    expect(r.status,r.output).toBe(1); expect(r.output).toContain('ISO-8601'); expect(await snapshot()).toEqual(before);
  });
  it('refuses an approved plan without any writes', async () => {
    await approve(); const before=await snapshot();
    const dry=run(); expect(dry.status,dry.output).toBe(1); expect(dry.output).toContain('zatwierdzony');
    const r=run(ANY_FP);
    expect(r.status,r.output).toBe(1); expect(r.output).toContain('zatwierdzony'); expect(await snapshot()).toEqual(before);
  });
  it('refuses missing plan and never re-imports or accepts an input file', async () => {
    await wipe(sql); const before=await snapshot();
    const r=run(ANY_FP); expect(r.status,r.output).toBe(1); expect(r.output).toContain('Brak planu');
    const withFile=run(ANY_FP,now,['--file','tests/budget-b6/fixture.tsv']);
    expect(withFile.status,withFile.output).toBe(1); expect(withFile.output).toContain('nie przyjmuje --file');
    expect(await snapshot()).toEqual(before);
  });
  it('mixed counted October currencies refuse atomically; non-October currencies do not affect October', async () => {
    await tx(sql,bank,'2026-09-02',111,c.expense!,{currency:'EUR'});
    expect(run().status).toBe(0);
    await tx(sql,bank,'2026-10-02',111,c.expense!,{currency:'EUR'});
    const before=await snapshot(); const r=run(ANY_FP);
    expect(r.status,r.output).toBe(1); expect(r.output).toContain('inna niż PLN'); expect(await snapshot()).toEqual(before);
  });
  it('late write failure rolls back every earlier cell and its activity log', async () => {
    await tx(sql,bank,'2026-10-02',600000000000000,c.zero!);
    await tx(sql,bank,'2026-10-03',600000000000000,c.zero!);
    // Round 2: the dry run must pass (so the failure is genuinely at the write) and give the fingerprint.
    const f=dryFp();
    const before=await snapshot(); const r=run(f);
    expect(r.status,r.output).toBe(1); expect(await snapshot()).toEqual(before);
  });
  it('member October edit between dry run and apply must refuse and roll back, rather than silently replacing the preview', async () => {
    const dry=run(); expect(dry.status,dry.output).toBe(0);
    await memberGridEdit();
    const before=await snapshot(); const r=run(fp(dry.output));
    expect(r.status,r.output).toBe(1);
    expect(r.output).toContain('Plan zmienił się od podglądu'); expect(await snapshot()).toEqual(before);
  });
  it('approval committed while apply is starting refuses with no October writes', async () => {
    await paused('plan',async () => { await approve(); });
  }, 30000);
  it('stored October row edited after apply reads it triggers stored-row guard and rolls back ALL cells', async () => {
    await paused('write',async () => {
      await sql.begin(async t=>{ await become(t,'authenticated',member); await t`update public.budget_line_months set amount_minor=12345,edited=true where line_id=${lines.expense!} and month=10`; });
    },'Plan zmienił się w trakcie');
  }, 30000);
  it('reports names and amounts only to stdout, creating no repository file', () => {
    // Round 2: inventory taken before the dry run too — it prints the same report.
    const before=files(); const f=dryFp(); expect(files()).toEqual(before);
    const r=run(f); expect(r.status,r.output).toBe(0);
    expect(r.output).toContain('Invented October expense'); expect(r.output).toContain('89,00 zł');
    expect(files()).toEqual(before);
    const source=readFileSync(script,'utf8'); expect(source).not.toMatch(/writeFile|appendFile|createWriteStream/);
  });
  it('original import independently exposes the same aggregate money bound across two individually safe lines',async()=>{
    await wipe(sql); bank=await seedBank(sql,'Iskra Bank');
    for(const key of ['A','B']) {
      const category=await cat(sql,`Invented bound ${key}`);
      for(let m=1;m<=10;m++) await tx(sql,bank,`2026-${String(m).padStart(2,'0')}-02`,450000000000000,category);
    }
    const r=spawnSync(process.execPath,[script,'--file',resolve('tests/budget-b6/fixture.tsv'),'--apply'],{env:env(),encoding:'utf8',timeout:25000});
    expect(r.status,r.stdout+r.stderr).toBe(0);
    const [sumRow]=await sql`select sum(abs(amount_minor)+abs(refund_minor))::text total from public.budget_line_months`;
    const total=sumRow!.total;
    console.log(`ORIGINAL IMPORT total=${total}; limit=${Number.MAX_SAFE_INTEGER}; exit=${r.status}`);
    expect(BigInt(total)).toBeGreaterThan(BigInt(Number.MAX_SAFE_INTEGER));
    const values=await sql`select amount_minor::text n from public.budget_line_months`;
    expect(()=>exactSum(values.map(v=>Number(v.n)))).toThrow(/safe integer/);
    await assertGridUnreadable();
    // Round 2 characterization: October mode over such a plan refuses (cannot repair it), nothing written.
    const before=await snapshot(); const oct=run();
    console.log(`ORIGINAL IMPORT then October dry run: exit=${oct.status}`);
    expect(oct.status,oct.output).toBe(1); expect(oct.output).toContain('przekroczyłaby');
    expect(await snapshot()).toEqual(before);
  });
  it('money bound: October cannot commit a plan total greater than MAX_SAFE_INTEGER', async () => {
    // One line: ten months just below its 15-digit cell bound; old total remains safely readable.
    await sql`update public.budget_line_months set amount_minor=850000000000000,refund_minor=0 where line_id=${lines.zero!} and month<>10 and month<>12`;
    await tx(sql,bank,'2026-10-03',900719925474099,c.zero!);
    const [oldRow] = await sql`select sum(abs(m.amount_minor)+abs(m.refund_minor))::text total from public.budget_line_months m join public.budget_lines l on l.id=m.line_id where l.plan_id=${plan}`;
    const old=oldRow!.total;
    expect(BigInt(old)).toBeLessThanOrEqual(BigInt(Number.MAX_SAFE_INTEGER));
    const before=await snapshot();
    // Round 2: the bound is checked in the dry run too, so it gives no fingerprint; an apply with
    // any fingerprint must refuse as well. Both: nothing written.
    const dry=run(); expect(dry.status,dry.output).toBe(1);
    expect(dry.output).toContain(`suma kwot planu 2026 przekroczyłaby ${Number.MAX_SAFE_INTEGER}`);
    expect(dry.output).not.toContain('Odcisk planu zapisu');
    const r=run(ANY_FP);
    const [newRow] = await sql`select sum(abs(m.amount_minor)+abs(m.refund_minor))::text total from public.budget_line_months m join public.budget_lines l on l.id=m.line_id where l.plan_id=${plan}`;
    const total=newRow!.total;
    console.log(`MONEY old=${old}; exit=${r.status}; new=${total}; limit=${Number.MAX_SAFE_INTEGER}`);
    if(r.status===0) {
      const values=await sql`select m.amount_minor::text n from public.budget_line_months m join public.budget_lines l on l.id=m.line_id where l.plan_id=${plan}`;
      expect(()=>exactSum(values.map(v=>Number(v.n)))).toThrow(/safe integer/);
    await assertGridUnreadable();
    }
    expect(r.status,r.output).toBe(1); expect(await snapshot()).toEqual(before);
  });
});

async function approve() {
  await sql.begin(async t=>{ await become(t,'authenticated',member); await t`select public.budget_approve(${plan},0)`; });
}
async function paused(point: string, change: () => Promise<void>, message='zatwierdzony') {
  const ready=join(dir,`ready-${crypto.randomUUID()}`), release=ready+'-release';
  const f=dryFp(); // Round 2: apply names the dry run's fingerprint.
  const child=spawn(process.execPath,[script,'--october-only','--apply',f],{env:{...env(),NODE_OPTIONS:`--import=${resolve('tests/budget-b6-october/probe.mjs')}`,OCTOBER_PAUSE:point,OCTOBER_READY:ready,OCTOBER_RELEASE:release}});
  let output=''; child.stdout.on('data',b=>{output+=b}); child.stderr.on('data',b=>{output+=b});
  const done=new Promise<number|null>((res,rej)=>{child.on('error',rej); child.on('close',res)});
  try {
    for(let i=0;i<500&&!existsSync(ready);i++) await new Promise(r=>setTimeout(r,10));
    expect(existsSync(ready),'child reached observed real SQL pause').toBe(true);
    await change(); const before=await snapshot(); writeFileSync(release,'go');
    const status=await done; expect(status,output).toBe(1); expect(output).toContain(message); expect(await snapshot()).toEqual(before);
  } finally { writeFileSync(release,'go'); await done; }
}
function files() {
  const out:string[]=[];
  for(const d of ['scripts/budget-import-2026','supabase/functions/_shared/budget','tests/budget-b6-october'])
    for(const f of readdirSync(d)) out.push(`${d}/${f}`);
  return out.sort();
}

async function memberGridEdit() {
  const ms=await sql`select amount_minor::float8 as "amountMinor",refund_minor::float8 as "refundMinor",edited,refund_edited as "refundEdited" from public.budget_line_months where line_id=${lines.zero!} order by month`;
  const basis={line:{mode:'average',refund:null,months:ms},previous:null,next:null};
  const months=structuredClone(ms); months[9]={...months[9]!,amountMinor:12345,edited:true};
  const payload={basis,line:{mode:'average',refund:null,months}};
  await sql.begin(async t=>{await become(t,'authenticated',member);await t`select public.budget_save_line(${lines.zero!},${t.json(payload)})`;});
}

async function assertGridUnreadable() {
  const [p]=await sql`select id,year from public.budget_plans where year=2026`;
  const sides=await sql`select category_id,side from public.budget_category_sides where plan_id=${p!.id}`;
  const ls=await sql`select id,kind,category_id from public.budget_lines where plan_id=${p!.id}`;
  const ms=await sql`select line_id,month,amount_minor::text a,refund_minor::text r from public.budget_line_months order by month`;
  const members=await sql`select category_id from public.budget_drobne_members where plan_id=${p!.id}`;
  const cats=await sql`select id,active from public.categories`;
  const plan:Plan={year:p!.year,sides:new Map(sides.map(s=>[s.category_id,s.side as Side])),
    lines:ls.map(l=>({kind:l.kind as 'category'|'drobne',categoryId:l.category_id,
      months:ms.filter(m=>m.line_id===l.id).map(m=>({amountMinor:Number(m.a),refundMinor:Number(m.r)}))})),
    drobneMembers:members.map(m=>m.category_id),items:[],categories:cats.map(c=>({id:c.id,active:c.active}))};
  expect(()=>planGrid(plan)).toThrow(/safe integer/);
}

// ======================================================================================
// Round 2 (cff1d25): fingerprint, money bound before writing, post-write lock re-check.
// Expectations come from §7, the confirmed readings, and I12's own SQL (20261027130000 §6);
// october.ts is read for names only.
// ======================================================================================

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** I12's total of the plan of `year`, as check_budget_plan_total sums it (the database's rule). */
async function i12Total(year: number): Promise<bigint> {
  const [r] = await sql`select (
      coalesce((select sum(abs(m.amount_minor)+abs(m.refund_minor)) from public.budget_line_months m
        join public.budget_lines l on l.id=m.line_id join public.budget_plans p on p.id=l.plan_id where p.year=${year}),0)
    + coalesce((select sum(pay.amount_minor) from public.budget_item_payments pay
        join public.budget_items i on i.id=pay.item_id join public.budget_plans p on p.id=i.plan_id where p.year=${year}),0)
    + coalesce((select sum(r.amount_minor) from public.budget_item_refunds r
        join public.budget_items i on i.id=r.item_id join public.budget_plans p on p.id=i.plan_id where p.year=${year}),0)
    + coalesce((select sum(r.amount_minor) from public.budget_item_refunds r
        join public.budget_items i on i.id=r.item_id join public.budget_plans p on p.id=i.plan_id
        where p.year=${year - 1} and r.year_offset=1),0))::text as t`;
  return BigInt(r!.t);
}

/** Σ(|amount|+|refund|) change over the plan of `year`'s months, from the independently specified
 * expected cells (`expectedChanges`). */
function expectedDelta(before: Awaited<ReturnType<typeof snapshot>>, year: number): bigint {
  const planIds = new Set(before.budget_plans!.filter(p => p.year === year).map(p => p.id));
  const lineIds = new Set(before.budget_lines!.filter(l => planIds.has(l.plan_id)).map(l => l.id));
  const weight = (rows: Record<string, unknown>[]) => rows.filter(m => lineIds.has(m.line_id))
    .reduce((s, m) => s + BigInt(Math.abs(m.amount_minor as number)) + BigInt(Math.abs(m.refund_minor as number)), 0n);
  return weight(expectedChanges(before).budget_line_months!) - weight(before.budget_line_months!);
}

const CELL = 999999999999999n;
/** An invented item in the plan of `planYear` carrying `amount` grosze in payments (or year-offset-1
 * refunds), split into rows within the cell bound. Written as postgres: I12 does not fire. */
async function filler(planYear: number, amount: bigint, o: { suggestion?: boolean; refunds?: boolean } = {}) {
  // One transaction: an item needs at least one payment by commit (BU009). A refund filler sits in
  // the previous year's plan, whose own 1-grosz payment does not count in the checked year's total.
  return sql.begin(async t => {
    const [p] = await t`select id from public.budget_plans where year=${planYear}`;
    const [i] = await t`insert into public.budget_items(plan_id,name,kind,category_id,suggestion)
      values(${p!.id},'Invented bound filler','wydatek',${c.expense!},${o.suggestion ?? false}) returning id`;
    if (o.refunds) await t`insert into public.budget_item_payments(item_id,month,amount_minor) values(${i!.id},1,1)`;
    let left = amount, k = 0;
    while (left > 0n) {
      const part = left > CELL ? CELL : left; left -= part; const month = (k++ % 12) + 1;
      if (o.refunds) await t`insert into public.budget_item_refunds(item_id,month,amount_minor,year_offset)
        values(${i!.id},${month},${part.toString()},1)`;
      else await t`insert into public.budget_item_payments(item_id,month,amount_minor) values(${i!.id},${month},${part.toString()})`;
    }
    return i!.id as string;
  });
}

/** The stored plan of `year`, read whole as the planning screen reads it (items included). */
async function storedPlan(year: number): Promise<Plan> {
  const items = async (y: number): Promise<PlanItem[]> => {
    const is = await sql`select i.id,i.kind,i.category_id,i.suggestion from public.budget_items i
      join public.budget_plans p on p.id=i.plan_id where p.year=${y} order by i.id`;
    const out: PlanItem[] = [];
    for (const i of is) {
      const pays = await sql`select month, amount_minor::text a from public.budget_item_payments where item_id=${i.id}`;
      const refs = await sql`select month, amount_minor::text a, year_offset from public.budget_item_refunds where item_id=${i.id}`;
      out.push({ id: i.id, kind: i.kind as ItemKind, categoryId: i.category_id, suggestion: i.suggestion,
        payments: pays.map(x => ({ month: x.month, amountMinor: Number(x.a) })),
        refunds: refs.map(x => ({ month: x.month, amountMinor: Number(x.a), yearOffset: x.year_offset as 0 | 1 })) });
    }
    return out;
  };
  const [p] = await sql`select id from public.budget_plans where year=${year}`;
  const sides = await sql`select category_id,side from public.budget_category_sides where plan_id=${p!.id}`;
  const ls = await sql`select id,kind,category_id from public.budget_lines where plan_id=${p!.id} order by kind='category', category_id`;
  const ms = await sql`select m.line_id,m.month,m.amount_minor::text a,m.refund_minor::text r from public.budget_line_months m
    join public.budget_lines l on l.id=m.line_id where l.plan_id=${p!.id} order by m.month`;
  const members = await sql`select category_id from public.budget_drobne_members where plan_id=${p!.id}`;
  const cats = await sql`select id,active from public.categories`;
  return { year, sides: new Map(sides.map(s => [s.category_id, s.side as Side])),
    lines: ls.map(l => ({ kind: l.kind as 'category' | 'drobne', categoryId: l.category_id,
      months: ms.filter(m => m.line_id === l.id).map(m => ({ amountMinor: Number(m.a), refundMinor: Number(m.r) })) })),
    drobneMembers: members.map(m => m.category_id), items: await items(year), previousPlanItems: await items(year - 1),
    categories: cats.map(x => ({ id: x.id, active: x.active })) };
}

/** Apply with `f`, paused (probe-round2.mjs) just before the first query matching `re` [with `param`]. */
function startApply(f: string, re: string, param?: string) {
  const ready = join(dir, `r2-${crypto.randomUUID()}`), release = ready + '-release';
  const child = spawn(process.execPath, [script, '--october-only', '--apply', f], { env: { ...env(),
    NODE_OPTIONS: `--import=${resolve('tests/budget-b6-october/probe-round2.mjs')}`, OCTOBER_PAUSE_RE: re,
    ...(param !== undefined ? { OCTOBER_PAUSE_PARAM: param } : {}), OCTOBER_READY: ready, OCTOBER_RELEASE: release } });
  let output = ''; child.stdout.on('data', b => { output += b; }); child.stderr.on('data', b => { output += b; });
  const done = new Promise<{ status: number | null; output: string }>((res, rej) => {
    child.on('error', rej); child.on('close', s => res({ status: s, output }));
  });
  return { done,
    async reached() { for (let i = 0; i < 1000 && !existsSync(ready); i++) await sleep(10); return existsSync(ready); },
    go() { writeFileSync(release, 'go'); } };
}
type Tracked = { settled: boolean; error?: { code?: string; message?: string } };
function track(p: Promise<unknown>): Tracked {
  const s: Tracked = { settled: false };
  p.then(() => { s.settled = true; }, e => { s.settled = true; s.error = e; });
  return s;
}
const WRITE = 'update public\\.budget_line_months as m';
const LOCK = 'pg_advisory_xact_lock';

/** The nine cells §7 + AC17–AC19 make the dry run list for the seed (`expectedChanges`). */
const CELLS: [string, number][] = [['expense',10],['drobne',10],['income',10],['retired',10],['zero',10],
  ['expense',4],['expense',11],['next',1],['next',3]];

describe('Round 2: the dry run is the basis (fingerprint)', () => {
  it('is 16 hex digits, stable across two dry runs of an unchanged plan, and printed with the apply command', () => {
    const a = run(), b = run();
    expect(a.status, a.output).toBe(0); expect(b.status, b.output).toBe(0);
    expect(fp(a.output)).toMatch(/^[0-9a-f]{16}$/);
    expect(fp(b.output)).toBe(fp(a.output));
    expect(a.output).toContain(`--october-only --apply ${fp(a.output)}`);
  });

  it('changes when any field of any listed cell\'s stored state changes, and returns when it is restored', async () => {
    const base = dryFp();
    const fields = ['amount_minor', 'edited', 'refund_minor', 'refund_edited'] as const;
    const tried: string[] = [], unstorable: string[] = [];
    for (const [key, month] of CELLS) for (const field of fields) {
      const [row] = await sql`select amount_minor::text a, edited, refund_minor::text r, refund_edited
        from public.budget_line_months where line_id=${lines[key]!} and month=${month}`;
      const set = field === 'amount_minor' ? sql`amount_minor = amount_minor + 1`
        : field === 'refund_minor' ? sql`refund_minor = refund_minor + 1`
        : field === 'edited' ? sql`edited = not edited` : sql`refund_edited = not refund_edited`;
      try { await sql`update public.budget_line_months set ${set} where line_id=${lines[key]!} and month=${month}`; }
      catch { unstorable.push(`${key}/${month}/${field}`); continue; }
      tried.push(`${key}/${month}/${field}`);
      const d = run();
      expect(d.status, `${key}/${month}/${field}: ${d.output}`).toBe(0);
      expect(fp(d.output), `${key}/${month}/${field}`).not.toBe(base);
      await sql`update public.budget_line_months set amount_minor=${row!.a}, edited=${row!.edited},
        refund_minor=${row!.r}, refund_edited=${row!.refund_edited} where line_id=${lines[key]!} and month=${month}`;
    }
    console.log(`FINGERPRINT per-cell: ${tried.length} changes tried, all differed; unstorable: ${unstorable.join(', ') || 'none'}`);
    expect(tried.length).toBeGreaterThanOrEqual(30);
    expect(dryFp()).toBe(base);
  }, 120000);

  it('a hand-edited October re-typed between runs changes the fingerprint even though its new value is the same', async () => {
    const f = dryFp();
    await sql.begin(async t => { await become(t, 'authenticated', member);
      await t`update public.budget_line_months set amount_minor=778 where line_id=${lines.expense!} and month=10`; });
    const before = await snapshot(); const r = run(f);
    expect(r.status, r.output).toBe(1); expect(r.output).toContain('Plan zmienił się od podglądu');
    expect(await snapshot()).toEqual(before);
  });

  it('a new October transaction between runs (base net moves) refuses the old fingerprint, nothing written', async () => {
    const f = dryFp();
    await tx(sql, bank, '2026-10-20', 1, c.income!, { direction: 'CRDT' });
    const before = await snapshot(); const r = run(f);
    expect(r.status, r.output).toBe(1); expect(r.output).toContain('Plan zmienił się od podglądu');
    expect(await snapshot()).toEqual(before);
  });

  it('a fingerprint from another plan (2026 re-seeded with identical invented content) is refused, nothing written', async () => {
    const f = dryFp();
    await seed(); // Same invented data, new ids.
    const before = await snapshot(); const r = run(f);
    expect(r.status, r.output).toBe(1); expect(r.output).toContain('Plan zmienił się od podglądu');
    expect(await snapshot()).toEqual(before);
  });

  it('a fingerprint taken against a since-replaced 2027 plan is refused, nothing written', async () => {
    const f = dryFp();
    const [old] = await sql`select l.refunded, l.refund_percent, l.refund_delay from public.budget_lines l where l.id=${lines.next!}`;
    const months = await sql`select month, amount_minor, edited, refund_minor, refund_edited from public.budget_line_months
      where line_id=${lines.next!} order by month`;
    await sql`delete from public.budget_plans where year=2027`;
    const [q] = await sql`insert into public.budget_plans(year) values(2027) returning id`;
    await sql`insert into public.budget_category_sides(plan_id,category_id,side) values(${q!.id},${c.expense!},'wydatki')`;
    const [l] = await sql`insert into public.budget_lines(plan_id,kind,category_id,refunded,refund_percent,refund_delay)
      values(${q!.id},'category',${c.expense!},${old!.refunded},${old!.refund_percent},${old!.refund_delay}) returning id`;
    for (const mo of months) await sql`insert into public.budget_line_months(line_id,month,amount_minor,edited,refund_minor,refund_edited)
      values(${l!.id},${mo.month},${mo.amount_minor},${mo.edited},${mo.refund_minor},${mo.refund_edited})`;
    const before = await snapshot(); const r = run(f);
    expect(r.status, r.output).toBe(1); expect(r.output).toContain('Plan zmienił się od podglądu');
    expect(await snapshot()).toEqual(before);
  });

  it('a well-formed fingerprint no dry run printed is refused, nothing written', async () => {
    const before = await snapshot(); const r = run(ANY_FP);
    expect(r.status, r.output).toBe(1); expect(r.output).toContain('Plan zmienił się od podglądu');
    expect(await snapshot()).toEqual(before);
  });

  it.each([
    ['missing value', ['--october-only', '--apply'], 'wymaga odcisku'],
    ['value is the next flag', ['--apply', '--october-only'], 'wymaga odcisku'],
    ['upper case', ['--october-only', '--apply', '0123456789ABCDEF'], 'Nieprawidłowy odcisk'],
    ['15 digits', ['--october-only', '--apply', '0123456789abcde'], 'Nieprawidłowy odcisk'],
    ['17 digits', ['--october-only', '--apply', '0123456789abcdef0'], 'Nieprawidłowy odcisk'],
    ['non-hex', ['--october-only', '--apply', '0123456789abcdeg'], 'Nieprawidłowy odcisk'],
    ['--apply twice', ['--october-only', '--apply', '0123456789abcdef', '--apply', '0123456789abcdef'], 'Nieprawidłowe argumenty'],
    ['import --apply with a value', ['--file', 'tests/budget-b6/fixture.tsv', '--apply', '0123456789abcdef'], 'Nieprawidłowe argumenty'],
  ])('malformed apply (%s) refuses before connecting', async (_name, argv, message) => {
    const before = await snapshot();
    // An unreachable URL: a connection attempt would surface as a different error.
    const r = spawnSync(process.execPath, [script, ...argv], { encoding: 'utf8', timeout: 25000,
      env: { ...env(), FINHUB_BUDGET_IMPORT_DB_URL: 'postgresql://nobody:none@127.0.0.1:1/none' } });
    expect(r.status, r.stdout + r.stderr).toBe(1); expect(r.stdout + r.stderr).toContain(message);
    expect(await snapshot()).toEqual(before);
  });

  it('a member edit of a cell that is neither listed nor an input keeps the fingerprint; apply keeps that edit', async () => {
    const f = dryFp();
    await sql.begin(async t => { await become(t, 'authenticated', member);
      await t`update public.budget_line_months set amount_minor=2001,edited=true where line_id=${lines.zero!} and month=2`; });
    const before = await snapshot(); const r = run(f);
    expect(r.status, r.output).toBe(0);
    expect(canonical(await snapshot())).toEqual(canonical(expectedChanges(before)));
  });
});

describe('Round 2: money bound (I12 does not fire for postgres)', () => {
  it.each([
    [2026, 'payments', 0n], [2026, 'payments', 1n], [2026, 'suggestion', 1n], [2026, 'previous-year refunds', 0n],
    [2026, 'previous-year refunds', 1n], [2027, 'payments', 0n], [2027, 'payments', 1n],
  ] as const)('plan %i at MAX with %s filler, over by %s: exactly MAX applies and stays readable, MAX+1 refuses with nothing written',
    async (year, kind, over) => {
      const delta = expectedDelta(await snapshot(), year);
      const need = MAX + over - (await i12Total(year)) - delta;
      expect(need > 0n).toBe(true);
      await filler(kind === 'previous-year refunds' ? year - 1 : year, need,
        { suggestion: kind === 'suggestion', refunds: kind === 'previous-year refunds' });
      const before = await snapshot();
      const dry = run();
      if (over === 0n) {
        expect(dry.status, dry.output).toBe(0);
        const r = run(fp(dry.output)); expect(r.status, r.output).toBe(0);
        expect(await i12Total(year)).toBe(MAX);
        const stored = await storedPlan(year);
        expect(() => planGrid(stored)).not.toThrow();
        expect(canonical(await snapshot())).toEqual(canonical(expectedChanges(before)));
      } else {
        expect(dry.status, dry.output).toBe(1);
        expect(dry.output).toContain(`suma kwot planu ${year} przekroczyłaby ${Number.MAX_SAFE_INTEGER}`);
        expect(dry.output).not.toContain('Odcisk planu zapisu');
        expect(await snapshot()).toEqual(before);
      }
    }, 30000);

  it('apply path: fingerprint taken at MAX, a member raise of 1 grosz in between, apply refuses on the bound with nothing written', async () => {
    const delta = expectedDelta(await snapshot(), 2026);
    const item = await filler(2026, MAX - (await i12Total(2026)) - delta);
    const f = dryFp();
    // A real member write: I12 fires for it and lets it through (October not yet raised).
    await sql.begin(async t => { await become(t, 'authenticated', member);
      await t`insert into public.budget_item_payments(item_id,month,amount_minor) values(${item},1,1)`; });
    const before = await snapshot(); const r = run(f);
    expect(r.status, r.output).toBe(1);
    expect(r.output).toContain(`suma kwot planu 2026 przekroczyłaby ${Number.MAX_SAFE_INTEGER}`);
    expect(await snapshot()).toEqual(before);
    expect(await i12Total(2026)).toBeLessThanOrEqual(MAX);
  });
});

describe('Round 2: post-write advisory-lock re-check against concurrent member writes', () => {
  let m: ReturnType<typeof connect>;
  beforeEach(() => { m = connect(); });
  afterEach(async () => { await m.end(); });
  const memberPayment = (item: string, amount: number) => m.begin(async t => {
    await become(t, 'authenticated', member);
    await t`insert into public.budget_item_payments(item_id,month,amount_minor) values(${item},1,${amount})`;
  });
  async function atMax() {
    const delta = expectedDelta(await snapshot(), 2026);
    return filler(2026, MAX - (await i12Total(2026)) - delta);
  }

  it('member raise committed after the pre-check, before the write: the re-check refuses, nothing of the run written', async () => {
    const item = await atMax(); const f = dryFp();
    const a = startApply(f, WRITE);
    try {
      expect(await a.reached(), 'paused before the write').toBe(true);
      const raise = track(memberPayment(item, 1));
      for (let i = 0; i < 300 && !raise.settled; i++) await sleep(10);
      console.log(`C-A member settled before release: ${raise.settled}; error: ${raise.error?.code ?? 'none'}`);
      expect(raise.settled, 'member write did not block on the paused run').toBe(true);
      expect(raise.error).toBeUndefined();
      const before = await snapshot();
      a.go(); const r = await a.done;
      expect(r.status, r.output).toBe(1);
      expect(r.output).toContain(`suma kwot planu 2026 przekroczyłaby ${Number.MAX_SAFE_INTEGER}`);
      expect(await snapshot()).toEqual(before);
      expect(await i12Total(2026)).toBeLessThanOrEqual(MAX);
    } finally { a.go(); await a.done; }
  }, 30000);

  it('member raise committing while the run holds the 2026 advisory lock queues on it, then I12 refuses the member; no deadlock', async () => {
    const item = await atMax(); const f = dryFp();
    const a = startApply(f, LOCK, '2027'); // 2026's lock taken, 2027's next.
    try {
      expect(await a.reached(), 'paused between the two advisory locks').toBe(true);
      const raise = track(memberPayment(item, 1));
      await sleep(500);
      const waits = await sql`select wait_event_type, wait_event from pg_stat_activity
        where wait_event_type='Lock' and pid <> pg_backend_pid()`;
      console.log(`C-B member settled before release: ${raise.settled}; waits: ${JSON.stringify(waits)}`);
      expect(raise.settled).toBe(false);
      expect(waits.map(w => w.wait_event)).toContain('advisory');
      a.go(); const r = await a.done;
      expect(r.status, r.output).toBe(0);
      for (let i = 0; i < 500 && !raise.settled; i++) await sleep(10);
      expect(raise.settled, 'member finished').toBe(true);
      console.log(`C-B member outcome: ${raise.error?.code ?? 'committed'}`);
      expect(raise.error?.code).toBe('BU062');
      expect(await i12Total(2026)).toBe(MAX);
    } finally { a.go(); await a.done; }
  }, 30000);

  it('member holding a row lock on a listed cell: apply waits, member commits, apply refuses, member edit kept; no deadlock', async () => {
    const f = dryFp();
    let release!: () => void; const gate = new Promise<void>(r => { release = r; });
    const memberTx = track(m.begin(async t => {
      await become(t, 'authenticated', member);
      await t`update public.budget_line_months set amount_minor=12345,edited=true where line_id=${lines.expense!} and month=10`;
      await gate;
    }));
    await sleep(200);
    const child = spawn(process.execPath, [script, '--october-only', '--apply', f], { env: env() });
    let output = ''; child.stdout.on('data', b => { output += b; }); child.stderr.on('data', b => { output += b; });
    const done = new Promise<number | null>(res => child.on('close', res));
    try {
      let waiting: Record<string, unknown>[] = [];
      for (let i = 0; i < 300 && waiting.length === 0; i++) {
        await sleep(20);
        waiting = await sql`select wait_event from pg_stat_activity where wait_event_type='Lock' and pid <> pg_backend_pid()`;
      }
      console.log(`C-C apply waiting on: ${JSON.stringify(waiting)}`);
      expect(waiting.length, 'apply blocked on the member').toBeGreaterThan(0);
      release();
      const status = await done;
      for (let i = 0; i < 300 && !memberTx.settled; i++) await sleep(10);
      expect(memberTx.error).toBeUndefined();
      console.log(`C-C apply exit ${status}; refusal: ${output.match(/Plan zmienił się [^.—]*/)?.[0] ?? output.trim().slice(0, 120)}`);
      expect(status, output).toBe(1);
      expect(output).toMatch(/Plan zmienił się (w trakcie|od podglądu)/);
      const [row] = await sql`select amount_minor::int a, edited from public.budget_line_months where line_id=${lines.expense!} and month=10`;
      expect(row).toEqual({ a: 12345, edited: true });
      const [z] = await sql`select amount_minor::int a from public.budget_line_months where line_id=${lines.zero!} and month=10`;
      expect(z!.a).toBe(2000); // No other cell of the run was written.
    } finally { release(); await done; }
  }, 30000);

  it('member grid save of a listed line while the run holds its locks waits and settles after commit; no deadlock', async () => {
    const f = dryFp();
    const a = startApply(f, LOCK, '2027');
    try {
      expect(await a.reached()).toBe(true);
      const save = track((async () => {
        const ms = await m`select amount_minor::float8 as "amountMinor",refund_minor::float8 as "refundMinor",edited,refund_edited as "refundEdited"
          from public.budget_line_months where line_id=${lines.zero!} order by month`;
        const months = structuredClone(ms); months[1] = { ...months[1]!, amountMinor: 3333, edited: true };
        const payload = { basis: { line: { mode: 'average', refund: null, months: ms }, previous: null, next: null },
          line: { mode: 'average', refund: null, months } };
        await m.begin(async t => { await become(t, 'authenticated', member);
          await t`select public.budget_save_line(${lines.zero!},${t.json(payload)})`; });
      })());
      await sleep(500);
      console.log(`C-D member save settled before release: ${save.settled}`);
      a.go(); const r = await a.done;
      expect(r.status, r.output).toBe(0);
      for (let i = 0; i < 500 && !save.settled; i++) await sleep(10);
      expect(save.settled).toBe(true);
      console.log(`C-D member save outcome: ${save.error ? `${save.error.code} ${save.error.message}` : 'committed'}`);
      expect(save.error?.code).not.toBe('40P01');
      const [z] = await sql`select amount_minor::int a from public.budget_line_months where line_id=${lines.zero!} and month=10`;
      expect(z!.a).toBe(0); // The run's October stays, whatever the member's save did.
    } finally { a.go(); await a.done; }
  }, 30000);

  it('approval requested after apply has locked the plan waits for the run; no deadlock; October applied while still a draft', async () => {
    const f = dryFp();
    const a = startApply(f, WRITE);
    try {
      expect(await a.reached()).toBe(true);
      const appr = track(m.begin(async t => { await become(t, 'authenticated', member); await t`select public.budget_approve(${plan},0)`; }));
      await sleep(500);
      console.log(`C-E approval settled before release: ${appr.settled}`);
      expect(appr.settled).toBe(false);
      a.go(); const r = await a.done;
      expect(r.status, r.output).toBe(0);
      for (let i = 0; i < 500 && !appr.settled; i++) await sleep(10);
      expect(appr.settled).toBe(true);
      console.log(`C-E approval outcome: ${appr.error ? `${appr.error.code} ${appr.error.message}` : 'approved'}`);
      expect(appr.error?.code).not.toBe('40P01');
      const [e] = await sql`select amount_minor::int a, edited from public.budget_line_months where line_id=${lines.expense!} and month=10`;
      expect(e).toEqual({ a: 8900, edited: false });
    } finally { a.go(); await a.done; }
  }, 30000);
});

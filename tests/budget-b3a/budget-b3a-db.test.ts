/** Expectations from spec §5 AC9/13/31–34/42 and binding §11, not implementation outputs. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";
import { attempt, become, becomeOwner, inRolledBackTransaction } from "../rls/support.ts";
import { dropUsers, snapshotPublic, seedBank, category } from "../support/real-household.ts";
import { connection, seed, row, pin, flag, member, split, tables, type Fixture } from "./support.ts";
let sql: Sql, f: Fixture, restore: (() => Promise<void>) | undefined;
beforeAll(async () => { sql = connection(); restore = await snapshotPublic(sql); f = await seed(sql); });
afterAll(async () => {
  try { await restore?.(); } finally { if (f) await dropUsers(sql,[f.member,f.second,f.outsider]); await sql?.end({timeout:5}); }
});
const run = (fn: (tx: TransactionSql) => Promise<unknown>) => inRolledBackTransaction(sql,fn);
async function refused(tx: TransactionSql, fn: (sp: TransactionSql) => Promise<unknown>, code: string) {
  const result = await attempt(tx, async sp => { await fn(sp); return []; });
  expect(result, `expected ${code}`).toMatchObject({refused:true,code});
}
async function state(tx: TransactionSql, id: string) {
  return { pins: await tx`select * from public.budget_pins where transaction_id=${id} order by part nulls first`,
    flags: await tx`select * from public.budget_one_offs where transaction_id=${id} order by part nulls first` };
}

describe("B3a AC9 SQL access and trust boundary", () => {
  it("lists pg_policies: both tables have only member+aal2 SELECT INSERT DELETE; RPCs are invokers", () => run(async tx => {
    const policies = await tx`select tablename,cmd,qual,with_check from pg_policies where schemaname='public'
      and tablename in ('budget_pins','budget_one_offs') order by tablename,cmd`;
    expect(policies).toHaveLength(6);
    for (const t of tables) {
      expect(policies.filter(p=>p.tablename===t).map(p=>p.cmd).sort()).toEqual(['DELETE','INSERT','SELECT']);
      for (const p of policies.filter(p=>p.tablename===t)) expect(p.qual ?? p.with_check).toContain('is_household_member()');
    }
    const funcs = await tx`select proname,prosecdef from pg_proc join pg_namespace n on n.oid=pronamespace
      where n.nspname='public' and proname in ('budget_pin','budget_unpin','budget_flag','budget_unflag','budget_pin_bulk')`;
    expect(funcs).toHaveLength(5); expect(funcs.every(p=>!p.prosecdef)).toBe(true);
  }));
  it("no member column UPDATE grants exist on either table", () => run(async tx => {
    const writable=await tx`select table_name,column_name from information_schema.columns
      where table_schema='public' and table_name in ('budget_pins','budget_one_offs')
      and has_column_privilege('authenticated',format('%I.%I',table_schema,table_name),column_name,'UPDATE')`;
    expect(writable).toEqual([]);
  }));
  for(const marker of [false,true]) for(const table of tables) it(`owner ${table} with marker=${marker}: all direct verbs`, () => run(async tx => {
    const id=await row(tx,f), moved=await row(tx,f);
    await tx`select set_config('finhub.pair_hold',${marker?id:''},true)`;
    const inserted=await tx.unsafe(`insert into public.${table}(transaction_id${table==='budget_pins'?',item_id':''})
      values ($1${table==='budget_pins'?',$2':''}) returning id`, table==='budget_pins'?[id,f.item]:[id]);
    expect(await tx.unsafe(`select * from public.${table} where transaction_id=$1`,[id])).toHaveLength(1);
    await tx`select set_config('finhub.pair_hold',${marker?moved:''},true)`;
    await tx.unsafe(`update public.${table} set transaction_id=$1 where id=$2`,[moved,inserted[0]!.id]);
    expect(await tx.unsafe(`select * from public.${table} where transaction_id=$1`,[moved])).toHaveLength(1);
    await tx.unsafe(`delete from public.${table} where id=$1`,[inserted[0]!.id]);
    expect(await tx.unsafe(`select * from public.${table} where id=$1`,[inserted[0]!.id])).toHaveLength(0);
  }));
  for (const who of ['anon','member','aal1','outsider','service_role'] as const) for (const table of tables) {
    it(`${who} direct SQL ${table}: SELECT INSERT UPDATE DELETE and marker`, () => run(async tx => {
      const id = await row(tx,f), other = await row(tx,f);
      await member(tx,f);
      if(table==='budget_pins') await pin(tx,id,f.item); else await flag(tx,id);
      await becomeOwner(tx);
      const role = who==='anon' ? 'anon' : who==='service_role' ? 'service_role' : 'authenticated';
      await become(tx,role,who==='anon' ? null : who==='outsider' ? f.outsider : f.member,who==='aal1'?'aal1':'aal2');
      await tx`select set_config('finhub.pair_hold',${other},true)`;
      const read = await attempt(tx,sp=>sp.unsafe(`select * from public.${table} where transaction_id=$1`,[id]));
      if(who==='anon') expect(read).toMatchObject({refused:true,code:'42501'});
      else expect(read.rowCount).toBe(who==='member'||who==='service_role'?1:0);
      const stamp = table==='budget_pins'?'pinned':'flagged';
      const insert = (sp: TransactionSql) => sp.unsafe(`insert into public.${table}
        (transaction_id,${table==='budget_pins'?'item_id,':''}${stamp}_by,${stamp}_at)
        values ($1,${table==='budget_pins'?'$2,':''}$${table==='budget_pins'?3:2},'2000-01-01') returning *`,
        table==='budget_pins'?[other,f.item,f.outsider]:[other,f.outsider]);
      const created = await attempt(tx,insert);
      if(who==='member') {
        expect(created.refused,created.message??'').toBe(false);
        expect(created.rows[0]![`${stamp}_by`]).toBe(f.member);
        expect(new Date(created.rows[0]![`${stamp}_at`] as string).getTime()).toBeGreaterThan(Date.now()-60_000);
      } else expect(created).toMatchObject({refused:true,code:'42501'});
      await refused(tx,sp=>sp.unsafe(`update public.${table} set ${stamp}_by=$1 where transaction_id=$2`,[f.outsider,id]),'42501');
      const deleted = await attempt(tx,sp=>sp.unsafe(`delete from public.${table} where transaction_id=$1 returning *`,[id]));
      if(who==='anon'||who==='service_role') expect(deleted).toMatchObject({refused:true,code:'42501'});
      else expect(deleted.rowCount).toBe(who==='member'?1:0);
    }));
  }
  for(const who of ['anon','member','aal1','outsider','service_role','owner','owner-marker'] as const) {
    it(`${who}: all five RPC access gates`, () => run(async tx => {
      const id=await row(tx,f);
      if(who==='owner-marker') await tx`select set_config('finhub.pair_hold',${id},true)`;
      if(who!=='owner' && who!=='owner-marker') await become(tx,who==='anon'?'anon':who==='service_role'?'service_role':'authenticated',
        who==='anon'?null:who==='outsider'?f.outsider:f.member,who==='aal1'?'aal1':'aal2');
      const calls = [
        (sp:TransactionSql)=>pin(sp,id,f.item),
        (sp:TransactionSql)=>sp`select public.budget_unpin(${id},null)`,
        (sp:TransactionSql)=>flag(sp,id),
        (sp:TransactionSql)=>sp`select public.budget_unflag(${id},null)`,
        (sp:TransactionSql)=>sp`select public.budget_pin_bulk(array[${id}]::uuid[],${f.item})`,
      ];
      for(const call of calls) {
        const r=await attempt(tx,call);
        if(who==='member') expect(r.refused,r.message??'').toBe(false);
        else expect(r).toMatchObject({refused:true,code:'42501'});
      }
    }));
  }
});

describe("B3a AC13/32/33 piece writes", () => {
  it("recategorising a pinned unsplit transaction retains the same pin, even outside the plan", () => run(async tx => {
    const id=await row(tx,f); await member(tx,f); await pin(tx,id,f.item);
    const before=await state(tx,id);
    await tx`update public.transactions set category_id=${f.noSideCategory} where id=${id}`;
    expect(await state(tx,id)).toEqual(before);
  }));
  it("moves a pin; repeat is idempotent; pin clears flag; pinned piece refuses flag", () => run(async tx => {
    const id=await row(tx,f); await member(tx,f); await flag(tx,id); await pin(tx,id,f.item);
    expect((await state(tx,id)).flags).toHaveLength(0);
    await refused(tx,sp=>flag(sp,id),'BU012');
    await pin(tx,id,f.otherItem);
    const before=await state(tx,id), logs=await tx`select count(*) from public.activity_log`;
    expect(before.pins).toHaveLength(1); expect(before.pins[0]!.item_id).toBe(f.otherItem);
    await pin(tx,id,f.otherItem); expect(await state(tx,id)).toEqual(before);
    expect(await tx`select count(*) from public.activity_log`).toEqual(logs);
  }));
  it("unsplit, pending hold, cash, split remainder and part are individually pinnable/flaggable", () => run(async tx => {
    const ids=[await row(tx,f),await row(tx,f,{status:'HOLD'}),await row(tx,f)];
    const cash=(await tx`insert into public.transactions(origin,transaction_date,transaction_date_resolved,status,amount_minor,currency,direction,category_id,category_source,merchant_display)
      values ('manual','2091-12-31','2091-12-31','BOOK',500,'PLN','CRDT',${f.category},'manual','Invented cash') returning id`)[0]!.id as string;
    await member(tx,f); await split(tx,f,ids[2]!);
    for(const id of [...ids,cash]) { await flag(tx,id); await pin(tx,id,f.item); }
    await flag(tx,ids[2]!,f.drobneCategory); await pin(tx,ids[2]!,f.otherItem,f.drobneCategory);
    expect((await state(tx,ids[2]!)).pins).toHaveLength(2);
  }));
});

describe("B3a AC34 one guard for direct inserts and RPCs, owner marker", () => {
  const cases=['uncategorised','excluded','own','paired','hidden-paired','expired','outside','missing-side','missing-part','missing-transaction','no-year-plan'] as const;
  for(const kind of cases) it(`refuses ${kind} for pins and flags on direct SQL and RPCs`, () => run(async tx => {
    let id=await row(tx,f, kind==='uncategorised'?{categoryId:null}:kind==='excluded'?{excluded:true}:
      kind==='hidden-paired'?{status:'HOLD',holdState:'paired'}:kind==='expired'?{status:'HOLD',holdState:'expired'}:
      kind==='missing-side'?{categoryId:f.noSideCategory}:kind==='no-year-plan'?{date:'2090-12-31'}:{});
    let part: string|null=null;
    const codes: Record<typeof cases[number],string>={uncategorised:'BU013',excluded:'BU014',own:'BU014',paired:'BU014','hidden-paired':'BU010',expired:'BU010',outside:'BU017','missing-side':'BU016','missing-part':'BU011','missing-transaction':'BU010','no-year-plan':'BU015'};
    if(kind==='own') {
      const own=await category(tx as unknown as Sql,'Invented own '+crypto.randomUUID(),{own:true});
      await tx`update public.transactions set category_id=${own} where id=${id}`;
    }
    if(kind==='outside') await tx`update public.budget_category_sides set side='poza_planem' where plan_id=${f.plan} and category_id=${f.category}`;
    if(kind==='missing-part') part=f.drobneCategory;
    if(kind==='missing-transaction') id=crypto.randomUUID();
    if(kind==='paired') {
      await tx`update public.pairing_settings set window_days=5`;
      const otherBank=await seedBank(tx as unknown as Sql,'Invented other bank');
      const credit=await row(tx,{...f,bank:otherBank},{direction:'CRDT'});
      const pair=(await tx`insert into public.transaction_pairs(debit_id,credit_id,evidence,formed_by) values (${id},${credit},'manual',${f.member}) returning id`)[0]!.id;
      await tx`insert into public.transaction_pair_members(transaction_id,pair_id) values (${id},${pair}),(${credit},${pair})`;
    }
    // postgres without marker must receive all domain checks too.
    for(const owner of [true,false]) {
      if(!owner) await member(tx,f);
      await tx`select set_config('finhub.pair_hold',${owner?'':id},true)`;
      const code=codes[kind];
      if(kind!=='no-year-plan') {
        await refused(tx,sp=>sp`insert into public.budget_pins(transaction_id,part,item_id) values (${id},${part},${f.item})`,code);
        if(!owner) await refused(tx,sp=>pin(sp,id,f.item,part),code);
      }
      await refused(tx,sp=>sp`insert into public.budget_one_offs(transaction_id,part) values (${id},${part})`,code);
      if(!owner) await refused(tx,sp=>flag(sp,id,part),code);
    }
    expect((await state(tx,id)).pins).toHaveLength(0); expect((await state(tx,id)).flags).toHaveLength(0);
  }));
  it("calendar year side wins on 31 Dec / 1 Jan; missing piece-year plan falls back only for pins", () => run(async tx => {
    await tx`update public.budget_category_sides set side='poza_planem' where plan_id=${f.otherPlan} and category_id=${f.category}`;
    const dec=await row(tx,f), jan=await row(tx,f,{date:'2092-01-01'}), older=await row(tx,f,{date:'2090-12-31'});
    await member(tx,f);
    await pin(tx,dec,f.otherItem); // item's year side must not override December's side
    await refused(tx,sp=>pin(sp,jan,f.item),'BU017'); await refused(tx,sp=>flag(sp,jan),'BU017');
    await pin(tx,older,f.item);
    await tx`select public.budget_unpin(${older},null)`; await refused(tx,sp=>flag(sp,older),'BU015');
    await refused(tx,sp=>pin(sp,older,f.otherItem),'BU017');
  }));
  it("part category determines eligibility independently of the remainder; missing year-side never falls back", () => run(async tx => {
    const id=await row(tx,f); await member(tx,f); await split(tx,f,id);
    await tx`update public.budget_category_sides set side='poza_planem' where plan_id=${f.plan} and category_id=${f.category}`;
    await refused(tx,sp=>pin(sp,id,f.item),'BU017');
    await flag(tx,id,f.drobneCategory); await pin(tx,id,f.otherItem,f.drobneCategory);
    await tx`select public.budget_unpin(${id},${f.drobneCategory})`;
    // BU055: remove Drobne membership before re-siding; part eligibility assertions stay unchanged.
    await tx`delete from public.budget_drobne_members where plan_id=${f.plan} and category_id=${f.drobneCategory}`;
    await tx`update public.budget_category_sides set side='poza_planem' where plan_id=${f.plan} and category_id=${f.drobneCategory}`;
    await refused(tx,sp=>pin(sp,id,f.item,f.drobneCategory),'BU017'); await refused(tx,sp=>flag(sp,id,f.drobneCategory),'BU017');
    await tx`delete from public.budget_category_sides where plan_id=${f.plan} and category_id=${f.drobneCategory}`;
    await refused(tx,sp=>pin(sp,id,f.otherItem,f.drobneCategory),'BU016');
  }));
  it("bad/suggestion item rejected, and member marker cannot bypass suggestion refusal", () => run(async tx => {
    const id=await row(tx,f); await member(tx,f); await tx`select set_config('finhub.pair_hold',${id},true)`;
    for(const [item,code] of [[f.suggestion,'BU018'],[crypto.randomUUID(),'BU019']]) {
      await refused(tx,sp=>pin(sp,id,item!),'BU018'===code?'BU018':'BU019');
      await refused(tx,sp=>sp`insert into public.budget_pins(transaction_id,item_id) values (${id},${item!})`,code!);
    }
  }));
  it("owner + matching marker bypasses category/outside/side/suggestion only, never existence or other-table exclusion", () => run(async tx => {
    for(const opts of [{categoryId:null},{excluded:true},{categoryId:f.noSideCategory}]) {
      const id=await row(tx,f,opts); await tx`select set_config('finhub.pair_hold',${id},true)`;
      await tx`insert into public.budget_pins(transaction_id,item_id) values (${id},${f.suggestion})`;
      await refused(tx,sp=>sp`insert into public.budget_one_offs(transaction_id) values (${id})`,'BU012');
      await tx`delete from public.budget_pins where transaction_id=${id}`;
      await tx`insert into public.budget_one_offs(transaction_id) values (${id})`;
      await refused(tx,sp=>sp`insert into public.budget_pins(transaction_id,item_id) values (${id},${f.item})`,'BU012');
    }
    const hidden=await row(tx,f,{status:'HOLD',holdState:'expired'});
    for(const [id,part,code] of [[crypto.randomUUID(),null,'BU010'],[hidden,null,'BU010'],[await row(tx,f),f.drobneCategory,'BU011']] as const) {
      await tx`select set_config('finhub.pair_hold',${id},true)`;
      for(const table of tables) await refused(tx,sp=>sp.unsafe(`insert into public.${table}(transaction_id,part${table==='budget_pins'?',item_id':''}) values ($1,$2${table==='budget_pins'?',$3':''})`,table==='budget_pins'?[id,part,f.item]:[id,part]),code);
    }
  }));
  it("owner matching marker bypasses poza-planem and own-transfer checks; wrong marker does not", () => run(async tx => {
    const own=await category(tx as unknown as Sql,'Invented own marker '+crypto.randomUUID(),{own:true});
    const outside=await row(tx,f),ownId=await row(tx,f,{categoryId:own});
    await tx`update public.budget_category_sides set side='poza_planem' where plan_id=${f.plan} and category_id=${f.category}`;
    for(const [id,code] of [[outside,'BU017'],[ownId,'BU014']]) {
      await tx`select set_config('finhub.pair_hold',${crypto.randomUUID()},true)`;
      await refused(tx,sp=>sp`insert into public.budget_one_offs(transaction_id) values (${id!})`,code!);
      await tx`select set_config('finhub.pair_hold',${id!},true)`;
      await tx`insert into public.budget_one_offs(transaction_id) values (${id!})`;
      await tx`delete from public.budget_one_offs where transaction_id=${id!}`;
      await tx`insert into public.budget_pins(transaction_id,item_id) values (${id!},${f.suggestion})`;
    }
  }));
  it("owner key UPDATE still runs guard and field changes are logged", () => run(async tx => {
    const id=await row(tx,f), invalid=await row(tx,f,{excluded:true}); await member(tx,f); await pin(tx,id,f.item);
    const p=(await state(tx,id)).pins[0]!; await becomeOwner(tx);
    await refused(tx,sp=>sp`update public.budget_pins set transaction_id=${invalid} where id=${p.id}`,'BU014');
    await tx`update public.budget_pins set item_id=${f.otherItem} where id=${p.id}`;
    expect(await tx`select field,old_value,new_value from public.activity_log where entity_id=${p.id} and action='update'`).toEqual([
      {field:'item_id',old_value:f.item,new_value:f.otherItem}]);
  }));
});

describe("B3a AC31 bulk", () => {
  it("pins each distinct unsplit eligible row; skips split, hidden, invalid and unknown; skipped old state and logs survive", () => run(async tx => {
    const valid=await row(tx,f), hold=await row(tx,f,{status:'HOLD'}), splitId=await row(tx,f), old=await row(tx,f), flagged=await row(tx,f), hidden=await row(tx,f,{status:'HOLD',holdState:'expired'});
    await member(tx,f); await split(tx,f,splitId); await pin(tx,splitId,f.item); await pin(tx,old,f.item); await flag(tx,flagged); await flag(tx,valid);
    await tx`update public.transactions set excluded_from_totals=true where id in (${old},${flagged})`;
    const before=await state(tx,old), beforeFlag=await state(tx,flagged), beforeSplit=await state(tx,splitId);
    const logs=await tx`select * from public.activity_log where entity in ('budget_pin','budget_one_off') and
      (new_value->>'transaction_id' in (${old},${flagged},${splitId}) or old_value->>'transaction_id' in (${old},${flagged},${splitId})) order by id`;
    const ids=[valid,valid,hold,splitId,old,flagged,hidden,crypto.randomUUID()];
    const [r]=await tx`select public.budget_pin_bulk(${ids}::uuid[],${f.otherItem}) as result`;
    expect(r!.result).toEqual({pinned:2,skipped:5});
    for(const id of [valid,hold]) { expect((await state(tx,id)).pins[0]!.item_id).toBe(f.otherItem); expect((await state(tx,id)).flags).toHaveLength(0); }
    expect(await state(tx,old)).toEqual(before); expect(await state(tx,flagged)).toEqual(beforeFlag); expect(await state(tx,splitId)).toEqual(beforeSplit);
    expect(await tx`select * from public.activity_log where entity in ('budget_pin','budget_one_off') and
      (new_value->>'transaction_id' in (${old},${flagged},${splitId}) or old_value->>'transaction_id' in (${old},${flagged},${splitId})) order by id`).toEqual(logs);
  }));
  it("empty/duplicate arrays and item errors, including empty selection", () => run(async tx => {
    const id=await row(tx,f); await member(tx,f);
    expect((await tx`select public.budget_pin_bulk('{}'::uuid[],${f.item}) as r`)[0]!.r).toEqual({pinned:0,skipped:0});
    expect((await tx`select public.budget_pin_bulk(array[${id},${id}]::uuid[],${f.item}) as r`)[0]!.r).toEqual({pinned:1,skipped:0});
    for(const ids of [[],[id]]) for(const [item,code] of [[crypto.randomUUID(),'BU019'],[f.suggestion,'BU018']])
      await refused(tx,sp=>sp`select public.budget_pin_bulk(${ids}::uuid[],${item!})`,code!);
  }));
});

describe("B3a AC42 audit and cascades", () => {
  it("member deletes flags and cash transactions cascade pins/flags, actor and time logged", () => run(async tx => {
    const ids:string[]=[];
    for(let i=0;i<3;i++) ids.push((await tx`insert into public.transactions(origin,transaction_date,transaction_date_resolved,status,amount_minor,currency,direction,category_id,category_source,merchant_display)
      values ('manual','2091-12-31','2091-12-31','BOOK',500,'PLN','DBIT',${f.category},'manual','Invented cascade cash') returning id`)[0]!.id);
    await member(tx,f); await pin(tx,ids[0]!,f.item); await flag(tx,ids[1]!); await flag(tx,ids[2]!);
    await tx`select public.budget_unflag(${ids[2]!},null)`;
    await tx`delete from public.transactions where id in (${ids[0]!},${ids[1]!})`;
    for(const id of ids) {
      expect((await state(tx,id)).pins).toEqual([]); expect((await state(tx,id)).flags).toEqual([]);
      const logs=await tx`select * from public.activity_log where entity in ('budget_pin','budget_one_off') and old_value->>'transaction_id'=${id}`;
      expect(logs).toHaveLength(1); expect(logs[0]!.actor).toBe(f.member); expect(logs[0]!.action).toBe('delete');
      expect(new Date(logs[0]!.at).getTime()).toBeGreaterThan(Date.now()-60_000);
    }
  }));
  it("insert/delete logs carry actor, time, whole row; transaction and item cascades log deletions", () => run(async tx => {
    const a=await row(tx,f), b=await row(tx,f), c=await row(tx,f); await member(tx,f);
    await pin(tx,a,f.item); await flag(tx,b); await pin(tx,c,f.otherItem);
    const p=(await state(tx,a)).pins[0]!, off=(await state(tx,b)).flags[0]!, cascade=(await state(tx,c)).pins[0]!;
    await tx`select public.budget_unpin(${a},null)`;
    await tx`delete from public.budget_items where id=${f.otherItem}`;
    // Bank deletion is an owner operation, with actor claims preserved for the cascade.
    await tx.unsafe('reset role'); await tx`delete from public.transactions where id=${b}`;
    for(const [entity,r] of [['budget_pin',p],['budget_one_off',off],['budget_pin',cascade]] as const) {
      const logs=await tx`select * from public.activity_log where entity=${entity} and entity_id=${r.id} order by id`;
      expect(logs.map(l=>l.action).sort()).toEqual(['delete','insert']);
      for(const l of logs) { expect(l.actor).toBe(f.member); expect(new Date(l.at).getTime()).toBeGreaterThan(Date.now()-60_000); }
      expect(logs.find(l=>l.action==='insert')!.new_value).toMatchObject({id:r.id,transaction_id:r.transaction_id});
      expect(logs.find(l=>l.action==='delete')!.old_value).toMatchObject({id:r.id,transaction_id:r.transaction_id});
    }
  }));
});

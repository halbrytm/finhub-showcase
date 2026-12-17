import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Sql } from 'postgres';
import { connection, fixture, row, linked, carry, pairLogs, become, becomeOwner, attempt, inRolledBackTransaction } from './support.ts';
// CZĘŚCI 3.4 (migration 20261109200600) revoked save_split and the member's split_save_requests insert: a member splits
// through save_czesci (tests/czesci-ui/split-seed.ts); the split here is a fixture, not the subject.
import { saveSplitAsMember } from "../czesci-ui/split-seed.ts";
let sql: Sql;
beforeAll(() => { sql=connection(); });
afterAll(async () => { await sql.end({timeout:5}); });

for (const enabled of [true,false]) for (const direction of ['DBIT','CRDT'] as const) for (const partnerHold of [false,true]) {
  it(`AC45/29/41/42 move: carry=${enabled}, direction=${direction}, partnerHold=${partnerHold}`, async () => {
    await inRolledBackTransaction(sql, async tx => {
      const f=await fixture(tx);
      const h=await linked(tx,f,{holdDirection:direction,partnerHold,category:true});
      await becomeOwner(tx);
      await tx`update private.carry_settings set carry=${enabled}`;
      const booked=await row(tx,f,{direction,day:'2026-10-20'}); // outside original pair window, deliberately
      const original=await tx`select id,evidence,formed_by,formed_at from transaction_pairs where id=${h.pair}`;
      await carry(tx,h.hold,booked);
      await becomeOwner(tx);
      expect(await tx`select id,evidence,formed_by,formed_at from transaction_pairs where id=${h.pair}`).toEqual(original);
      expect(await tx`select transaction_id from transaction_pair_members where pair_id=${h.pair} order by transaction_id`)
        .toEqual([booked,h.partner].sort().map(transaction_id=>({transaction_id})));
      expect(await tx`select debit_id,credit_id from transaction_pairs where id=${h.pair}`).toEqual([
        {debit_id:direction==='DBIT'?booked:h.partner,credit_id:direction==='CRDT'?booked:h.partner}]);
      expect(await tx`select category_id,category_source,excluded_from_totals from transactions where id=${booked}`)
        .toMatchObject([{category_id:f.categoryId,category_source:'pair',excluded_from_totals:false}]);
      expect((await pairLogs(tx,[booked,h.partner])).slice(-2)).toEqual([
        {entity_id:booked,actor:null,source:'hold',old_value:null,new_value:h.partner},
        {entity_id:h.partner,actor:null,source:'hold',old_value:h.hold,new_value:booked}]);
      expect(await tx`select transaction_id from transaction_pair_breaks where transaction_id in (${h.hold},${booked},${h.partner})`).toEqual([]);
      if(!enabled) expect(await tx`select source from activity_log where entity_id=${booked} and field='category_id'`).toEqual([{source:'pair'}]);
      await tx`set constraints all immediate`;
      await carry(tx,h.hold,booked); // idempotent
      await becomeOwner(tx);
      expect((await pairLogs(tx,[booked,h.partner])).slice(-2)).toHaveLength(2);
    });
  });
}

for (const bad of ['amount','currency','direction','split','paired','partner-amount'] as const) {
  it(`AC46 system removal, not Rozłącz: ${bad}`,async()=>{
    await inRolledBackTransaction(sql,async tx=>{
      const f=await fixture(tx), h=await linked(tx,f,{category:true}); await becomeOwner(tx);
      await tx`update private.carry_settings set carry=false`;
      const b=await row(tx,f,{amount:bad==='amount'?12346:12345,currency:bad==='currency'?'EUR':'PLN',
        direction:bad==='direction'?'CRDT':'DBIT',category:bad==='split'?f.categoryId:null});
      if(bad==='split') {
        await become(tx,'authenticated',f.memberId);
        await saveSplitAsMember(tx, b, f.categoryId, [{categoryId:(await tx`insert into categories(name) values (${crypto.randomUUID()}) returning id`)[0]!.id,amountMinor:100}]);
        await becomeOwner(tx);
      }
      let otherPair: string|null=null;
      if(bad==='paired') {
        const other=await row(tx,f,{account:f.b,direction:'CRDT'});
        await become(tx,'authenticated',f.memberId);
        otherPair=(await tx`select public.link_own_transfer_pair(${b},${other}) as id`)[0]!.id;
        await becomeOwner(tx);
      }
      if(bad==='partner-amount') await tx`update transactions set amount_minor=12346 where id=${h.partner}`;
      await carry(tx,h.hold,b); await becomeOwner(tx);
      expect(await tx`select id from transaction_pairs where id=${h.pair}`).toEqual([]);
      if(otherPair) expect(await tx`select id from transaction_pairs where id=${otherPair}`).toHaveLength(1);
      expect(await tx`select transaction_id from transaction_pair_breaks where transaction_id in (${h.hold},${h.partner},${b})`).toEqual([]);
      expect(await tx`select category_id,category_source from transactions where id=${h.hold}`)
        .toEqual([{category_id:f.categoryId,category_source:'pair'}]);
      expect((await pairLogs(tx,[h.hold,h.partner])).slice(-2)).toEqual(expect.arrayContaining([
        {entity_id:h.hold,actor:null,source:'hold',old_value:h.partner,new_value:null},
        {entity_id:h.partner,actor:null,source:'hold',old_value:h.hold,new_value:null}]));
      await tx`set constraints all immediate`;
    });
  });
}

it('AC32 security: member spoofing finhub.pair_removal still records break and clears carried category',async()=>{
  await inRolledBackTransaction(sql,async tx=>{
    const f=await fixture(tx), h=await linked(tx,f,{category:true});
    await tx`select set_config('finhub.pair_removal',${h.pair},true),set_config('finhub.source','hold',true)`;
    await tx`delete from transaction_pairs where id=${h.pair}`;
    expect(await tx`select transaction_id,broken_by from transaction_pair_breaks where transaction_id in (${h.hold},${h.partner})`)
      .toEqual(expect.arrayContaining([{transaction_id:h.hold,broken_by:f.memberId},{transaction_id:h.partner,broken_by:f.memberId}]));
    expect(await tx`select category_id from transactions where id=${h.hold}`).toEqual([{category_id:null}]);
    expect((await pairLogs(tx,[h.hold,h.partner])).slice(-2).map(r=>[r.actor,r.source,r.new_value]))
      .toEqual([[f.memberId,'manual',null],[f.memberId,'manual',null]]);
  });
});

for(const carryOn of [true,false]) for(const collision of [true,false]) {
  it(`AC48 break mark follows booking, carry=${carryOn}, target mark=${collision}`,async()=>{
    await inRolledBackTransaction(sql,async tx=>{
      const f=await fixture(tx),h=await linked(tx,f,{category:true});
      await tx`select public.break_own_transfer_pair(${h.hold})`;
      const before=await tx`select broken_at,broken_by from transaction_pair_breaks where transaction_id=${h.hold}`;
      await becomeOwner(tx); await tx`update private.carry_settings set carry=${carryOn}`;
      const b=await row(tx,f);
      if(collision) await tx`insert into transaction_pair_breaks(transaction_id,broken_by) values(${b},${f.second})`;
      await carry(tx,h.hold,b); await becomeOwner(tx);
      expect(await tx`select transaction_id from transaction_pair_breaks where transaction_id=${h.hold}`).toEqual([]);
      expect(await tx`select broken_by from transaction_pair_breaks where transaction_id=${b}`)
        .toEqual([{broken_by:collision?f.second:before[0]!.broken_by}]);
      await become(tx,'service_role',null);
      expect((await tx`select public.apply_own_transfer_pairs(${tx.json([{debitId:b,creditId:h.partner,evidence:'number'}])}) as n`)[0]!.n).toBe(0);
    });
  });
}

for(const age of [6,7,8]) {
  it(`AC47 expired window age ${age}: strict boundary; marks-only count and app log`,async()=>{
    await inRolledBackTransaction(sql,async tx=>{
      const f=await fixture(tx),h=await linked(tx,f,{category:true}); await becomeOwner(tx);
      const cutoff='2026-10-08';
      await tx`update transactions set transaction_date_resolved=${`2026-10-${15-age <10?'0':''}${15-age}`},hold_state='expired' where id=${h.hold}`;
      await become(tx,'service_role',null);
      expect((await tx`select public.budget_drop_stale_hold_marks(${cutoff}::date) as n`)[0]!.n).toBe(0);
      await becomeOwner(tx);
      expect(await tx`select id from transaction_pairs where id=${h.pair}`).toHaveLength(age>7?0:1);
      expect(await tx`select transaction_id from transaction_pair_breaks where transaction_id in (${h.hold},${h.partner})`).toEqual([]);
      const logs=await pairLogs(tx,[h.hold,h.partner]);
      expect(logs).toHaveLength(age>7?4:2);
      if(age>7) expect(logs.slice(-2).map(r=>[r.actor,r.source,r.new_value])).toEqual([[null,'app',null],[null,'app',null]]);
      else {
        const b=await row(tx,f);
        await carry(tx,h.hold,b); await becomeOwner(tx);
        expect(await tx`select transaction_id from transaction_pair_members where transaction_id=${b}`).toHaveLength(1);
      }
    });
  });
}

for(const change of ['same','amount','currency','book-same','book-amount','expired-amount'] as const) {
  it(`AC25/43 hold fetch update: ${change}`,async()=>{
    await inRolledBackTransaction(sql,async tx=>{
      const f=await fixture(tx),h=await linked(tx,f,{category:true}); await becomeOwner(tx);
      if(change==='expired-amount') await tx`update transactions set hold_state='expired' where id=${h.hold}`;
      await become(tx,'service_role',null);
      await tx`update transactions set amount_minor=${change.includes('amount')?12346:12345},currency=${change==='currency'?'EUR':'PLN'},
        status=${change.startsWith('book')?'BOOK':'HOLD'},booking_date=${change.startsWith('book')?'2026-10-15':null} where id=${h.hold}`;
      await becomeOwner(tx);
      const removed=['amount','currency','book-amount','expired-amount'].includes(change);
      expect(await tx`select id from transaction_pairs where id=${h.pair}`).toHaveLength(removed?0:1);
      expect(await tx`select transaction_id from transaction_pair_breaks where transaction_id in (${h.hold},${h.partner})`).toEqual([]);
      if(removed) expect((await pairLogs(tx,[h.hold,h.partner])).slice(-2).map(r=>[r.actor,r.source,r.new_value]))
        .toEqual([[null,'app',null],[null,'app',null]]);
    });
  });
}

it('write paths × roles: link, break, direct delete and system cleanup refuse anon, outsider, aal1; only service calls carry/cleanup',async()=>{
  await inRolledBackTransaction(sql,async tx=>{
    const f=await fixture(tx),h=await linked(tx,f); await becomeOwner(tx);
    const b=await row(tx,f);
    for(const [role,user,aal] of [['anon',null,'aal2'],['authenticated',f.outsiderId,'aal2'],['authenticated',f.memberId,'aal1']] as const) {
      await become(tx,role,user,aal);
      for(const call of [
        (sp: typeof tx)=>sp`select public.link_own_transfer_pair(${b},${h.partner})`,
        (sp: typeof tx)=>sp`select public.break_own_transfer_pair(${h.hold})`,
        (sp: typeof tx)=>sp`select public.pair_hold(${h.hold},${b})`,
        (sp: typeof tx)=>sp`select public.budget_drop_stale_hold_marks('2030-01-01')`,
      ]) expect((await attempt(tx,call)).refused).toBe(true);
      const del=await attempt(tx,sp=>sp`delete from transaction_pairs where id=${h.pair}`);
      expect(del.refused||del.rowCount===0).toBe(true);
      await becomeOwner(tx);
    }
    await become(tx,'authenticated',f.second);
    expect((await attempt(tx,sp=>sp`select public.pair_hold(${h.hold},${b})`)).refused).toBe(true);
    expect((await attempt(tx,sp=>sp`select public.budget_drop_stale_hold_marks(null)`)).refused).toBe(true);
    await tx`select public.break_own_transfer_pair(${h.hold})`;
    await tx`select public.link_own_transfer_pair(${h.hold},${h.partner})`;
    await become(tx,'service_role',null);
    expect((await attempt(tx,sp=>sp`select public.link_own_transfer_pair(${h.hold},${h.partner})`)).refused).toBe(true);
    await tx`select public.budget_drop_stale_hold_marks(null)`;
    await tx`select public.pair_hold(${h.hold},${b})`;
    await becomeOwner(tx);
    expect(await tx`select transaction_id from transaction_pair_members where transaction_id=${b}`).toHaveLength(1);
  });
});

for(const kind of ['pin','flag'] as const) for(const carryOn of [true,false]) {
  it(`B3b regression: ${kind} moves alongside own-transfer pair, carry=${carryOn}`,async()=>{
    await inRolledBackTransaction(sql,async tx=>{
      const {fixture:budgetFixture}=await import('../budget-b1/support.ts');
      const budget=await budgetFixture(tx),f=await fixture(tx);
      const h=await row(tx,f,{status:'HOLD',day:'2091-01-10',category:budget.category});
      const r=await row(tx,f,{account:f.b,direction:'CRDT',day:'2091-01-10'});
      const b=await row(tx,f,{day:'2091-01-10'});
      await become(tx,'authenticated',budget.member);
      if(kind==='pin')await tx`select public.budget_pin(${h},null,${budget.item})`;
      else await tx`select public.budget_flag(${h},null)`;
      const table=kind==='pin'?'budget_pins':'budget_one_offs';
      const before=await tx.unsafe(`select * from public.${table} where transaction_id=$1`,[h]);
      await tx`select public.link_own_transfer_pair(${h},${r})`;
      await tx`set constraints transaction_pairs_complete immediate`;await tx`set constraints transaction_pairs_complete deferred`;
      await becomeOwner(tx);await tx`update private.carry_settings set carry=${carryOn}`;
      await carry(tx,h,b);await becomeOwner(tx);
      expect(await tx.unsafe(`select * from public.${table} where transaction_id=$1`,[b]))
        .toEqual(before.map(mark=>({...mark,transaction_id:b})));
      expect(await tx.unsafe(`select * from public.${table} where transaction_id=$1`,[h])).toEqual([]);
      expect(await tx`select debit_id,credit_id from transaction_pairs where debit_id=${b}`).toEqual([{debit_id:b,credit_id:r}]);
    });
  });
}

for(const categoryCase of ['booked-only','both-different'] as const) {
  it(`AC29/30 on move: ${categoryCase}, no overwrite`,async()=>{
    await inRolledBackTransaction(sql,async tx=>{
      const f=await fixture(tx),h=await linked(tx,f,{category:categoryCase==='both-different'});
      await becomeOwner(tx);await tx`update private.carry_settings set carry=false`;
      const [cat]=await tx`insert into categories(name) values(${crypto.randomUUID()}) returning id`;
      const b=await row(tx,f,{category:cat!.id});
      await carry(tx,h.hold,b);await becomeOwner(tx);
      expect(await tx`select category_id,category_source from transactions where id=${b}`).toEqual([{category_id:cat!.id,category_source:'manual'}]);
      expect(await tx`select category_id,category_source from transactions where id=${h.partner}`)
        .toEqual([{category_id:categoryCase==='both-different'?f.categoryId:cat!.id,category_source:categoryCase==='both-different'?'manual':'pair'}]);
    });
  });
}

it('AC45 both pending sides subsequently book: same pair follows both, no stale membership',async()=>{
  await inRolledBackTransaction(sql,async tx=>{
    const f=await fixture(tx),h=await linked(tx,f,{partnerHold:true,category:true});await becomeOwner(tx);
    const b=await row(tx,f),c=await row(tx,f,{account:f.b,direction:'CRDT'});
    await carry(tx,h.hold,b);await carry(tx,h.partner,c);await becomeOwner(tx);
    expect(await tx`select debit_id,credit_id from transaction_pairs where id=${h.pair}`).toEqual([{debit_id:b,credit_id:c}]);
    expect(await tx`select transaction_id from transaction_pair_members where pair_id=${h.pair} order by transaction_id`)
      .toEqual([b,c].sort().map(transaction_id=>({transaction_id})));
  });
});

it('grants: system paths service-only, trigger functions revoked, member pair UPDATE/member deletion closed',async()=>{
  const tableOwner=(await sql`select pg_get_userbyid(relowner) as owner from pg_class where oid='public.transaction_pairs'::regclass`)[0]!.owner;
  for(const signature of ['public.pair_hold(uuid,uuid)','public.budget_drop_stale_hold_marks(date)','public.drop_pair_on_hold_amount_change()','public.record_transaction_pair_break()']) {
    const [p]=await sql`select prosecdef,proconfig,pg_get_userbyid(proowner) as owner from pg_proc where oid=${signature}::regprocedure`;
    expect(p).toMatchObject({prosecdef:true,owner:tableOwner});expect(p!.proconfig).toContain('search_path=""');
    for(const role of ['anon','authenticated','service_role']) {
      const [r]=await sql`select has_function_privilege(${role},${signature},'EXECUTE') as allowed`;
      expect(r!.allowed,`${role}: ${signature}`).toBe(role==='service_role' && ['public.pair_hold(uuid,uuid)','public.budget_drop_stale_hold_marks(date)'].includes(signature));
    }
  }
  for(const [table,privileges] of [['transaction_pairs',['UPDATE']],['transaction_pair_members',['UPDATE','DELETE']],['transaction_pair_breaks',['INSERT','UPDATE','DELETE']]] as const) {
    for(const role of ['authenticated','service_role'])for(const privilege of privileges) {
      expect((await sql`select has_table_privilege(${role},${'public.'+table},${privilege}) as allowed`)[0]!.allowed).toBe(false);
    }
  }
});

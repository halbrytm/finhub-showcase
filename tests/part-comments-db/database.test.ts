/** Expectations: CZĘŚCI §6 and AC72 (read half), AC73, AC74. No application implementation changes. */
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Sql, TransactionSql } from 'postgres';
import { attempt, become, becomeOwner, connect, inRolledBackTransaction } from '../rls/support.ts';
import { add, fixture, mutation, parts, save, settle, type Fixture } from './support.ts';
let sql: Sql;
beforeAll(async () => { sql = await connect(); });
afterAll(async () => { if (sql) await sql.end({ timeout: 5 }); });
async function run(body: (tx: TransactionSql, f: Fixture) => Promise<void>) {
  await inRolledBackTransaction(sql, async tx => {
    await mutation(tx); const f = await fixture(tx); await save(tx, f);
    await body(tx, f); await becomeOwner(tx); await settle(tx);
  });
}

it('§6: only the membership SELECT policy, select-only grants, deferred unique key and guards, safe definer and trigram search index', async () => run(async tx => {
  expect(await tx`select policyname,roles,cmd,qual,with_check from pg_policies where schemaname='public' and tablename='transaction_part_comments'`).toEqual([
    { policyname: 'transaction_part_comments_select', roles: ['authenticated'], cmd: 'SELECT', qual: 'is_household_member()', with_check: null },
  ]);
  expect((await tx`select relrowsecurity from pg_class where oid='public.transaction_part_comments'::regclass`)[0]!.relrowsecurity).toBe(true);
  for (const role of ['anon','authenticated','service_role']) {
    const [r] = await tx`select has_table_privilege(${role},'public.transaction_part_comments','SELECT') as read,
      has_table_privilege(${role},'public.transaction_part_comments','INSERT') as ins,
      has_table_privilege(${role},'public.transaction_part_comments','UPDATE') as upd,
      has_table_privilege(${role},'public.transaction_part_comments','DELETE') as del`;
    expect(r).toEqual({ read: role !== 'anon', ins: false, upd: false, del: false });
  }
  const [key] = await tx`select condeferrable,condeferred,pg_get_constraintdef(oid) as def from pg_constraint
    where conrelid='public.transaction_part_comments'::regclass and contype='u'`;
  expect(key).toMatchObject({ condeferrable: true, condeferred: true });
  expect(key!.def).toContain('UNIQUE NULLS NOT DISTINCT (transaction_id, part)');
  const guards = await tx`select tgdeferrable,tginitdeferred from pg_trigger where tgname in ('transaction_part_comments_integrity','transaction_split_parts_comments_integrity')`;
  expect(guards).toHaveLength(2); for (const g of guards) expect(g).toEqual({ tgdeferrable: true, tginitdeferred: true });
  const [fn] = await tx`select prosecdef,proconfig from pg_proc where oid='public.guard_transaction_part_comment()'::regprocedure`;
  expect(fn).toEqual({ prosecdef: true, proconfig: ['search_path=""'] });
  const [idx] = await tx`select indexdef from pg_indexes where schemaname='public' and indexname='transaction_part_comments_body_search_idx'`;
  expect(idx!.indexdef).toContain('USING gin (fold_for_search(body)');
  expect(await tx`select n.nspname,op.opcname from pg_index i join pg_opclass op on op.oid=i.indclass[0]
    join pg_namespace n on n.oid=op.opcnamespace where i.indexrelid='public.transaction_part_comments_body_search_idx'::regclass`)
    .toEqual([{nspname:'extensions',opcname:'gin_trgm_ops'}]);
}));

for (const who of ['member','other member','aal1','outsider','anon','service_role'] as const) {
  it(`AC72 read half: ${who}`, async () => run(async (tx,f) => {
    const row = await add(tx,f,f.part); await settle(tx);
    await become(tx, who === 'anon' ? 'anon' : who === 'service_role' ? 'service_role' : 'authenticated',
      who === 'anon' || who === 'service_role' ? null : who === 'outsider' ? f.outsiderId : who === 'other member' ? f.b : f.memberId,
      who === 'aal1' ? 'aal1' : 'aal2');
    const result = await attempt(tx, sp => sp`select id from public.transaction_part_comments where id=${row.id}`);
    if (who === 'anon') expect(result.code).toBe('42501');
    else expect(result.rows).toEqual(['member','other member','service_role'].includes(who) ? [{ id: row.id }] : []);
  }));
}
for (const role of ['authenticated','service_role','anon'] as const) {
  for (const verb of ['insert','update','delete'] as const) it(`AC72: direct ${role} ${verb} has no grant`, async () => run(async (tx,f) => {
    const c = await add(tx,f,f.part); await settle(tx);
    await become(tx,role,role === 'authenticated' ? f.memberId : null);
    const result = await attempt(tx, async sp => {
      if (verb === 'insert') return sp`insert into public.transaction_part_comments(transaction_id,part,body,updated_by) values (${f.transactionId},null,'Bypass',${f.memberId})`;
      if (verb === 'update') return sp`update public.transaction_part_comments set body='Bypass' where id=${c.id}`;
      return sp`delete from public.transaction_part_comments where id=${c.id}`;
    });
    expect(result.code).toBe('42501'); await becomeOwner(tx); expect(await parts(tx,f.transactionId)).toEqual([c]);
  }));
}

for (const invalid of ['wrong category','other transaction','unsplit remainder','update comment part','update comment transaction','delete part','change category','move part with category comment','move part with remainder comment'] as const) {
  it(`AC73: postgres cannot commit ${invalid}`, async () => run(async (tx,f) => {
    if (!['wrong category','other transaction','unsplit remainder'].includes(invalid)) {
      await add(tx,f,invalid === 'move part with remainder comment' ? null : f.part); await settle(tx);
    }
    const result = await attempt(tx, async sp => {
      if (invalid === 'wrong category') await add(sp,f,f.next);
      if (invalid === 'other transaction') await add(sp,f,f.part,'Invalid',f.memberId,undefined,f.booked);
      if (invalid === 'unsplit remainder') await add(sp,f,null,'Invalid',f.memberId,undefined,f.booked);
      if (invalid === 'update comment part') await sp`update public.transaction_part_comments set part=${f.next} where transaction_id=${f.transactionId}`;
      if (invalid === 'update comment transaction') await sp`update public.transaction_part_comments set transaction_id=${f.booked} where transaction_id=${f.transactionId}`;
      if (invalid === 'delete part') await sp`delete from public.transaction_split_parts where transaction_id=${f.transactionId}`;
      if (invalid === 'change category') await sp`update public.transaction_split_parts set category_id=${f.next} where transaction_id=${f.transactionId}`;
      if (invalid.startsWith('move part')) await sp`update public.transaction_split_parts set transaction_id=${f.booked} where transaction_id=${f.transactionId}`;
      await settle(sp); return [];
    });
    expect(result.code).toBe('23514');
  }));
}

it('AC73: actual COMMIT rejects a dangling owner-written comment and rolls the fixture back', async () => {
  let id = '';
  await expect(sql.begin(async tx => {
    const f = await fixture(tx); id = f.transactionId;
    await add(tx,f,null);
  })).rejects.toMatchObject({ code: '23514' });
  expect(await sql`select id from public.transactions where id=${id}`).toEqual([]);
});

it('AC73: deferred delete/reinsert, comment move, swap and removed-event row all use final state', async () => run(async (tx,f) => {
  const c = await add(tx,f,f.part); await settle(tx);
  await tx`delete from public.transaction_split_parts where transaction_id=${f.transactionId}`;
  await tx`insert into public.transaction_split_parts(transaction_id,category_id,amount_minor,currency,updated_by) values (${f.transactionId},${f.part},40,'PLN',${f.memberId})`;
  await settle(tx); expect(await parts(tx,f.transactionId)).toEqual([c]);
  await save(tx,f,[{ categoryId:f.part,amountMinor:40 },{ categoryId:f.next,amountMinor:20 }]);
  const other = await add(tx,f,f.next,'Second');
  await tx`update public.transaction_part_comments set part=${f.next} where id=${c.id}`;
  await tx`update public.transaction_part_comments set part=${f.part} where id=${other.id}`;
  await settle(tx);
  await tx`update public.transaction_split_parts set transaction_id=${f.booked} where transaction_id=${f.transactionId}`;
  await tx`update public.transaction_part_comments set transaction_id=${f.booked} where transaction_id=${f.transactionId}`;
  await settle(tx);
  const transient = await add(tx,f,f.last); await tx`delete from public.transaction_part_comments where id=${transient.id}`;
  await settle(tx);
}));

for (const part of ['extra','remainder'] as const) it(`§6: duplicate ${part} refused only at final check`, async () => run(async (tx,f) => {
  const key = part === 'extra' ? f.part : null; await add(tx,f,key); await settle(tx);
  expect((await attempt(tx,async sp => { await add(sp,f,key); await settle(sp); return []; })).code).toBe('23505');
}));

for (const [body,code] of [['','23514'],['a'.repeat(501),'23514'],['😀'.repeat(500),null],['😀'.repeat(501),'23514']] as const) {
  it(`§6: body of ${Array.from(body).length} code points (${code ?? 'accepted'})`, async () => run(async (tx,f) => {
    expect((await attempt(tx,async sp => { await add(sp,f,f.part,body); await settle(sp); return []; })).code).toBe(code);
  }));
}
it('§6: category FK is NO ACTION even for a pending comment; no cascading text loss', async () => run(async (tx,f) => {
  await add(tx,f,f.last); // not yet a stored part, so this isolates the comment FK from the split FK
  expect((await attempt(tx,sp => sp`delete from public.categories where id=${f.last}`)).code).toBe('23503');
  await tx`delete from public.transaction_part_comments where transaction_id=${f.transactionId}`;
}));

it('AC74/§6: insert, each watched update and delete have precise actor, source, entity and old/new payload; timestamp alone is quiet', async () => run(async (tx,f) => {
  await save(tx,f,[{ categoryId:f.part,amountMinor:40 },{ categoryId:f.next,amountMinor:20 }]);
  await save(tx,f,[{ categoryId:f.next,amountMinor:20 }],f.categoryId,f.booked);
  await tx`select set_config('request.jwt.claims',${JSON.stringify({sub:f.b,role:'authenticated',aal:'aal2'})},true),set_config('finhub.source','app',true)`;
  const c = await add(tx,f,f.part,'Alpha');
  await tx`update public.transaction_part_comments set body='Beta' where id=${c.id}`;
  await tx`update public.transaction_part_comments set updated_by=${f.b} where id=${c.id}`;
  await tx`update public.transaction_part_comments set part=${f.next} where id=${c.id}`;
  await tx`select set_config('finhub.source','hold',true)`;
  await tx`update public.transaction_part_comments set transaction_id=${f.booked} where id=${c.id}`;
  await tx`update public.transaction_part_comments set updated_at=now() where id=${c.id}`;
  await tx`delete from public.transaction_part_comments where id=${c.id}`;
  const logs = await tx`select * from public.activity_log where entity='part_comment' and entity_id=${c.id} order by id`;
  expect(logs.map(l => [l.action,l.field,l.source])).toEqual([
    ['insert',null,'app'],['update','body','app'],['update','updated_by','app'],['update','part','app'],['update','transaction_id','hold'],['delete',null,'hold'],
  ]);
  for (const l of logs) { expect(l.actor).toBe(f.b); expect(l.at).toBeInstanceOf(Date); }
  expect(logs[0]!.old_value).toBeNull(); expect(logs[0]!.new_value).toMatchObject({id:c.id,transaction_id:f.transactionId,part:f.part,body:'Alpha'});
  expect(logs.slice(1,5).map(l => [l.old_value,l.new_value])).toEqual([['Alpha','Beta'],[f.memberId,f.b],[f.part,f.next],[f.transactionId,f.booked]]);
  expect(logs[5]!.old_value).toMatchObject({id:c.id,transaction_id:f.booked,part:f.next,body:'Beta',updated_by:f.b}); expect(logs[5]!.new_value).toBeNull();
}));

it('AC74: member cash DELETE cascades both comments and logs each with the deleting member', async () => run(async (tx,f) => {
  const [cash] = await tx`insert into public.transactions(origin,transaction_date_resolved,status,amount_minor,currency,direction,category_id,category_source,merchant_display,created_by)
    values ('manual','2026-02-04','BOOK',100,'PLN','DBIT',${f.categoryId},'manual','Invented cash',${f.memberId}) returning id`;
  await save(tx,f,[{categoryId:f.part,amountMinor:40}],f.categoryId,cash!.id);
  const a = await add(tx,f,f.part,'Extra',f.memberId,undefined,cash!.id), b = await add(tx,f,null,'Remainder',f.memberId,undefined,cash!.id);
  await settle(tx); await become(tx,'authenticated',f.b);
  await tx`delete from public.transactions where id=${cash!.id}`;
  await becomeOwner(tx); await settle(tx);
  expect(await parts(tx,cash!.id)).toEqual([]);
  const logs = await tx`select actor,entity_id,old_value,new_value,source from public.activity_log where entity='part_comment' and action='delete' and entity_id in (${a.id},${b.id})`;
  expect(logs).toHaveLength(2);
  for (const l of logs) { expect(l).toMatchObject({actor:f.b,new_value:null,source:'manual'}); expect(l.old_value).toMatchObject({transaction_id:cash!.id}); }
}));

it('AC73: deferred guard still reads household rows after the writer returns to an unprivileged session', async () => run(async (tx,f) => {
  const c = await add(tx,f,f.part); // queued while owner, checked later under RLS
  await become(tx,'authenticated',f.outsiderId);
  await settle(tx); // valid state: security-definer guard must see the part, not RLS-empty tables
  await becomeOwner(tx);
  const result = await attempt(tx,async sp => {
    await sp`update public.transaction_part_comments set part=${f.last} where id=${c.id}`;
    await become(sp,'authenticated',f.outsiderId); await settle(sp); return [];
  });
  expect(result.code).toBe('23514');
}));

it('AC73: inserting a transient invalid key then correcting it before commit checks the stored row, not event NEW', async () => run(async (tx,f) => {
  const c=await add(tx,f,f.last);
  await tx`update public.transaction_part_comments set part=${f.part} where id=${c.id}`;
  await settle(tx);
  expect(await parts(tx,f.transactionId)).toMatchObject([{id:c.id,part:f.part}]);
}));

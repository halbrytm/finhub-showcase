/** #100: expectations from split §5/§8 and §6a.4. Invented fixtures; every test rolls back. */
import { readFileSync } from 'node:fs';
import { beforeAll, afterAll, it, expect } from 'vitest';
import type { Sql, TransactionSql } from 'postgres';
// CZĘŚCI 3.4 revoked save_split from members; these tests are of its own rules, run as its owner (tests/czesci-ui/split-seed.ts).
import { legacySaveSplitAsOwner } from '../czesci-ui/split-seed.ts';
import { connect, inRolledBackTransaction, attempt, insertTransaction } from '../rls/support.ts';
import { fixture, become, becomeOwner, save, split, transaction, logs, type Fixture } from '../split-s1/support.ts';

let sql: Sql;
beforeAll(async () => { sql = await connect(); });
afterAll(async () => { if (sql) await sql.end({ timeout: 5 }); });
async function run(body: (tx: TransactionSql, f: Fixture, booked: string) => Promise<void>) {
  await inRolledBackTransaction(sql, async tx => {
    const mutation = process.env.FINHUB_HOLD_MUTATION;
    if (mutation) {
      if (!mutation.startsWith('/tmp/finhub-hold-verifier/')) throw Error('mutation must be outside repository');
      await tx.unsafe(readFileSync(mutation, 'utf8'));
    }
    const f = await fixture(tx);
    const booked = await insertTransaction(tx, f.accountId, f.rawPayloadId);
    await tx`update public.transactions set amount_minor=100, category_id=${f.next}, category_source='import' where id=${booked}`;
    await tx`update public.transactions set status='HOLD',hold_state='pending' where id=${f.transactionId}`;
    await tx`update private.carry_settings set carry=true`;
    await body(tx, f, booked);
  });
}
async function carry(tx: TransactionSql, f: Fixture, booked: string) {
  await becomeOwner(tx); await become(tx, 'service_role', null);
  const result = await attempt(tx, sp => sp`select public.pair_hold(${f.transactionId}::uuid, ${booked}::uuid)`);
  await becomeOwner(tx);
  return result;
}
async function savedHold(tx: TransactionSql, f: Fixture) {
  await become(tx, 'authenticated', f.memberId); await save(tx, f);
  await becomeOwner(tx);
  return split(tx, f.transactionId);
}

for (const amount of [100, 150, 41, 40, 39, 1, 0]) it(`AC33/AC34 booked amount ${amount}: moves exact parts or drops at nonpositive remainder`, async () => run(async (tx,f,booked) => {
  const before = await savedHold(tx,f);
  // Different day and member from the sync, so stamp preservation is not a same-now tautology.
  await tx`alter table transaction_split_parts disable trigger transaction_split_parts_stamp`;
  await tx`update transaction_split_parts set updated_by=${f.b},updated_at='2026-01-31T23:30:00Z' where transaction_id=${f.transactionId}`;
  await tx`alter table transaction_split_parts enable trigger transaction_split_parts_stamp`;
  const stamps = await split(tx,f.transactionId);
  await tx`update transactions set amount_minor=${amount} where id=${booked}`;
  expect((await carry(tx,f,booked)).code).toBeNull();
  expect(await split(tx,f.transactionId)).toEqual([]);
  expect(await transaction(tx,booked)).toMatchObject({category_id:f.categoryId,category_source:'manual'});
  expect(await split(tx,booked)).toEqual(amount>40 ? stamps : []);
  expect(before).toHaveLength(1);
  expect((await logs(tx,booked)).filter(l=>l.field==='split')).toEqual([]);
}));

for (const kind of ['manual plain','manual split','nonmanual split']) it(`AC35/AC28 ${kind}: existing booked category and parts unchanged; carry returns`, async () => run(async (tx,f,booked) => {
  await savedHold(tx,f);
  if (kind !== 'manual plain') {
    await become(tx,'authenticated',f.b);
    await legacySaveSplitAsOwner(tx,booked,f.next,[{categoryId:f.part,amountMinor:20}]);
  }
  await becomeOwner(tx);
  await tx`update transactions set category_source=${kind==='nonmanual split'?'import':'manual'} where id=${booked}`;
  const beforeParts=await split(tx,booked), beforeRow=await transaction(tx,booked);
  expect((await carry(tx,f,booked)).code).toBeNull();
  expect(await split(tx,booked)).toEqual(beforeParts);
  expect(await transaction(tx,booked)).toMatchObject({category_id:beforeRow!.category_id,category_source:beforeRow!.category_source});
}));

for (const state of ['inactive part','other currency','expired','already paired','own-transfer pair','carry off']) it(`carry never raises: ${state}`, async () => run(async (tx,f,booked) => {
  const before=await savedHold(tx,f);
  if(state==='inactive part') await tx`update categories set active=false where id=${f.part}`;
  if(state==='other currency') await tx`update transactions set currency='EUR' where id=${booked}`;
  if(state==='expired') await tx`update transactions set hold_state='expired' where id=${f.transactionId}`;
  if(state==='carry off') await tx`update private.carry_settings set carry=false`;
  if(state==='own-transfer pair') {
    await become(tx,'authenticated',f.b);
    await tx`select link_own_transfer_pair(${booked}::uuid,${f.credit}::uuid)`;
    await becomeOwner(tx);
  }
  expect((await carry(tx,f,booked)).code).toBeNull();
  if(state==='already paired') expect((await carry(tx,f,booked)).code).toBeNull();
  expect(await transaction(tx,f.transactionId)).toMatchObject({hold_state:'paired',paired_with:booked});
  if(['other currency','own-transfer pair','carry off'].includes(state)) {
    expect(await split(tx,booked)).toEqual([]); expect(await split(tx,f.transactionId)).toEqual(before);
  } else { expect(await split(tx,booked)).toEqual(before); expect(await split(tx,f.transactionId)).toEqual([]); }
}));

for(const amount of [100,150,41,40,39,0]) it(`AC36 sync upsert pending amount ${amount}: AC27 both branches and app log`, async () => run(async(tx,f) => {
  const before=await savedHold(tx,f), row=await transaction(tx,f.transactionId);
  const beforeLogs=await logs(tx,f.transactionId);
  await become(tx,'service_role',null);
  await tx`insert into transactions(account_id,entry_reference,booking_date,transaction_date_resolved,status,amount_minor,currency,direction,raw_payload_id)
    values(${f.accountId},${row!.entry_reference},'2026-02-03','2026-02-03','HOLD',${amount},'PLN','DBIT',${f.rawPayloadId})
    on conflict(account_id,entry_reference) do update set amount_minor=excluded.amount_minor`;
  await becomeOwner(tx);
  expect(await split(tx,f.transactionId)).toEqual(amount>40?before:[]);
  expect(await transaction(tx,f.transactionId)).toMatchObject({category_id:f.categoryId,hold_state:'pending',amount_minor:String(amount)});
  const added=(await logs(tx,f.transactionId)).slice(beforeLogs.length).filter(l=>l.field==='split');
  if(amount>40) expect(added).toEqual([]);
  else { expect(added).toHaveLength(1); expect(added[0]).toMatchObject({source:'app',old_value:[{categoryId:f.part,amountMinor:40}],new_value:[]}); }
}));

for(const state of ['pending','expired','paired','own category','own pair','zero','one','two']) it(`AC1/AC2 ${state}: save eligibility and exact refusal is atomic`, async () => run(async(tx,f,booked) => {
  if(['expired','paired'].includes(state)) await tx`update transactions set hold_state=${state},paired_with=${state==='paired'?booked:null} where id=${f.transactionId}`;
  if(state==='own category') await tx`update transactions set category_id=${f.own} where id=${f.transactionId}`;
  if(['zero','one','two'].includes(state)) await tx`update transactions set amount_minor=${{zero:0,one:1,two:2}[state as 'zero'|'one'|'two']} where id=${f.transactionId}`;
  await become(tx,'authenticated',f.memberId);
  if(state==='own pair') {
    await becomeOwner(tx); await tx`update transactions set status='BOOK',hold_state=null where id=${f.transactionId}`;
    await become(tx,'authenticated',f.memberId); await tx`select link_own_transfer_pair(${f.transactionId}::uuid,${f.credit}::uuid)`;
  }
  const before=await transaction(tx,f.transactionId), beforeLogs=await logs(tx,f.transactionId);
  const result=await attempt(tx,sp=>save(sp,f,[{categoryId:f.part,amountMinor:1}]));
  const code:Record<string,string|null>={pending:null,two:null,expired:'SP002',paired:'SP002','own category':'SP004','own pair':'SP003',zero:'SP005',one:'SP005'};
  expect(result.code).toBe(code[state]);
  if(result.refused) { expect(await transaction(tx,f.transactionId)).toEqual(before); expect(await split(tx,f.transactionId)).toEqual([]); expect(await logs(tx,f.transactionId)).toEqual(beforeLogs); }
  else expect(await split(tx,f.transactionId)).toHaveLength(1);
}));

for(const role of ['anon','authenticated','service_role'] as const) it(`pair_hold executable only by service_role: ${role}`,async()=>run(async(tx,f,booked)=>{
  await become(tx,role,role==='authenticated'?f.memberId:null);
  const result=await attempt(tx,sp=>sp`select pair_hold(${f.transactionId}::uuid,${booked}::uuid)`);
  expect(result.code).toBe(role==='service_role'?null:'42501');
}));

for(const role of ['authenticated','service_role'] as const) it(`no new write path: ${role} forged carry/save markers cannot write parts or category`,async()=>run(async(tx,f)=>{
  await savedHold(tx,f); const before=await split(tx,f.transactionId), row=await transaction(tx,f.transactionId);
  // First prove the deployed grants refuse; then strengthen the attack by granting all DML
  // inside this rolled-back transaction, so the unchanged SP015 assertions exercise the guard.
  await become(tx,role,role==='authenticated'?f.memberId:null);
  expect((await attempt(tx,sp=>sp`update transaction_split_parts set amount_minor=1 where transaction_id=${f.transactionId}`)).code).toBe('42501');
  await becomeOwner(tx);
  await tx.unsafe(`grant insert, update, delete on public.transaction_split_parts to ${role}`);
  // UPDATE has no deployed RLS policy either. Add a rollback-only policy to reach the trigger.
  await tx`create policy verifier_update_parts on transaction_split_parts for update to authenticated using (public.is_household_member()) with check (public.is_household_member())`;
  await become(tx,role,role==='authenticated'?f.memberId:null);
  await tx`select set_config('finhub.pair_hold',${f.transactionId},true),set_config('finhub.split_save',${f.transactionId},true)`;
  expect((await attempt(tx,sp=>sp`insert into transaction_split_parts(transaction_id,category_id,amount_minor,currency) values(${f.transactionId},${f.next},1,'PLN')`)).code).toBe('SP015');
  expect((await attempt(tx,sp=>sp`update transaction_split_parts set amount_minor=1 where transaction_id=${f.transactionId}`)).code).toBe('SP015');
  expect((await attempt(tx,sp=>sp`delete from transaction_split_parts where transaction_id=${f.transactionId}`)).code).toBe('SP015');
  expect((await attempt(tx,sp=>sp`update transactions set category_id=${f.next} where id=${f.transactionId}`)).code).toBe('SP013');
  await becomeOwner(tx); expect(await split(tx,f.transactionId)).toEqual(before); expect(await transaction(tx,f.transactionId)).toEqual(row);
}));

it('AC33 multiple parts in EUR: categories, amounts, currency, member and time all move exactly',async()=>run(async(tx,f,booked)=>{
  await tx`update transactions set currency='EUR' where id in (${f.transactionId},${booked})`;
  await become(tx,'authenticated',f.b);await save(tx,f,[{categoryId:f.part,amountMinor:40},{categoryId:f.next,amountMinor:20}]);
  await becomeOwner(tx);const before=await split(tx,f.transactionId);expect(before).toHaveLength(2);
  expect((await carry(tx,f,booked)).code).toBeNull();expect(await split(tx,booked)).toEqual(before);expect(await split(tx,f.transactionId)).toEqual([]);
  expect(await transaction(tx,booked)).toMatchObject({category_id:f.categoryId,category_source:'manual'});
}));

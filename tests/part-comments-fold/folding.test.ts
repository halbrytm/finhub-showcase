/** Acceptance-led CZĘŚCI §4.3, §4.5, §6; legacy un-split and bank/hold paths only. All writes/DDL roll back. */
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Sql, TransactionSql } from 'postgres';
import { attempt, become, becomeOwner, connect, inRolledBackTransaction } from '../rls/support.ts';
import { add, carry, fixture, mutation, parts, save, setWhole, settle, whole, type Fixture } from '../part-comments-db/support.ts';
let sql: Sql;
beforeAll(async () => { sql = await connect(); });
afterAll(async () => { if (sql) await sql.end({ timeout: 5 }); });
async function run(body: (tx: TransactionSql, f: Fixture) => Promise<void>) {
  await inRolledBackTransaction(sql, async tx => {
    await mutation(tx); const f = await fixture(tx); await body(tx,f); await becomeOwner(tx); await settle(tx);
  });
}
async function assertFold(tx: TransactionSql, f: Fixture, body: string, author: string, id = f.transactionId) {
  expect(await whole(tx,id)).toMatchObject({ body, updated_by:author, updated_at:(await tx`select now() as at`)[0]!.at });
}
async function bankAmount(tx: TransactionSql, f: Fixture, amount: number) {
  await become(tx,'service_role',null);
  await tx`select set_config('finhub.source','app',true)`;
  await tx`update public.transactions set amount_minor=${amount} where id=${f.transactionId}`;
  await becomeOwner(tx); await settle(tx);
}
async function hold(tx: TransactionSql, f: Fixture) {
  await tx`update public.transactions set status='HOLD',hold_state='pending' where id=${f.transactionId}`;
  await tx`update private.carry_settings set carry=true`;
  await save(tx,f);
}

it('AC51/52: legacy un-split folds all including remainder once, ordered by PRE-save amounts, using the saved remainder category', async () => run(async (tx,f) => {
  await save(tx,f,[{categoryId:f.part,amountMinor:20},{categoryId:f.next,amountMinor:20}]);
  await add(tx,f,f.part,'First\nsecond line',f.b);
  await add(tx,f,f.next,'Another',f.b);
  await add(tx,f,null,'Remainder',f.b);
  await setWhole(tx,f,'Existing');
  await save(tx,f,[],f.last); await settle(tx);
  expect(await tx`select * from public.transaction_split_parts where transaction_id=${f.transactionId}`).toEqual([]);
  expect((await tx`select category_id from public.transactions where id=${f.transactionId}`)[0]!.category_id).toBe(f.last);
  expect(await parts(tx,f.transactionId)).toEqual([]);
  await assertFold(tx,f,`Existing\n${f.names.last}: Remainder\n${f.names.part}: First\nsecond line\n${f.names.next}: Another`,f.memberId);
  const before = await whole(tx,f.transactionId); await save(tx,f,[],f.last);
  expect(await whole(tx,f.transactionId)).toEqual(before);
}));

it('AC51/52: removing only one part folds only it; survivor and remainder retain exact ids, text, author and time', async () => run(async (tx,f) => {
  await save(tx,f,[{categoryId:f.part,amountMinor:40},{categoryId:f.next,amountMinor:20}]);
  const keep = await add(tx,f,f.part,'Keep',f.b), remainder = await add(tx,f,null,'Remain',f.b);
  await add(tx,f,f.next,'Removed');
  await save(tx,f,[{categoryId:f.part,amountMinor:30}],f.last); await settle(tx);
  expect(await parts(tx,f.transactionId)).toEqual([keep,remainder].sort((a,b) => a.id.localeCompare(b.id)));
  await assertFold(tx,f,`${f.names.next}: Removed`,f.memberId);
}));

it('AC52: equal old amounts use Polish Ł, Ś, Z ordering, not UUID or insertion order', async () => run(async (tx,f) => {
  await save(tx,f,[{categoryId:f.part,amountMinor:20},{categoryId:f.next,amountMinor:20},{categoryId:f.last,amountMinor:20}]);
  await add(tx,f,f.last,'z'); await add(tx,f,f.next,'s'); await add(tx,f,f.part,'l'); await add(tx,f,null,'r');
  await bankAmount(tx,f,60);
  await assertFold(tx,f,`${f.names.remainder}: r\n${f.names.part}: l\n${f.names.next}: s\n${f.names.last}: z`,f.memberId);
}));

for (const length of [1996,1997,1998,1999,2000]) it(`AC53: ${length} code points already stored; cap/ellipsis and <2 room preserve existing author/time`, async () => run(async (tx,f) => {
  await save(tx,f); await add(tx,f,f.part,'😀'.repeat(500),f.b);
  await setWhole(tx,f,'😀'.repeat(length)); const before = await whole(tx,f.transactionId);
  await save(tx,f,[]); await settle(tx);
  const after = await whole(tx,f.transactionId);
  if (length === 1996) expect(after!.body).toBe('😀'.repeat(1996)+'\nŁą…');
  if (length === 1997) expect(after!.body).toBe('😀'.repeat(1997)+'\nŁ…');
  if (length >= 1998) expect(after).toEqual(before);
  expect(Array.from(after!.body).length).toBe(length >= 1998 ? length : 2000);
  expect(await parts(tx,f.transactionId)).toEqual([]); // explicitly accepted loss when no room
}));

it('AC53: exact fit has no ellipsis and an empty existing comment adds no leading newline', async () => run(async (tx,f) => {
  await save(tx,f); await add(tx,f,f.part,'😀'.repeat(500));
  const line = `${f.names.part}: ${'😀'.repeat(500)}`;
  await setWhole(tx,f,'A'.repeat(1999-Array.from(line).length));
  await save(tx,f,[]); expect((await whole(tx,f.transactionId))!.body).toBe('A'.repeat(1999-Array.from(line).length)+'\n'+line);
}));

it('AC53: no existing whole comment and >2000 folded code points truncates added text only, once', async () => run(async (tx,f) => {
  await save(tx,f,[{categoryId:f.part,amountMinor:20},{categoryId:f.next,amountMinor:20},{categoryId:f.last,amountMinor:20}]);
  await add(tx,f,null,'😀'.repeat(500)); await add(tx,f,f.part,'P'.repeat(500)); await add(tx,f,f.next,'N'.repeat(500)); await add(tx,f,f.last,'Z'.repeat(500));
  const all = `${f.names.remainder}: ${'😀'.repeat(500)}\n${f.names.part}: ${'P'.repeat(500)}\n${f.names.next}: ${'N'.repeat(500)}\n${f.names.last}: ${'Z'.repeat(500)}`;
  await save(tx,f,[]);
  expect((await whole(tx,f.transactionId))!.body).toBe(Array.from(all).slice(0,1999).join('')+'…');
}));

for (const amount of [40,39,0]) it(`AC55/56: bank amount ${amount} drops split and folds EVERY comment using old remainder and latest part author`, async () => run(async (tx,f) => {
  await save(tx,f); await add(tx,f,f.part,'Extra',f.b,'2026-01-05T00:00:00Z'); await add(tx,f,null,'Rest',f.memberId,'2026-01-03T00:00:00Z');
  await setWhole(tx,f,'Existing');
  await tx`delete from public.transaction_cleared where transaction_id=${f.transactionId}`;
  await bankAmount(tx,f,amount);
  await assertFold(tx,f,`Existing\n${f.names.remainder}: Rest\n${f.names.part}: Extra`,f.b);
  expect(await parts(tx,f.transactionId)).toEqual([]);
  expect(await tx`select * from public.transaction_split_parts where transaction_id=${f.transactionId}`).toEqual([]);
  expect(await tx`select * from public.transaction_cleared where transaction_id=${f.transactionId}`).toEqual([]);
  const logs = await tx`select actor,source,action from public.activity_log where entity='part_comment' and action='delete' and old_value->>'transaction_id'=${f.transactionId}`;
  expect(logs).toHaveLength(2); for (const l of logs) expect(l).toEqual({actor:null,source:'app',action:'delete'});
}));

it('AC55/56: latest REMAINDER author wins too; empty fold does not manufacture a whole comment', async () => run(async (tx,f) => {
  await save(tx,f); await add(tx,f,f.part,'Extra',f.memberId); await add(tx,f,null,'Newest',f.b,'2026-01-06T00:00:00Z');
  await bankAmount(tx,f,40); expect((await whole(tx,f.transactionId))!.updated_by).toBe(f.b);
  await save(tx,f,[{categoryId:f.part,amountMinor:10}],f.categoryId,f.booked);
  await tx`update public.transactions set amount_minor=10 where id=${f.booked}`;
  expect(await whole(tx,f.booked)).toBeUndefined();
}));

it('AC55: a bank change leaving ONE grosz remainder preserves exact comments and writes no whole comment', async () => run(async (tx,f) => {
  await save(tx,f); const a = await add(tx,f,f.part), b = await add(tx,f,null);
  await bankAmount(tx,f,41);
  expect(await parts(tx,f.transactionId)).toEqual([a,b].sort((x,y) => x.id.localeCompare(y.id)));
  expect(await whole(tx,f.transactionId)).toBeUndefined();
}));

it('AC55/§4.3: member cash amount edit folds with the EDITOR as author and manual log actor/source', async () => run(async (tx,f) => {
  const [cash] = await tx`insert into public.transactions(origin,transaction_date_resolved,status,amount_minor,currency,direction,category_id,category_source,merchant_display,created_by)
    values ('manual','2026-02-04','BOOK',100,'PLN','DBIT',${f.categoryId},'manual','Invented cash',${f.memberId}) returning id`;
  const c = {...f,transactionId:cash!.id};
  await save(tx,c); await add(tx,c,c.part,'Extra',f.memberId,'2026-01-09T00:00:00Z'); await add(tx,c,null,'Rest',f.memberId);
  await become(tx,'authenticated',f.b); await tx`update public.transactions set amount_minor=40 where id=${c.transactionId}`;
  await becomeOwner(tx); await settle(tx);
  await assertFold(tx,c,`${f.names.remainder}: Rest\n${f.names.part}: Extra`,f.b);
  const [log] = await tx`select actor,source from public.activity_log where entity='comment' and entity_id=${c.transactionId} and action='insert'`;
  expect(log).toEqual({actor:f.b,source:'manual'});
  expect(await tx`select user_id from public.transaction_cleared where transaction_id=${c.transactionId} and user_id=${f.b}`).toEqual([{user_id:f.b}]);
}));

it('AC57/59: copied split moves all comments exactly with preserved author/time, source hold; repeat pairing is idempotent', async () => run(async (tx,f) => {
  await hold(tx,f); const a=await add(tx,f,f.part,'Extra',f.b), b=await add(tx,f,null,'Rest',f.memberId);
  await carry(tx,f);
  expect(await parts(tx,f.transactionId)).toEqual([]);
  expect(await parts(tx,f.booked)).toEqual([a,b].map(c => ({...c,transaction_id:f.booked})).sort((x,y) => x.id.localeCompare(y.id)));
  expect(await whole(tx,f.booked)).toBeUndefined();
  const logs = await tx`select entity_id,field,old_value,new_value,source,actor from public.activity_log where entity='part_comment' and action='update' and entity_id in (${a.id},${b.id})`;
  expect(logs).toHaveLength(2); for (const l of logs) expect(l).toMatchObject({field:'transaction_id',old_value:f.transactionId,new_value:f.booked,source:'hold',actor:null});
  const before = await parts(tx,f.booked); await carry(tx,f); expect(await parts(tx,f.booked)).toEqual(before);
}));

for (const reason of ['equal sum','smaller than sum','manual category','booked split','currency mismatch'] as const) {
  it(`AC58/59: ${reason}: no parts copied, comments fold AFTER whole carry and none remain on hold`, async () => run(async (tx,f) => {
    await hold(tx,f); await add(tx,f,f.part,'Extra',f.b,'2026-01-05T00:00:00Z'); await add(tx,f,null,'Rest');
    await setWhole(tx,f,'Hold text'); await setWhole(tx,f,'Booked text',f.booked);
    if (reason === 'equal sum') await tx`update public.transactions set amount_minor=40 where id=${f.booked}`;
    if (reason === 'smaller than sum') await tx`update public.transactions set amount_minor=39 where id=${f.booked}`;
    if (reason === 'manual category') await tx`update public.transactions set category_id=${f.last},category_source='manual' where id=${f.booked}`;
    if (reason === 'booked split') { await save(tx,f,[{categoryId:f.next,amountMinor:20}],f.last,f.booked); await add(tx,f,f.next,'Keep booked',f.memberId,undefined,f.booked); }
    if (reason === 'currency mismatch') await tx`update public.transactions set currency='EUR' where id=${f.booked}`;
    const before = await parts(tx,f.booked);
    await carry(tx,f);
    await assertFold(tx,f,`Booked text\n— z blokady:\nHold text\n${f.names.remainder}: Rest\n${f.names.part}: Extra`,f.b,f.booked);
    expect(await parts(tx,f.transactionId)).toEqual([]); expect(await parts(tx,f.booked)).toEqual(before);
    if (reason === 'equal sum' || reason === 'smaller than sum') expect(await tx`select * from public.transaction_split_parts where transaction_id in (${f.transactionId},${f.booked})`).toEqual([]);
  }));
}

it('AC58/53: whole and part comments both near cap; whole carry first consumes room and accepted loss leaves no part comment', async () => run(async (tx,f) => {
  await hold(tx,f); await add(tx,f,f.part,'😀'.repeat(500),f.b); await add(tx,f,null,'😀'.repeat(500));
  await setWhole(tx,f,'H'.repeat(1990)); await setWhole(tx,f,'😀'.repeat(1980),f.booked);
  await tx`update public.transactions set category_source='manual' where id=${f.booked}`;
  await carry(tx,f);
  expect((await whole(tx,f.booked))!.body).toBe('😀'.repeat(1980)+'\n— z blokady:\n'+'H'.repeat(5)+'…');
  expect(await parts(tx,f.transactionId)).toEqual([]);
}));

for (const wholeState of ['none','hold only','booked only'] as const) it(`AC58: ${wholeState} whole comment; fold has no spurious marker or leading newline`, async () => run(async (tx,f) => {
  await hold(tx,f); await add(tx,f,f.part,'Extra'); await add(tx,f,null,'Rest');
  await tx`update public.transactions set category_source='manual' where id=${f.booked}`;
  if (wholeState === 'hold only') await setWhole(tx,f,'Hold');
  if (wholeState === 'booked only') await setWhole(tx,f,'Booked',f.booked);
  await carry(tx,f);
  const prefix = wholeState === 'none' ? '' : wholeState === 'hold only' ? 'Hold\n' : 'Booked\n';
  expect((await whole(tx,f.booked))!.body).toBe(prefix+`${f.names.remainder}: Rest\n${f.names.part}: Extra`);
}));

it('AC57–59/§4.5: switch OFF leaves exact part and whole comments on hidden hold; booked unchanged', async () => run(async (tx,f) => {
  await hold(tx,f); await add(tx,f,f.part,'Extra',f.b); await add(tx,f,null,'Rest'); await setWhole(tx,f,'Hold'); await setWhole(tx,f,'Booked',f.booked);
  await tx`update private.carry_settings set carry=false`;
  const before = await parts(tx,f.transactionId), beforeWhole = await whole(tx,f.booked), beforeHold = await whole(tx,f.transactionId);
  await carry(tx,f);
  expect(await parts(tx,f.transactionId)).toEqual(before); expect(await parts(tx,f.booked)).toEqual([]);
  expect(await whole(tx,f.booked)).toEqual(beforeWhole); expect(await whole(tx,f.transactionId)).toEqual(beforeHold);
}));

it('§6: private helpers cannot be called directly by application roles', async () => run(async (tx,f) => {
  for (const role of ['anon','authenticated','service_role'] as const) {
    await become(tx,role,role === 'authenticated' ? f.memberId : null);
    expect((await attempt(tx,sp => sp`select private.comment_with_appended('A','B')`)).code).toBe('42501');
    expect((await attempt(tx,sp => sp`select private.fold_part_comments(${f.transactionId}::uuid,'[]'::jsonb,'[]'::jsonb,0,null)`)).code).toBe('42501');
    await becomeOwner(tx);
  }
}));

it('§6 helper snapshot: a missing-category amount sorts LAST, and explicit member overrides latest author', async () => run(async (tx,f) => {
  const lines = [
    {id:crypto.randomUUID(),category:f.last,remainder:false,body:'Unknown amount',updatedBy:f.b,updatedAt:'2026-01-08T00:00:00Z'},
    {id:crypto.randomUUID(),category:f.part,remainder:false,body:'Known',updatedBy:f.memberId,updatedAt:'2026-01-01T00:00:00Z'},
  ];
  await tx`select private.fold_part_comments(${f.transactionId}::uuid,${tx.json(lines)}::jsonb,${tx.json([{categoryId:f.part,amountMinor:40}])}::jsonb,60,${f.memberId}::uuid)`;
  await assertFold(tx,f,`${f.names.part}: Known\n${f.names.last}: Unknown amount`,f.memberId);
}));

/** #106: expectations from the brief/spec, not the implementation. Invented data only.
 * All committed public fixtures are snapshot-restored after each test; invented auth users removed.
 */
import { afterAll, beforeAll, beforeEach, afterEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { bankRow, category, connect, dropUsers, realUser, seedBank, snapshotPublic, localKeys, API_URL, type Bank, type RealUser } from '../support/real-household.ts';
import { parseCursor } from '../../src/lib/transakcje/cursor.ts';
import { warsawDate } from '../../supabase/functions/_shared/calendar.ts';
const state = vi.hoisted(() => ({ client: null as unknown, step: 'aal2', member: true }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => state.client }));
vi.mock('@/lib/auth/session', () => ({ sessionStep: async () => state.step, isHouseholdMember: async () => state.member }));
import { loadPage, loadSearchSummary, loadUncategorised } from '../../src/lib/transakcje/stream.ts';
import { GET as rowsRoute } from '../../src/app/(app)/transakcje/wiersze/route.ts';
import { GET as uncategorisedRoute } from '../../src/app/(app)/transakcje/bez-kategorii/route.ts';
import { POST as bulkRoute } from '../../src/app/(app)/transakcje/zbiorcza/route.ts';
import { performBulkPick, performPick, performUndo } from '../../src/lib/transakcje/pick.ts';
import { performAddCash, performEditCash } from '../../src/lib/transakcje/cash.ts';
import { performSaveComment } from '../../src/lib/comments/save.ts';
// CZĘŚCI 3.4 (migration 20261109200600) revoked save_split from members: the member's split goes through save_czesci
// (tests/czesci-ui/split-seed.ts); the split here is a fixture, not the subject.
import { saveSplitViaClient } from "../czesci-ui/split-seed.ts";
const sql = connect();
const now = new Date('2026-10-14T10:00:00Z');
let restore: () => Promise<void>, user: RealUser, bank: Bank;
beforeAll(async () => { restore = await snapshotPublic(sql); user = await realUser(sql, {member:true, totp:true}); }, 60_000);
beforeEach(async () => { bank = await seedBank(sql); state.client = user.client; state.step='aal2'; state.member=true; });
afterEach(async () => { await restore(); });
afterAll(async () => { try { if (restore) await restore(); } finally { await dropUsers(sql, user ? [user.id] : []); await sql.end({timeout:5}); } });
const idsOf = (page: {rows: {id: string}[]}) => page.rows.map(r => r.id);
const cursor = (encoded: string | null) => { expect(encoded).not.toBeNull(); const c=parseCursor(encoded); expect(c).not.toBeNull(); return c!; };
async function many(count: number, date: string, label='Invented stream', account=bank.accountId, amount=100) {
  return (await sql<{id:string}[]>`insert into transactions (account_id,entry_reference,booking_date,transaction_date_resolved,status,amount_minor,currency,direction,raw_payload_id,merchant_display)
    select ${account}, 'invented-' || gen_random_uuid()::text, ${date}::date, ${date}::date, 'BOOK', ${amount}, 'PLN','DBIT', ${bank.rawPayloadId}, ${label} from generate_series(1,${count}) returning id`).map(r=>r.id).sort().reverse();
}
it('AC1: opening and po walk every visible row once across months; August opens at its last day', async () => {
  const oct=await many(61,'2026-10-14'), aug=await many(62,'2026-08-31'), jan=await many(5,'2026-01-01');
  const expected=[...oct,...aug,...jan];
  let page=await loadPage({}, {kind:'opening'}, now); const visited=idsOf(page);
  expect(page.previous).toBeNull(); expect(visited).toEqual(expected.slice(0,50));
  while(page.next) { page=await loadPage({}, {kind:'older',cursor:cursor(page.next)},now); expect(idsOf(page)).toEqual(expected.slice(visited.length,visited.length+50)); visited.push(...idsOf(page)); }
  expect(visited).toEqual(expected); expect(new Set(visited).size).toBe(expected.length); expect(page.next).toBeNull();
  const august=await loadPage({miesiac:'2026-08'}, {kind:'opening'}, now);
  expect(idsOf(august)).toEqual(aug.slice(0,50)); expect(august.previous).not.toBeNull();
  expect(Object.keys(august.state).sort()).toEqual(idsOf(august).sort());
});
it('AC2: przed takes the nearest 50, handles tied dates, and walks to the true top', async () => {
  const expected=[...await many(73,'2026-10-14'),...await many(82,'2026-08-31')];
  const opening=await loadPage({}, {kind:'opening'},now);
  const middle=await loadPage({}, {kind:'older',cursor:cursor(opening.next)},now);
  const bottom=await loadPage({}, {kind:'older',cursor:cursor(middle.next)},now);
  const above=await loadPage({}, {kind:'newer',cursor:cursor(bottom.previous)},now);
  expect(idsOf(above)).toEqual(expected.slice(50,100)); expect(idsOf(above).some(id=>idsOf(bottom).includes(id))).toBe(false);
  const top=await loadPage({}, {kind:'newer',cursor:cursor(above.previous)},now);
  expect(idsOf(top)).toEqual(expected.slice(0,50)); expect(top.previous).toBeNull();
});
it('AC24/AC25: merchant, description and comment search across months, Polish folds, hashtag literal', async () => {
  const a=await bankRow(sql,bank,'ŻÓŁW', {date:'2026-09-30',amount:100});
  const b=await bankRow(sql,bank,'Invented plain', {date:'2026-08-31',description:'żółw Łódź',amount:200});
  const c=await bankRow(sql,bank,'chrzciny', {date:'2026-07-31',amount:300});
  await sql`insert into transaction_comments(transaction_id,body,updated_by) values(${c},'Żółw LODZ #chrzciny',${user.id})`;
  expect(idsOf(await loadPage({q:'ZOLW'}, {kind:'opening'},now))).toEqual([a,b,c]);
  expect(idsOf(await loadPage({q:'łódź'}, {kind:'opening'},now))).toEqual([b,c]);
  expect(await loadSearchSummary({q:'ZOLW'},now)).toMatchObject({total:{count:3,net:{kind:'net',netMinor:-600}},months:{'2026-09':{count:1,net:{netMinor:-100}},'2026-08':{count:1,net:{netMinor:-200}},'2026-07':{count:1,net:{netMinor:-300}}}});
  await bankRow(sql,bank,'chrzciny', {description:'chrzciny'});
  expect(idsOf(await loadPage({q:'#chrzciny'}, {kind:'opening'},now))).toEqual([c]);
});
it('AC26/AC34: >1000 matches, summary and both page day nets cover the entire day', async () => {
  await many(1105,'2026-08-20','Invented cap');
  const first=await loadPage({q:'Invented cap'}, {kind:'opening'},now);
  const second=await loadPage({q:'Invented cap'}, {kind:'older',cursor:cursor(first.next)},now);
  expect(first.rows).toHaveLength(50); expect(second.rows).toHaveLength(50);
  expect(first.dayNets['2026-08-20']).toEqual({text:'−1\u00a0105,00 zł',outside:false});
  expect(second.dayNets['2026-08-20']).toEqual(first.dayNets['2026-08-20']);
  expect(await loadSearchSummary({q:'Invented cap'},now)).toMatchObject({total:{count:1105,net:{netMinor:-110500}},months:{'2026-08':{count:1105,net:{netMinor:-110500}}}});
  expect((await loadUncategorised({q:'Invented cap'},now)).ids).toHaveLength(1105);
  const range=await loadPage({q:'Invented cap'}, {kind:'range',from:cursor(`2026-08-20_${(await sql<{id:string}[]>`select id from transactions order by id desc`)[0]!.id}`),to:cursor(`2026-08-20_${(await sql<{id:string}[]>`select id from transactions order by id asc`)[0]!.id}`)},now);
  expect(range.rows).toHaveLength(1105);
});
it('AC26: split counts once, selected parts sum, paired/excluded/own transfers count but contribute zero; non-PLN mixed', async () => {
  const cat=await category(sql,'Invented remainder'), part=await category(sql,'Invented part'), own=await category(sql,'Invented own',{own:true});
  const split=await bankRow(sql,bank,'Invented net',{date:'2026-08-10',amount:1000,categoryId:cat});
  expect((await saveSplitViaClient(user.client, split, cat, [{categoryId:part,amountMinor:400}])).error).toBeNull();
  await bankRow(sql,bank,'Invented net',{date:'2026-08-11',amount:2000,excluded:true});
  await bankRow(sql,bank,'Invented net',{date:'2026-08-12',amount:3000,categoryId:own});
  const other=await seedBank(sql,'Invented other');
  const debit=await bankRow(sql,bank,'Invented net',{date:'2026-08-13',amount:4000});
  const credit=await bankRow(sql,other,'Invented net',{date:'2026-08-13',amount:4000,direction:'CRDT'});
  await sql`update pairing_settings set window_days=4`;
  expect((await user.client.rpc('link_own_transfer_pair',{p_transaction_id:debit,p_other_id:credit})).error).toBeNull();
  expect(await loadSearchSummary({q:'Invented net'},now)).toMatchObject({total:{count:5,net:{netMinor:-1000}}});
  expect(await loadSearchSummary({q:'Invented net',kategoria:part,od:'5'},now)).toMatchObject({total:{count:1,net:{netMinor:-400}}});
  expect(idsOf(await loadPage({q:'Invented net',kategoria:part},{kind:'opening'},now))).toEqual([split]);
  const foreign=await bankRow(sql,bank,'Invented net',{date:'2026-07-10',amount:100});
  await sql`update transactions set currency='EUR' where id=${foreign}`;
  expect(await loadSearchSummary({q:'Invented net'},now)).toMatchObject({total:{count:6,net:{kind:'mixed-currencies'},text:'—'},months:{'2026-07':{text:'—'}}});
  expect(await loadSearchSummary({q:'Invented net',miesiac:'2026-08',zakres:'miesiac'},now)).toMatchObject({total:{count:5,net:{netMinor:-1000}}});
});
it('AC31/AC33: both konto values survive page 2 and all uncategorised; supplied months open bulk and pick/undo succeeds', async () => {
  const other=await seedBank(sql,'Invented account B'), hidden=await seedBank(sql,'Invented account C');
  const expected=[...await many(55,'2026-09-30'),...await many(55,'2026-08-31','Invented stream',other.accountId)];
  await many(5,'2026-07-31','Invented stream',hidden.accountId);
  const params={konto:[bank.accountId,other.accountId]};
  const first=await loadPage(params,{kind:'opening'},now), second=await loadPage(params,{kind:'older',cursor:cursor(first.next)},now);
  expect(idsOf(second)).toEqual(expected.slice(50,100));
  const all=await loadUncategorised(params,now); expect(all).toEqual({ids:expected,months:['2026-09','2026-08']});
  const routeAll=await uncategorisedRoute(new NextRequest(`http://localhost/transakcje/bez-kategorii?konto=${bank.accountId}&konto=${other.accountId}`));
  expect(await routeAll.json()).toEqual(all);
  const opened=await bulkRoute(new NextRequest('http://localhost/transakcje/zbiorcza?miesiac=2026-09',{method:'POST',body:JSON.stringify(all)}));
  expect(opened.status).toBe(200); expect((await opened.json()).rows).toHaveLength(110);
  const cat=await category(sql,'Invented bulk');
  const picked=await performBulkPick({transactionIds:all.ids,categoryId:cat,remember:false}); expect(picked.ok).toBe(true);
  expect((await sql`select id from transactions where category_id=${cat}`).length).toBe(110);
  if(picked.ok) expect((await performUndo(picked.undo)).ok).toBe(true);
  expect(await loadUncategorised(params,now)).toEqual(all);
});
it('SQL superset: fill pages after >1000 rejected rows, visibility preserved', async () => {
  const own=await category(sql,'Invented rejected',{own:true});
  const kept=await many(65,'2026-08-01');
  const dropped=await many(1105,'2026-09-01'); await sql`update transactions set category_id=${own},category_source='manual' where id in ${sql(dropped)}`;
  const hold=await bankRow(sql,bank,'Invented pending',{date:'2026-08-02',status:'HOLD'});
  await bankRow(sql,bank,'Invented expired',{date:'2026-08-03',status:'HOLD',holdState:'expired'});
  const first=await loadPage({bez:'1'},{kind:'opening'},now); expect(idsOf(first)).toEqual([hold,...kept.slice(0,49)]);
  const last=await loadPage({bez:'1'},{kind:'older',cursor:cursor(first.next)},now); expect(idsOf(last)).toEqual(kept.slice(49)); expect(last.next).toBeNull();
});
it('opening uses Warsaw today and invalid month falls back to today; open zmienione stays a stream', async () => {
  const a=await bankRow(sql,bank,'Invented Warsaw',{date:'2026-10-14'}), b=await bankRow(sql,bank,'Invented older',{date:'2026-08-01'});
  const midnight=new Date('2026-10-13T22:30:00Z');
  expect(idsOf(await loadPage({}, {kind:'opening'},midnight))).toEqual([a,b]);
  expect(idsOf(await loadPage({miesiac:'wrong',zmienione:'1'}, {kind:'opening'},midnight))).toEqual([a,b]);
});
it('one-month mode bounds pages, range, summary and uncategorised', async () => {
  const sept=await many(55,'2026-09-30','Invented month'), aug=await many(60,'2026-08-31','Invented month'), jul=await many(5,'2026-07-31','Invented month');
  const params={miesiac:'2026-08',zakres:'miesiac',q:'Invented month'};
  const first=await loadPage(params,{kind:'opening'},now); expect(idsOf(first)).toEqual(aug.slice(0,50)); expect(first.previous).toBeNull();
  const last=await loadPage(params,{kind:'older',cursor:cursor(first.next)},now); expect(idsOf(last)).toEqual(aug.slice(50)); expect(last.next).toBeNull();
  expect(await loadSearchSummary(params,now)).toMatchObject({total:{count:60,net:{netMinor:-6000}}});
  expect(await loadUncategorised(params,now)).toEqual({ids:aug,months:['2026-08']});
  expect(idsOf(await loadPage(params,{kind:'range',from:{date:'2026-09-30',id:sept[0]!},to:{date:'2026-07-31',id:jul.at(-1)!}},now))).toEqual(aug);
});
it('multiple PostgREST or predicates AND: RPC visibility + cash/accounts + both inclusive range edges + od amount', async () => {
  const cat=await category(sql,'Invented cash category');
  const cash=await performAddCash({amount:'120',direction:'DBIT',date:'2026-08-15',categoryId:cat,note:'Invented combined'}); expect(cash.ok).toBe(true);
  const top=await bankRow(sql,bank,'Invented combined',{date:'2026-08-20',amount:10000});
  const bottom=await bankRow(sql,bank,'Invented combined',{date:'2026-08-10',amount:10000});
  await bankRow(sql,bank,'Invented combined',{date:'2026-08-30',amount:10000});
  await bankRow(sql,bank,'Invented combined',{date:'2026-08-01',amount:10000});
  await bankRow(sql,bank,'Invented combined',{date:'2026-08-14',amount:9999});
  await bankRow(sql,bank,'Invented combined',{date:'2026-08-16',amount:10000,status:'HOLD',holdState:'expired'});
  const other=await seedBank(sql); await bankRow(sql,other,'Invented combined',{date:'2026-08-17',amount:10000});
  const search=new URLSearchParams({q:'Invented combined','kursor-od':`2026-08-20_${top}`,'kursor-do':`2026-08-10_${bottom}`,od:'100'}); search.append('konto',bank.accountId); search.append('konto','gotowka');
  const response=await rowsRoute(new NextRequest(`http://localhost/transakcje/wiersze?${search}`)); expect(response.status).toBe(200);
  expect(response.headers.get('server-timing')).toMatch(/^total;dur=\d+\.\d$/);
  expect(idsOf(await response.json())).toEqual([top,cash.ok?cash.patch!.transactionId:'',bottom]);
});
it('indexed write paths: service insertion, cash add/edit, comment insert/update/delete, pick/undo remain searchable', async () => {
  const service=createClient(API_URL,localKeys().secret,{auth:{persistSession:false}});
  const inserted=await service.from('transactions').insert({account_id:bank.accountId,entry_reference:crypto.randomUUID(),transaction_date_resolved:'2026-08-01',booking_date:'2026-08-01',status:'BOOK',amount_minor:100,currency:'PLN',direction:'DBIT',raw_payload_id:bank.rawPayloadId,merchant_display:'Invented service'}).select('id').single();
  expect(inserted.error).toBeNull(); const id=inserted.data!.id;
  expect(idsOf(await loadPage({q:'Invented service'},{kind:'opening'},now))).toEqual([id]);
  // #180 S3 re-expression: each save carries the version the previous one returned (null: no comment yet).
  let seen: string | null = null;
  for(const body of ['Invented comment A','Invented comment B','']) { const saved=await performSaveComment({transactionId:id,body,expectedUpdatedAt:seen}); expect(saved.ok).toBe(true); seen=saved.ok?(saved.comment?.updatedAt??null):seen; expect(idsOf(await loadPage({q:body||'Invented comment'},{kind:'opening'},now))).toEqual(body?[id]:[]); }
  const cat=await category(sql,'Invented write'); const picked=await performPick({transactionId:id,categoryId:cat,remember:false}); expect(picked.ok).toBe(true); if(picked.ok) expect((await performUndo(picked.undo)).ok).toBe(true);
  const input={amount:'10',direction:'DBIT',date:warsawDate(new Date()),categoryId:cat,note:'Invented cash A'};
  const added=await performAddCash(input); expect(added.ok).toBe(true);
  if(added.ok) { const cash=added.patch!.transactionId; expect((await performEditCash({...input,id:cash,note:'Invented cash B'})).ok).toBe(true); expect(idsOf(await loadPage({q:'Invented cash B'},{kind:'opening'},new Date()))).toEqual([cash]); expect(idsOf(await loadPage({q:'Invented cash A'},{kind:'opening'},new Date()))).toEqual([]); }
});
for(const bad of ['','po=2026-02-30_aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','po=2026-02-01_AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA','po=2026-02-01_x),id.gt.(0','po=2026-02-01_aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa&przed=2026-02-01_aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','kursor-od=2026-02-01_aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','po=x&po=y']) it(`cursor route rejects ${bad||'absent'} before database read`, async () => {
  state.client=null;
  const response=await rowsRoute(new NextRequest(`http://localhost/transakcje/wiersze?${bad}`)); expect(response.status).toBe(400);
});
it('route guards retain 401 and 403', async () => { state.client=null; state.step='aal1'; expect((await rowsRoute(new NextRequest('http://localhost/transakcje/wiersze'))).status).toBe(401); state.step='aal2';state.member=false; expect((await rowsRoute(new NextRequest('http://localhost/transakcje/wiersze'))).status).toBe(403); });
it('one-month closed changed filter intersects every read, day net and summary',async()=> {
  const unchanged=await bankRow(sql,bank,'Invented changed',{date:'2026-08-20',amount:9900,insertedAt:new Date('2026-08-01T10:00:00Z')});
  await sql`insert into closed_months(month,closed_by,closed_at) values('2026-08-01',${user.id},'2026-09-01T10:00:00Z')`;
  const expected=await many(60,'2026-08-20','Invented changed'); await many(5,'2026-07-20','Invented changed');
  const params={miesiac:'2026-08',zmienione:'1',q:'Invented changed'};
  const page=await loadPage(params,{kind:'opening'},now); expect(idsOf(page)).toEqual(expected.slice(0,50)); expect(idsOf(page)).not.toContain(unchanged);
  expect(page.dayNets['2026-08-20']!.text).toBe('−60,00 zł');
  expect(idsOf(await loadPage(params,{kind:'older',cursor:cursor(page.next)},now))).toEqual(expected.slice(50));
  expect(idsOf(await loadPage(params,{kind:'range',from:{date:'2026-08-20',id:expected[0]!},to:{date:'2026-08-20',id:expected.at(-1)!}},now))).toEqual(expected);
  expect(await loadUncategorised(params,now)).toEqual({ids:expected,months:['2026-08']});
  expect(await loadSearchSummary(params,now)).toMatchObject({total:{count:60,net:{netMinor:-6000}}});
});
it('one-month gaps filter intersects pages, range, uncategorised, day nets and search summary',async()=> {
  const other=await seedBank(sql,'Invented gap other');
  await sql`update accounts set own_number=${'PL'+'1'.repeat(26)} where id=${bank.accountId}`;
  await sql`update accounts set own_number=${'PL'+'2'.repeat(26)} where id=${other.accountId}`;
  await sql`update bank_connections set last_successful_sync_at='2026-10-14T10:00:00Z' where id in (${bank.connectionId},${other.connectionId})`;
  await sql`update pairing_settings set window_days=4`;
  await bankRow(sql,other,'Invented coverage',{date:'2026-01-01'});
  const gaps=await many(60,'2026-08-20','Invented gaps'); await sql`update transactions set counterparty_number=${'PL'+'2'.repeat(26)} where id in ${sql(gaps)}`;
  await bankRow(sql,bank,'Invented gaps',{date:'2026-08-20',amount:9900});
  await bankRow(sql,bank,'Invented gaps',{date:'2026-07-20'});
  const params={miesiac:'2026-08','bez-pary':'1',q:'Invented gaps'};
  const page=await loadPage(params,{kind:'opening'},now); expect(idsOf(page)).toEqual(gaps.slice(0,50)); expect(page.dayNets['2026-08-20']!.text).toBe('−60,00 zł');
  expect(idsOf(await loadPage(params,{kind:'older',cursor:cursor(page.next)},now))).toEqual(gaps.slice(50));
  expect(idsOf(await loadPage(params,{kind:'range',from:{date:'2026-08-20',id:gaps[0]!},to:{date:'2026-08-20',id:gaps.at(-1)!}},now))).toEqual(gaps);
  expect(await loadUncategorised(params,now)).toEqual({ids:gaps,months:['2026-08']});
  expect(await loadSearchSummary(params,now)).toMatchObject({total:{count:60,net:{netMinor:-6000}}});
});
it('non-chronological month sorts match comments too and remain bounded to that month',async()=> {
  const target=await bankRow(sql,bank,'Invented sorted',{date:'2026-08-20'});
  const outside=await bankRow(sql,bank,'Invented sorted outside',{date:'2026-07-20'});
  await sql`insert into transaction_comments(transaction_id,body,updated_by) values(${target},'Invented sorted comment',${user.id}),(${outside},'Invented sorted comment',${user.id})`;
  for(const sort of ['kategorie','kwota-malejaco','kwota-rosnaco']) {
    const page=await loadPage({miesiac:'2026-08',sort,q:'Invented sorted comment'},{kind:'opening'},now);
    expect(idsOf(page)).toEqual([target]); expect(page.previous).toBeNull(); expect(page.next).toBeNull();
  }
});
it('uncategorised over MAX_IDS is complete; bulk refuses oversize instead of silently applying a subset',async()=> {
  const expected=await many(2001,'2026-08-20');
  const all=await loadUncategorised({},now); expect(all).toEqual({ids:expected,months:['2026-08']});
  const opened=await bulkRoute(new NextRequest('http://localhost/transakcje/zbiorcza',{method:'POST',body:JSON.stringify(all)}));
  expect(opened.status).toBe(400);
  expect((await sql`select id from transactions where category_id is not null`).length).toBe(0);
});
it('AC26: every own-transfer category is resolved beyond the 1000-row categories read cap',async()=> {
  // No category count limit is specified. Every listed own transfer must contribute zero, even
  // when its category is not in PostgREST's first 1000 category rows (trap 4 applies to every read).
  const categories=await sql<{id:string}[]>`insert into categories(name,active,is_own_transfer)
    select 'Invented category cap ' || n::text,true,true from generate_series(1,1001) n returning id`;
  await sql`insert into transactions(account_id,entry_reference,booking_date,transaction_date_resolved,status,amount_minor,currency,direction,raw_payload_id,merchant_display,category_id,category_source)
    select ${bank.accountId},'invented-category-cap-' || id::text,'2026-08-20','2026-08-20','BOOK',100,'PLN','DBIT',${bank.rawPayloadId},'Invented category cap match',id,'import' from categories where id in ${sql(categories.map(c=>c.id))}`;
  expect(await loadSearchSummary({q:'Invented category cap match'},now)).toMatchObject({total:{count:1001,net:{kind:'net',netMinor:0}},months:{'2026-08':{count:1001,net:{netMinor:0}}}});
});

/** #106 SQL contract. Invented fixtures and optional outside-repository mutations always roll back. */
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Sql, TransactionSql } from 'postgres';
import { connect, inRolledBackTransaction, seedHousehold, become, becomeOwner, attempt, type Household } from '../rls/support.ts';
import { foldForSearch, matchesSearch } from '../../supabase/functions/_shared/transactions/filter.ts';
let sql: Sql;
beforeAll(async()=> { sql=await connect(); });
afterAll(async()=> { if(sql) await sql.end({timeout:5}); });
async function run(body:(tx:TransactionSql,f:Household)=>Promise<void>) {
  await inRolledBackTransaction(sql,async tx=> {
    const mutation=process.env.LIST3A_SQL_MUTATION;
    if(mutation) { if(!mutation.startsWith('/private/tmp/list-3a-')) throw new Error('Mutation must be outside repository'); await tx.unsafe(readFileSync(mutation,'utf8')); }
    const f=await seedHousehold(tx); await body(tx,f);
  });
}
it('security: inventory pg_proc, grants and pg_policies; invoker, fixed path, fold permissions for writers', async()=>run(async(tx)=> {
  const procs=await tx`select proname,prosecdef,provolatile,proparallel,proconfig,proacl::text from pg_proc where oid in ('public.search_transactions(text)'::regprocedure,'public.fold_for_search(text)'::regprocedure) order by proname`;
  console.log('Function inventory:',JSON.stringify(procs));
  expect(procs).toMatchObject([{proname:'fold_for_search',provolatile:'i',proparallel:'s',proconfig:['search_path=""']},{proname:'search_transactions',prosecdef:false,provolatile:'s',proconfig:['search_path=""']}]);
  const policies=await tx`select tablename,policyname,roles,cmd,qual,with_check from pg_policies where schemaname='public' and tablename in ('transactions','transaction_comments') order by tablename,policyname`;
  console.log('RLS inventory:',JSON.stringify(policies)); expect(policies.length).toBeGreaterThan(0);
  for(const role of ['anon','authenticated','service_role']) {
    const [r]=await tx`select has_function_privilege(${role},'public.search_transactions(text)','EXECUTE') as search,has_function_privilege(${role},'public.fold_for_search(text)','EXECUTE') as fold`;
    expect(r).toEqual({search:role==='authenticated',fold:role!=='anon'});
  }
  const publicGrant=await tx`select p.proname from pg_proc p, lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a where p.oid in ('public.search_transactions(text)'::regprocedure,'public.fold_for_search(text)'::regprocedure) and a.grantee=0`;
  expect(publicGrant).toEqual([]);
}));
it('security: anon refused, outsider and aal1 see nothing including comment hits; aal2 member sees rows',async()=>run(async(tx,f)=> {
  await tx`insert into transaction_comments(transaction_id,body,updated_by) values(${f.transactionId},'Invented private comment',${f.memberId})`;
  for(const [role,uid,aal,allowed] of [['anon',null,'aal1',false],['authenticated',f.outsiderId,'aal2',false],['authenticated',f.memberId,'aal1',false],['authenticated',f.memberId,'aal2',true]] as const) {
    await become(tx,role,uid,aal);
    const result=await attempt(tx,sp=>sp`select id from public.search_transactions('Invented private comment')`);
    expect(result.rowCount).toBe(allowed?1:0); if(allowed) expect(result.rows[0]!.id).toBe(f.transactionId);
    await becomeOwner(tx);
  }
}));
it('folding parity: all Polish letters, mixed case, JS whitespace, NFD, digits and punctuation never lose JS matches',async()=>run(async(tx,f)=> {
  const corpus=['ąćęłńóśźż ĄĆĘŁŃÓŚŹŻ','ŻÓŁW Łódź',' \tŻółw\n\r łÓDŹ  ','#chrzciny 123 % _ \\', '1\u00a0000', '1\u202f000', 'żółw'.normalize('NFD'), 'ż'.normalize('NFD')+' '+ 'ó'.normalize('NFD'),...['\u1680','\u2000','\u2001','\u2002','\u2003','\u2004','\u2005','\u2006','\u2007','\u2008','\u2009','\u200a','\u2028','\u2029','\u205f','\u3000','\ufeff'].map(s=>'1'+s+'000')];
  for(const text of corpus) {
    const [folded]=await tx`select public.fold_for_search(${text}) as text`;
    expect(folded!.text,`fold parity ${JSON.stringify(text)}`).toBe(foldForSearch(text));
    await tx`update transactions set merchant_display=${text},description_raw=null where id=${f.transactionId}`;
    await become(tx,'authenticated',f.memberId);
    for(const query of [text,foldForSearch(text), 'ZOLW','łódź','1 000','#chrzciny','%','_','\\']) {
      const expected=matchesSearch({merchantDisplay:text,descriptionRaw:null,comment:null},foldForSearch(query));
      const rows=await tx`select id from public.search_transactions(${query}) where id=${f.transactionId}`;
      expect(rows.length>0,`${JSON.stringify(text)} / ${JSON.stringify(query)}`).toBe(expected);
    }
    await becomeOwner(tx);
  }
}));
it('search literals and field separation: percent/underscore/backslash do not act as wildcards; empty query returns nothing',async()=>run(async(tx,f)=> {
  await tx`update transactions set merchant_display='BIEDRONKA',description_raw='Kraków' where id=${f.transactionId}`;
  await become(tx,'authenticated',f.memberId);
  for(const query of ['BIEDRONKA Kraków','%','_','\\','',' \t\n','\u00a0\u202f']) expect(await tx`select id from public.search_transactions(${query}) where id=${f.transactionId}`).toEqual([]);
  await becomeOwner(tx); await tx`update transactions set description_raw='50% x_y a\\b' where id=${f.transactionId}`;
  await become(tx,'authenticated',f.memberId);
  for(const query of ['%','_','\\']) expect(await tx`select id from public.search_transactions(${query}) where id=${f.transactionId}`).toEqual([{id:f.transactionId}]);
}));
it('migration: extensions in extensions, GIN index inventory and EXPLAIN reaches all three bitmap scans',async()=>run(async(tx,f)=> {
  await tx`insert into transactions(account_id,entry_reference,booking_date,transaction_date_resolved,status,amount_minor,currency,direction,raw_payload_id,merchant_display,description_raw) select ${f.accountId},'invented-plan-' || n::text,'2026-02-03','2026-02-03','BOOK',100,'PLN','DBIT',${f.rawPayloadId},'Invented unrelated merchant ' || n::text,'Invented unrelated description ' || n::text from generate_series(1,3000) n`;
  await tx`analyze transactions`;
  expect(await tx`select e.extname,n.nspname,e.extversion from pg_extension e join pg_namespace n on n.oid=e.extnamespace where e.extname in ('unaccent','pg_trgm') order by e.extname`).toMatchObject([{extname:'pg_trgm',nspname:'extensions'},{extname:'unaccent',nspname:'extensions'}]);
  const env=await tx`select version(),datcollate,datctype from pg_database where datname=current_database()`;
  console.log('Local database:',JSON.stringify(env));
  const indexes=await tx`select indexname,indexdef from pg_indexes where schemaname='public' and indexname in ('transactions_merchant_search_idx','transactions_description_search_idx','transaction_comments_body_search_idx') order by indexname`;
  console.log('Index inventory:',JSON.stringify(indexes)); expect(indexes).toHaveLength(3);
  await tx`set local enable_seqscan=off`;
  // Nor a plain index scan: the question is whether each trigram index can serve its arm, not which
  // path the costs favour. With only seqscan off, the merchant arm was read through transactions_pkey
  // (sorted by id for the merge) whenever the table's statistics leaned that way: after earlier files'
  // committed and deleted rows in a full `npm test`, or after a VACUUM ANALYZE (2026-10-18).
  await tx`set local enable_indexscan=off`;
  // SET search_path prevents SQL-function inlining. Explain the actual stored body instead,
  // not a handwritten approximation of its UNION predicates.
  const [fn]=await tx`select prosrc from pg_proc where oid='public.search_transactions(text)'::regprocedure`;
  const plan=await tx.unsafe('explain (costs off) '+String(fn!.prosrc).replace(/\bp_query\b/g,"'wymyslony'"));
  const text=plan.map(r=>r['QUERY PLAN']).join('\n'); console.log(text);
  for(const name of ['transactions_merchant_search_idx','transactions_description_search_idx','transaction_comments_body_search_idx']) expect(text).toContain('Bitmap Index Scan on '+name);
}));
it('independent local benchmark: indexed contains over 3000 and 30000 invented rows',async()=>run(async(tx,f)=> {
  for(const size of [3000,30000]) {
    await tx`delete from transactions where entry_reference like 'invented-bench-%'`;
    await tx`insert into transactions(account_id,entry_reference,booking_date,transaction_date_resolved,status,amount_minor,currency,direction,raw_payload_id,merchant_display,description_raw)
      select ${f.accountId},'invented-bench-' || ${size}::text || '-' || n::text,'2026-02-03','2026-02-03','BOOK',100,'PLN','DBIT',${f.rawPayloadId},case when n%150=0 then 'Invented needle' else 'Invented filler ' || n::text end,'Invented title' from generate_series(1,${size}) n`;
    await tx`analyze transactions`;
    const plan=await tx.unsafe<{ 'QUERY PLAN': { 'Execution Time': number }[] }[]>("explain (analyze,format json) select id from transactions where public.fold_for_search(merchant_display) like '%needle%'");
    const count=(await tx`select count(*)::int as n from transactions where public.fold_for_search(merchant_display) like '%needle%'`)[0]!.n;
    expect(count).toBe(size===3000?20:200);
    console.log(`Indexed LIKE over ${size+1} synthetic rows: ${plan[0]!['QUERY PLAN'][0]!['Execution Time']} ms, ${count} matches`);
  }
}));
it('folding parity is ctype-independent for ordinary Polish merchant text, including ASCII I',async()=>run(async(tx)=> {
  // The design promises ctype independence and production's locale is unconfirmed. An explicit
  // call collation exercises that contract without changing the database or any table's collation.
  for(const text of ['BIEDRONKA ŻÓŁW','INTERNET ŁÓDŹ','ąćęłńóśźż ĄĆĘŁŃÓŚŹŻ']) {
    const [row]=await tx`select public.fold_for_search(${text} collate "tr-x-icu") as folded`;
    expect(row!.folded,`SQL fold under Turkish ICU for ${text}`).toBe(foldForSearch(text));
  }
}));

// Schema-only clone + source copy outside the repository. No local/production data copied.
import { cpSync, mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import postgres from 'postgres';
const root=resolve(fileURLToPath(new URL('../..',import.meta.url)));
const copy=mkdtempSync('/private/tmp/finhub-b4b2-r5-mutations-');
const db='budget_b4b2_r2_mutation',url=`postgresql://postgres:postgres@127.0.0.1:54322/${db}`;
const sql=postgres(url,{prepare:false,onnotice:()=>{}});
function docker(args,input) {
  const r=spawnSync('docker',['exec',...(input?['-i']:[]),'supabase_db_FinHubClaude',...args],{input,encoding:'utf8',maxBuffer:32*1024*1024});
  if(r.status!==0) throw new Error(`Clone command failed: ${r.stderr}`);
  return r.stdout;
}
const admin=(command)=>docker(['psql','-v','ON_ERROR_STOP=1','-U','postgres','-d','postgres','-c',command]);
function run(file,pattern,mutated=false) {
  const r=spawnSync(join(root,'node_modules/.bin/vitest'),['run',file,'-t',pattern,'--reporter=verbose','--testTimeout=15000'],{
    cwd:copy,env:{...process.env,FINHUB_B4B2_R2_DB_URL:url},encoding:'utf8',timeout:120000,maxBuffer:4*1024*1024,
  });
  const out=r.stdout+r.stderr;
  if(mutated ? r.status!==1 || !(out.includes('AssertionError') || out.includes('PostgresError: BU062') || out.includes('PostgresError: canceling statement due to statement timeout')) : r.status!==0) throw new Error(`Unexpected status ${r.status}:\n${out}`);
  if(mutated) console.log(out.split('\n').filter(l=>l.includes(' FAIL ')||l.includes('AssertionError:')||l.includes('PostgresError:')).join('\n'));
}
const file='tests/budget-b4b2/round5-total.test.ts';
let original;
async function mutate(name,pattern,change,target=file) {
  run(target,pattern);
  try {await change();run(target,pattern,true);console.log(`CAUGHT ${name}`);}
  finally {await sql.unsafe(original);}
}
try {
  const schema=docker(['pg_dump','-U','postgres','-d','postgres','--schema-only','--schema=public','--schema=auth','--no-owner','--no-publications','--no-subscriptions'])
    .split('\n').filter(l=>!l.startsWith('ALTER DEFAULT PRIVILEGES ')).join('\n');
  admin(`DROP DATABASE IF EXISTS ${db}`);admin(`CREATE DATABASE ${db}`);
  docker(['psql','-v','ON_ERROR_STOP=1','-U','postgres','-d',db,'-c','DROP SCHEMA public; CREATE SCHEMA extensions; CREATE EXTENSION unaccent SCHEMA extensions; CREATE EXTENSION pg_trgm SCHEMA extensions']);
  docker(['psql','-v','ON_ERROR_STOP=1','-U','postgres','-d',db],schema);
  mkdirSync(join(copy,'supabase/functions'),{recursive:true});mkdirSync(join(copy,'tests/rls'),{recursive:true});
  for(const p of ['src','supabase/functions/_shared','tests/support','tests/budget-b4b1','tests/budget-b4b2','tests/budget-b2']) cpSync(join(root,p),join(copy,p),{recursive:true});
  for(const p of ['vitest.config.ts','supabase/config.toml','tests/rls/support.ts']) cpSync(join(root,p),join(copy,p));
  // B2's existing test connection now resolves to the clone too, never the source DB.
  const support=join(copy,'tests/rls/support.ts');writeFileSync(support,readFileSync(support,'utf8').replace('54322/postgres','54322/'+db));
  writeFileSync(join(copy,'package.json'),'{"type":"module"}');symlinkSync(join(root,'node_modules'),join(copy,'node_modules'),'dir');
  original=(await sql`select pg_get_functiondef('public.check_budget_plan_total()'::regprocedure) as ddl`)[0].ddl;
  run(file,'round 5');
  for(const [table,pattern] of [['budget_line_months','line amount: one grosz'],['budget_item_payments','item payment: one grosz'],['budget_item_refunds','item refund: one grosz']]) {
    const ddl=(await sql`select pg_get_triggerdef(oid) as ddl from pg_trigger where tgrelid=${'public.'+table}::regclass and tgname='budget_category_needs_placement'`)[0].ddl;
    try {
      await mutate(`omit ${table} UPDATE check`,pattern,async()=>{
        await sql.unsafe(`drop trigger budget_category_needs_placement on public.${table}`);
        await sql.unsafe(ddl.replace(/AFTER INSERT OR UPDATE OF .*? ON /,'AFTER INSERT ON '));
      });
    } finally {await sql.unsafe(`drop trigger budget_category_needs_placement on public.${table}`);await sql.unsafe(ddl);}
  }
  for(const [name,from,to,pattern] of [
    ['signed rather than absolute line sum','sum(abs(m.amount_minor) + abs(m.refund_minor))','sum(m.amount_minor + m.refund_minor)','line amount: one grosz'],
    ['omit line refunds','abs(m.refund_minor)','0','line refund: one grosz'],
    ['omit item payments','sum(pay.amount_minor)','sum(0)','item payment: one grosz'],
    ['omit item refunds','sum(r.amount_minor)','sum(0)','item refund: one grosz'],
    ['loosen bound by one','v_total > 9007199254740991','v_total > 9007199254740992','one grosz beyond'],
    ['reject equality','v_total > 9007199254740991','v_total >= 9007199254740991','exact 2\\^53-1'],
    ['remove advisory lock',"perform pg_advisory_xact_lock(hashtextextended('budget_plan_total:' || v_plan::text, 0));",'null;','two distinct members'],
  ]) {
    if(!original.includes(from)) throw new Error('Mutation anchor absent: '+name);
    await mutate(name,pattern,()=>sql.unsafe(original.replace(from,to)));
  }
  const trigger=(await sql`select pg_get_triggerdef(oid) as ddl from pg_trigger where tgrelid='public.budget_item_refunds'::regclass and tgname='budget_category_needs_placement'`)[0].ddl;
  try {
    await mutate('apply I12 to postgres repairs','postgres can stage',async()=>{
      await sql`drop trigger budget_category_needs_placement on public.budget_item_refunds`;
      await sql.unsafe(trigger.replace(/ WHEN \(.*?\) EXECUTE/,' EXECUTE'));
    });
  } finally {await sql`drop trigger budget_category_needs_placement on public.budget_item_refunds`;await sql.unsafe(trigger);}
  const from="perform pg_advisory_xact_lock(hashtextextended('budget_plan_total:' || v_plan::text, 0));";
  await mutate('plan-row lock blocks B2 approval race','AC4: concurrent multirow',()=>sql.unsafe(original.replace(from,'perform 1 from public.budget_plans where id = v_plan for no key update;')),'tests/budget-b2/races.test.ts');
  console.log('12/12 round-5 mutations caught; all selected unmutated controls passed.');
} finally {
  await sql.end();rmSync(copy,{recursive:true,force:true});admin(`DROP DATABASE IF EXISTS ${db}`);
}

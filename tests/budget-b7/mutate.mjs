// Explicit verifier probes. Only /tmp source copies and budget_b7_copy are mutated.
import { cpSync,mkdtempSync,mkdirSync,readFileSync,writeFileSync,symlinkSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
const root=resolve(fileURLToPath(new URL('../..',import.meta.url)));
const temp=mkdtempSync(join(tmpdir(),'finhub-b7-'));
const db='budget_b7_copy';const url=`postgresql://postgres:postgres@127.0.0.1:54322/${db}`;
const admin=postgres('postgresql://postgres:postgres@127.0.0.1:54322/postgres',{prepare:false,onnotice:()=>{}});
let clone;
function run(file,filter){
  const result=spawnSync(join(root,'node_modules/.bin/vitest'),['run',file,'--reporter=verbose',...(filter?['-t',filter]:[])],{
    cwd:temp,encoding:'utf8',timeout:60000,env:{...process.env,FINHUB_B7_DB_URL:url},
  });
  const output=result.stdout+'\n'+result.stderr;
  writeFileSync(join(temp,'last.log'),output);
  return {status:result.status,output,failures:output.split('\n').filter(l=>l.trim().startsWith('FAIL '))};
}
function replace(source,from,to){if(source.split(from).length!==2)throw new Error('Non-unique mutation target: '+from);return source.replace(from,to);}
function caught(name,r){
  if(r.status===0||!r.failures.length||!r.output.includes('AssertionError'))throw new Error(`${name}: survived/infrastructure error\n${r.output}`);
  console.log(`${name}: CAUGHT | ${r.failures[0].trim()}`);
}
try {
  mkdirSync(join(temp,'supabase/functions'),{recursive:true});
  cpSync(join(root,'supabase/functions/_shared'),join(temp,'supabase/functions/_shared'),{recursive:true});
  cpSync(join(root,'supabase/config.toml'),join(temp,'supabase/config.toml'));
  cpSync(join(root,'src'),join(temp,'src'),{recursive:true});
  cpSync(join(root,'tests'),join(temp,'tests'),{recursive:true});
  cpSync(join(root,'vitest.config.ts'),join(temp,'vitest.config.ts'));
  writeFileSync(join(temp,'package.json'),'{"type":"module"}');
  symlinkSync(join(root,'node_modules'),join(temp,'node_modules'),'dir');
  // A schema-only clone, with original ACLs. No financial data or auth rows are copied.
  await admin.unsafe(`create database ${db}`);
  const dump=spawnSync('docker',['exec','supabase_db_FinHubClaude','pg_dump','-U','postgres','-d','postgres','--schema-only','--no-owner','--schema=public','--schema=auth','--schema=extensions','--schema=private'],{encoding:'utf8',maxBuffer:20e6});
  if(dump.status!==0)throw new Error('Schema dump failed');
  const schema=dump.stdout.replace('CREATE SCHEMA public;','').replace('CREATE SCHEMA extensions;',`CREATE SCHEMA extensions; CREATE EXTENSION pg_trgm WITH SCHEMA extensions; CREATE EXTENSION unaccent WITH SCHEMA extensions; CREATE EXTENSION pgcrypto WITH SCHEMA extensions; CREATE EXTENSION \"uuid-ossp\" WITH SCHEMA extensions;`).replace(/^ALTER DEFAULT PRIVILEGES[^;]+;/gm,'');
  const restore=spawnSync('docker',['exec','-i','supabase_db_FinHubClaude','psql','-U','postgres','-d',db,'-v','ON_ERROR_STOP=1'],{input:schema,encoding:'utf8',maxBuffer:20e6});
  if(restore.status!==0)throw new Error('Clone restore: '+restore.stderr);
  clone=postgres(url,{prepare:false,onnotice:()=>{}});
  let baseline=run('tests/budget-b7/db.test.ts','D-1|AC30 RPC|AC30c|AC30b/D-2|D-4|AC42|RLS new');
  if(baseline.status!==0)throw new Error('DB-copy baseline failed\n'+baseline.output);
  console.log('DB-copy baseline: 10 passed');
  const migration=readFileSync(join(root,'supabase/migrations/20261027130000_budget_refunds_next_year.sql'),'utf8');
  const fn=(name)=>migration.match(new RegExp(`create or replace function public\\.${name}\\([\\s\\S]*?\\n\\$\\$;`))[0];
  const save=fn('budget_save_item'),approve=fn('apply_budget_approve_request');
  const checks=[
    ['AC30 allow year Y+2','alter table public.budget_item_refunds drop constraint budget_item_refunds_year_offset_check; alter table public.budget_item_refunds add constraint budget_item_refunds_year_offset_check check(year_offset in (0,1,2));','alter table public.budget_item_refunds drop constraint budget_item_refunds_year_offset_check; alter table public.budget_item_refunds add constraint budget_item_refunds_year_offset_check check(year_offset in (0,1));','D-1 member'],
    ['AC30b omit previous-year baseline',replace(approve,'p.year in (v_plan.year - 1, v_plan.year)','p.year = v_plan.year'),approve,'AC30b/D-2'],
    ['AC30c keep refunds on inflow',replace(save,"if p_item ->> 'kind' = 'wydatek' then",'if true then'),save,'AC30c'],
    ['D-1 allow inflow refund insert','alter table public.budget_item_refunds disable trigger budget_item_refunds_guard;','alter table public.budget_item_refunds enable trigger budget_item_refunds_guard;','D-1 postgres'],
    ['D-4 fail if previous plan missing',replace(approve,"  if v_plan.status = 'approved' then", "  if not exists(select 1 from public.budget_plans where year=v_plan.year-1) then raise exception 'missing previous plan'; end if;\n  if v_plan.status = 'approved' then"),approve,'D-4 approval succeeds with no-previous-plan'],
  ];
  // Discover the actual row-validation trigger name, not a guessed implementation name.
  const triggers=await clone`select tgname from pg_trigger where tgrelid='public.budget_item_refunds'::regclass and not tgisinternal`;
  const guard=triggers.find(t=>t.tgname.includes('guard'))?.tgname;
  if(!guard)throw new Error('Refund guard trigger not found');
  for(let [name,broken,original,filter] of checks){
    broken=broken.replaceAll('budget_item_refunds_guard',guard);original=original.replaceAll('budget_item_refunds_guard',guard);
    try{await clone.unsafe(broken);caught(name,run('tests/budget-b7/db.test.ts',filter));}
    finally{await clone.unsafe(original);}
  }
  // Round 2: preserve each fix's passing baseline, then revert that fix only in the disposable copy.
  baseline=run('tests/budget-b7/db.test.ts','AC30a/B4b|I12 refund');
  if(baseline.status!==0)throw new Error('Round-2 bound baseline failed\n'+baseline.output);
  console.log('Round-2 DB-copy baseline: 8 passed');
  const originalBound=fn('check_budget_plan_total');
  const oldMigration=readFileSync(join(root,'supabase/migrations/20261024140000_budget_edits.sql'),'utf8');
  const oldBound=oldMigration.match(/create function public\.check_budget_plan_total\([\s\S]*?\n\$\$;/)[0].replace('create function','create or replace function');
  try {
    await clone.unsafe(oldBound);
    caught('R2 finding 3 revert cross-plan bound',run('tests/budget-b7/db.test.ts','AC30a/B4b over-bound cross-plan'));
  } finally { await clone.unsafe(originalBound); }
  const pure='tests/budget-b7/refund-year.test.ts';baseline=run(pure);if(baseline.status!==0)throw new Error(baseline.output);
  console.log('Source-copy baseline: 4 passed');
  for(const [name,file,from,to,filter] of [
    ['AC30a count Y+1 refund in Y','supabase/functions/_shared/budget/refund-year.ts','return planYear + refundYearOffset(refund);','return planYear;','AC30a'],
    ['D-2 wrong resolved year','supabase/functions/_shared/budget/refund-year.ts','return planYear + refundYearOffset(refund);','return planYear + refundYearOffset(refund) + 1;','D-2'],
    ['D-3 overdue ignores refund year','supabase/functions/_shared/budget/items.ts','isBefore(refundYear(planYear, refund), refund.month, today)','isBefore(planYear, refund.month, today)','D-3'],
    ['AC48 suggestions drop year offset','supabase/functions/_shared/budget/prefill.ts','({ month, amountMinor, yearOffset }) => ({ month, amountMinor, yearOffset })','({ month, amountMinor }) => ({ month, amountMinor })','AC48'],
    ['§4.10 no-plan loses refunds','src/lib/budget/month.ts','if (plan === null && previous === undefined)','if (plan === null)','§4.10 no-plan month'],
    ['§4.10 E3 drops previous-year refund','src/lib/budget/pin-picker.ts','return !item.suggestion && item.kind === "wydatek" && refunds!.some','return false && !item.suggestion && item.kind === "wydatek" && refunds!.some','§4.10 E3'],
  ]){
    const path=join(temp,file),original=readFileSync(path,'utf8');
    const test=file.startsWith('src/')?'tests/budget-b7/loader.test.ts':pure;
    if(file.startsWith('src/')){const b=run(test,filter);if(b.status!==0)throw new Error('Picker baseline\n'+b.output);}
    try{writeFileSync(path,replace(original,from,to));caught(name,run(test,filter));}finally{writeFileSync(path,original);}
  }
  for(const [name,file,test,filter] of [
    ['R2 finding 1 revert E1 year handling','src/lib/budget/screen.ts','tests/budget-b7/screen-refunds.test.ts',undefined],
    ['R2 finding 2 revert overdue reach-back','src/lib/budget/month.ts','tests/budget-b7/loader.test.ts','§4.8/D-3 current month still lists'],
  ]) {
    const path=join(temp,file),original=readFileSync(path,'utf8');
    baseline=run(test,filter);if(baseline.status!==0)throw new Error('Round-2 source baseline failed\n'+baseline.output);
    console.log(name+': clean-copy baseline passed');
    const old=spawnSync('git',['show',`0ea3353:${file}`],{cwd:root,encoding:'utf8'});
    if(old.status!==0)throw new Error('Cannot read round-1 source');
    try{writeFileSync(path,old.stdout);caught(name,run(test,filter));}finally{writeFileSync(path,original);}
  }
  console.log('Mutations caught: 14/14 (3 round-2 fix reverts, 11 original criteria)');
} finally {
  if(clone)await clone.end({timeout:5});
  await admin.unsafe(`drop database if exists ${db} with (force)`);await admin.end({timeout:5});
  rmSync(temp,{recursive:true,force:true});
}

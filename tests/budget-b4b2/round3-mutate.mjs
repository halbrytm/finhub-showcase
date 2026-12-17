// Verifier mutations: schema-only database clone and source copy outside the repository. No data copied.
import { cpSync, mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import postgres from 'postgres';
const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const copy = mkdtempSync('/private/tmp/finhub-b4b2-r3-mutations-');
const url = 'postgresql://postgres:postgres@127.0.0.1:54322/budget_b4b2_r2_mutation';
const sql = postgres(url, { prepare: false, onnotice: () => {} });
function docker(args, input) {
  const r = spawnSync('docker', ['exec', ...(input ? ['-i'] : []), 'supabase_db_FinHubClaude', ...args], { input, encoding:'utf8', maxBuffer:32*1024*1024 });
  if (r.status !== 0) throw new Error(`Local mutation setup/cleanup failed: ${r.stderr}`);
  return r.stdout;
}
const admin = (...commands) => docker(['psql','-v','ON_ERROR_STOP=1','-U','postgres','-d','postgres', ...commands.flatMap(c => ['-c',c])]);
function run(file, test, mutated) {
  const r = spawnSync(join(root,'node_modules/.bin/vitest'), ['run',`tests/budget-b4b2/${file}`,'-t',test,'--reporter=verbose'], {
    cwd:copy, env:{...process.env,FINHUB_B4B2_R2_DB_URL:url}, encoding:'utf8', timeout:120000,
  });
  const out = r.stdout + r.stderr;
  if (mutated ? r.status !== 1 || !(out.includes('AssertionError') || out.includes('PostgresError: BU062')) : r.status !== 0) throw new Error(`Unexpected mutation result ${r.status}:\n${out}`);
}
async function triggerMutation(name, table, test, replacement) {
  run('round3-invariants.test.ts',test,false);
  const [r] = await sql`select pg_get_triggerdef(oid) as ddl from pg_trigger where tgrelid=${`public.${table}`}::regclass and tgname='budget_category_needs_placement'`;
  if (!r) throw new Error('Missing mutation anchor');
  try {
    await sql.unsafe(`drop trigger budget_category_needs_placement on public.${table}`);
    await sql.unsafe(replacement);
    run('round3-invariants.test.ts',test,true);
    console.log(`CAUGHT ${name} -> ${test}`);
  } finally {
    await sql.unsafe(`drop trigger budget_category_needs_placement on public.${table}`);
    await sql.unsafe(r.ddl);
  }
}
async function functionMutation(name, file, test, change) {
  run(file,test,false);
  const [r] = await sql`select pg_get_functiondef('public.check_budget_category_placed()'::regprocedure) as ddl`;
  const changed = change(r.ddl);
  if (changed === r.ddl) throw new Error('Missing mutation anchor');
  try {
    await sql.unsafe(changed); run(file,test,true);
    console.log(`CAUGHT ${name} -> ${test}`);
  } finally { await sql.unsafe(r.ddl); }
}
try {
  const schema = docker(['pg_dump','-U','postgres','-d','postgres','--schema-only','--schema=public','--schema=auth','--no-owner','--no-publications','--no-subscriptions'])
    .split('\n').filter(l => !l.startsWith('ALTER DEFAULT PRIVILEGES ')).join('\n');
  admin('DROP DATABASE IF EXISTS budget_b4b2_r2_mutation','CREATE DATABASE budget_b4b2_r2_mutation');
  docker(['psql','-v','ON_ERROR_STOP=1','-U','postgres','-d','budget_b4b2_r2_mutation','-c',
    'DROP SCHEMA public; CREATE SCHEMA extensions; CREATE EXTENSION unaccent SCHEMA extensions; CREATE EXTENSION pg_trgm SCHEMA extensions']);
  docker(['psql','-v','ON_ERROR_STOP=1','-U','postgres','-d','budget_b4b2_r2_mutation'],schema);
  mkdirSync(join(copy,'supabase/functions'),{recursive:true}); mkdirSync(join(copy,'tests/rls'),{recursive:true});
  for (const p of ['src','supabase/functions/_shared','tests/support','tests/budget-b4b1','tests/budget-b4b2','tests/budget-b2']) cpSync(join(root,p),join(copy,p),{recursive:true});
  for (const p of ['vitest.config.ts','supabase/config.toml','tests/rls/support.ts']) cpSync(join(root,p),join(copy,p));
  writeFileSync(join(copy,'package.json'),'{"type":"module"}'); symlinkSync(join(root,'node_modules'),join(copy,'node_modules'),'dir');
  await triggerMutation('omit membership INSERT event','budget_drobne_members','membership INSERT without Drobne line is BU062',
    "CREATE CONSTRAINT TRIGGER budget_category_needs_placement AFTER DELETE ON public.budget_drobne_members DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (current_user = 'authenticated') EXECUTE FUNCTION public.check_budget_category_placed()");
  await triggerMutation('omit counted side INSERT event','budget_category_sides','side INSERT replacing outside without placement is deferred BU062',
    "CREATE CONSTRAINT TRIGGER budget_category_needs_placement AFTER UPDATE OF side ON public.budget_category_sides DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (current_user = 'authenticated' and new.side in ('wydatki','przychody')) EXECUTE FUNCTION public.check_budget_category_placed()");
  await functionMutation('omit Drobne DELETE obligation','round3-invariants.test.ts','Drobne DELETE with remaining members',
    ddl => ddl.replace('if v_category is null then', 'if v_category is null then return null;'));
  await functionMutation('omit membership FOR SHARE lock','round3-races.test.ts','membership commit holds SHARE',
    ddl => ddl.replace('for share;', ';'));
  await triggerMutation('make line DELETE obligation immediate','budget_lines','Drobne DELETE with new Drobne ends legal',
    "CREATE CONSTRAINT TRIGGER budget_category_needs_placement AFTER DELETE ON public.budget_lines DEFERRABLE INITIALLY IMMEDIATE FOR EACH ROW WHEN (current_user = 'authenticated') EXECUTE FUNCTION public.check_budget_category_placed()");
  console.log('5/5 round-3 mutations caught by test failures; every selected unmutated baseline passed.');
} finally {
  await sql.end(); rmSync(copy,{recursive:true,force:true});
  admin('DROP DATABASE IF EXISTS budget_b4b2_r2_mutation');
}

// Verifier mutations: schema-only database clone and source copy outside the repository. No data copied.
import { cpSync, mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import postgres from 'postgres';
const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const copy = mkdtempSync('/private/tmp/finhub-b4b2-r4-mutations-');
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
  run('round4-matrix.test.ts',test,false);
  const [r] = await sql`select pg_get_triggerdef(oid) as ddl from pg_trigger where tgrelid=${`public.${table}`}::regclass and tgname='budget_category_needs_placement'`;
  if (!r) throw new Error('Missing mutation anchor');
  try {
    await sql.unsafe(`drop trigger budget_category_needs_placement on public.${table}`);
    await sql.unsafe(replacement);
    run('round4-matrix.test.ts',test,true);
    console.log(`CAUGHT ${name} -> ${test}`);
  } finally {
    await sql.unsafe(`drop trigger budget_category_needs_placement on public.${table}`);
    await sql.unsafe(r.ddl);
  }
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
  await triggerMutation('omit plan INSERT obligation','budget_plans','bare plan INSERT cannot commit',
    "CREATE CONSTRAINT TRIGGER budget_category_needs_placement AFTER UPDATE ON public.budget_plans DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (current_user = 'authenticated') EXECUTE FUNCTION public.check_budget_category_placed()");
  await triggerMutation('omit line INSERT obligation','budget_lines','replacement line with',
    "CREATE CONSTRAINT TRIGGER budget_category_needs_placement AFTER DELETE ON public.budget_lines DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (current_user = 'authenticated') EXECUTE FUNCTION public.check_budget_category_placed()");
  await triggerMutation('omit side DELETE obligation','budget_category_sides','side DELETE without replacement',
    "CREATE CONSTRAINT TRIGGER budget_category_needs_placement AFTER INSERT OR UPDATE OF side ON public.budget_category_sides DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (current_user = 'authenticated') EXECUTE FUNCTION public.check_budget_category_placed()");
  await triggerMutation('make plan completeness immediate','budget_plans','SQL member write matrix.*budget_plans INSERT',
    "CREATE CONSTRAINT TRIGGER budget_category_needs_placement AFTER INSERT ON public.budget_plans DEFERRABLE INITIALLY IMMEDIATE FOR EACH ROW WHEN (current_user = 'authenticated') EXECUTE FUNCTION public.check_budget_category_placed()");
  await triggerMutation('make line completeness immediate','budget_lines','SQL member write matrix.*budget_lines DELETE',
    "CREATE CONSTRAINT TRIGGER budget_category_needs_placement AFTER INSERT OR DELETE ON public.budget_lines DEFERRABLE INITIALLY IMMEDIATE FOR EACH ROW WHEN (current_user = 'authenticated') EXECUTE FUNCTION public.check_budget_category_placed()");
  await triggerMutation('make side completeness immediate','budget_category_sides','SQL member write matrix.*budget_category_sides DELETE',
    "CREATE CONSTRAINT TRIGGER budget_category_needs_placement AFTER INSERT OR UPDATE OF side OR DELETE ON public.budget_category_sides DEFERRABLE INITIALLY IMMEDIATE FOR EACH ROW WHEN (current_user = 'authenticated') EXECUTE FUNCTION public.check_budget_category_placed()");
  await triggerMutation('apply new member-only checks to postgres repairs','budget_plans','postgres can stage a bare plan',
    "CREATE CONSTRAINT TRIGGER budget_category_needs_placement AFTER INSERT ON public.budget_plans DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.check_budget_category_placed()");
  console.log('7/7 round-4 mutations caught; every selected unmutated baseline passed.');
} finally {
  await sql.end(); rmSync(copy,{recursive:true,force:true});
  admin('DROP DATABASE IF EXISTS budget_b4b2_r2_mutation');
}

// Explicit verifier-only mutation runner. SQL mutations touch ONLY a disposable schema-copy
// database; source mutations touch ONLY a throwaway directory outside the repository.
import { cpSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import postgres from 'postgres';
const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const copy = mkdtempSync('/private/tmp/finhub-b4b2-r2-mutations-');
const url = 'postgresql://postgres:postgres@127.0.0.1:54322/budget_b4b2_r2_mutation';
const sql = postgres(url, { prepare: false, onnotice: () => {} });
let caught = 0;
function docker(args, input) {
  const r = spawnSync('docker', ['exec', ...(input ? ['-i'] : []), 'supabase_db_FinHubClaude', ...args], {
    input, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
  });
  if (r.status !== 0) throw new Error(`Local mutation setup/cleanup failed: ${r.stderr}`);
  return r.stdout;
}
const admin = (...commands) => docker(['psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres', ...commands.flatMap(c => ['-c', c])]);
const run = (file, test, mutation = true) => {
  const r = spawnSync(join(root, 'node_modules/.bin/vitest'), ['run', `tests/budget-b4b2/${file}`, '-t', test, '--reporter=verbose'], {
    cwd: copy, env: { ...process.env, FINHUB_B4B2_R2_DB_URL: url }, encoding: 'utf8', timeout: 120000,
  });
  const out = r.stdout + r.stderr;
  if (mutation ? r.status !== 1 || !out.includes('FAIL ') : r.status !== 0) throw new Error(`Unexpected result (${r.status}):\n${out}`);
  return out;
};
try {
  // No table data is copied. Preserve existing object ACLs; omit only ownership and default ACLs
  // for Supabase-managed roles, which local postgres cannot assume. Each selected baseline below
  // must pass against this copy before its trigger is changed.
  const schema = docker(['pg_dump', '-U', 'postgres', '-d', 'postgres', '--schema-only', '--schema=public', '--schema=auth', '--no-owner', '--no-publications', '--no-subscriptions'])
    .split('\n').filter(line => !line.startsWith('ALTER DEFAULT PRIVILEGES ')).join('\n');
  admin('DROP DATABASE IF EXISTS budget_b4b2_r2_mutation', 'CREATE DATABASE budget_b4b2_r2_mutation');
  docker(['psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'budget_b4b2_r2_mutation', '-c',
    'DROP SCHEMA public; CREATE SCHEMA extensions; CREATE EXTENSION unaccent SCHEMA extensions; CREATE EXTENSION pg_trgm SCHEMA extensions']);
  docker(['psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'budget_b4b2_r2_mutation'], schema);
  mkdirSync(join(copy, 'supabase/functions'), { recursive: true }); mkdirSync(join(copy, 'tests/rls'), { recursive: true });
  for (const p of ['src', 'supabase/functions/_shared', 'tests/support', 'tests/budget-b4b1', 'tests/budget-b4b2', 'tests/budget-b2'])
    cpSync(join(root, p), join(copy, p), { recursive: true });
  for (const p of ['vitest.config.ts', 'supabase/config.toml', 'tests/rls/support.ts']) cpSync(join(root, p), join(copy, p));
  writeFileSync(join(copy, 'package.json'), '{"type":"module"}'); symlinkSync(join(root, 'node_modules'), join(copy, 'node_modules'), 'dir');
  const mutations = [
    ['omit refunded INSERT guard', 'budget_lines', 'budget_lines_refund_side_insert', 'INSERT refunded on przychody'],
    ['omit Drobne INSERT guard', 'budget_drobne_members', 'budget_drobne_members_side_insert', 'INSERT drobne on przychody'],
    ['omit category-line DELETE check', 'budget_lines', 'budget_category_needs_placement', 'DELETE only category line on wydatki'],
    ['omit membership DELETE check', 'budget_drobne_members', 'budget_category_needs_placement', 'DELETE only membership'],
    ['omit side UPDATE check', 'budget_category_sides', 'budget_category_needs_placement', 'side outside → wydatki'],
    ['check owner repairs too', 'budget_lines', 'budget_category_needs_placement', 'postgres repair/import',
      'CREATE CONSTRAINT TRIGGER budget_category_needs_placement AFTER DELETE ON public.budget_lines DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.check_budget_category_placed()'],
    ['make placement check immediate', 'budget_lines', 'budget_category_needs_placement', 'hand move:',
      "CREATE CONSTRAINT TRIGGER budget_category_needs_placement AFTER DELETE ON public.budget_lines NOT DEFERRABLE FOR EACH ROW WHEN (current_user = 'authenticated') EXECUTE FUNCTION public.check_budget_category_placed()"],
  ];
  for (const [name, table, trigger, test, replacement] of mutations) {
    run('round2-invariants.test.ts', test, false);
    const [r] = await sql`select pg_get_triggerdef(oid) as ddl from pg_trigger where tgrelid=${`public.${table}`}::regclass and tgname=${trigger}`;
    if (!r) throw new Error(`Missing trigger: ${trigger}`);
    try {
      await sql.unsafe(`DROP TRIGGER ${trigger} ON public.${table}`);
      if (replacement) await sql.unsafe(replacement);
      run('round2-invariants.test.ts', test); caught++;
      console.log(`CAUGHT ${name} -> round2-invariants.test.ts / ${test}`);
    } finally {
      await sql.unsafe(`DROP TRIGGER IF EXISTS ${trigger} ON public.${table}`);
      await sql.unsafe(r.ddl);
    }
  }
  // These action probes retain real local auth and fixture cleanup. They run serially, with no
  // other suite using the main local DB. Only the copied TS file is changed.
  for (const [name, from, to, test] of [
    ['drop BU062 invalid mapping', ' || code === "BU062"', '', 'member: BU062'],
    ['drop deadlock retry mapping', 'code === "40P01" || ', '', 'member: 40P01'],
  ]) {
    run('actions.test.ts', test, false);
    const path = join(copy, 'src/lib/budget/edit.ts'), original = readFileSync(path, 'utf8');
    if (!original.includes(from)) throw new Error('Missing mutation anchor');
    try {
      writeFileSync(path, original.replace(from, to));
      const out = run('actions.test.ts', test);
      if (!out.includes('AssertionError')) throw new Error(`Not caught by an assertion:\n${out}`);
      caught++; console.log(`CAUGHT ${name} -> actions.test.ts / ${test}`);
    } finally { writeFileSync(path, original); }
  }
  console.log(`${caught}/9 mutations caught; every selected unmutated baseline passed.`);
} finally {
  await sql.end(); rmSync(copy, { recursive: true, force: true });
  admin('DROP DATABASE IF EXISTS budget_b4b2_r2_mutation');
}

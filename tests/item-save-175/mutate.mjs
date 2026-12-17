// #175 verifier mutation probes. Not a test file (no .test.ts): run with `node tests/item-save-175/mutate.mjs`.
// TS mutants: a copy of src/, tests/, supabase/functions/_shared and vitest.config.ts in a temp dir, mutated
// there; the repository is never written. SQL mutants: `create or replace` of budget_save_item on the LOCAL
// stack only, the migration's own function re-applied in `finally` (and the verifier runs db:reset after).
import { cpSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const temp = mkdtempSync(join(tmpdir(), 'finhub-175-'));
const db = postgres('postgresql://postgres:postgres@127.0.0.1:54322/postgres', { prepare: false, onnotice: () => {} });
const results = [];

function run(cwd, files, filter) {
  const r = spawnSync(join(root, 'node_modules/.bin/vitest'), ['run', ...files, '--reporter=verbose', ...(filter ? ['-t', filter] : [])],
    { cwd, encoding: 'utf8', timeout: 240000, env: process.env });
  const output = r.stdout + '\n' + r.stderr;
  return { status: r.status, output, failures: output.split('\n').filter(l => l.trim().startsWith('×')).map(l => l.trim()) };
}
function replace(source, from, to) {
  if (source.split(from).length !== 2) throw new Error('Non-unique mutation target: ' + from);
  return source.replace(from, to);
}
function record(name, r) {
  const ok = r.status !== 0 && r.failures.length > 0;
  results.push([name, ok ? 'CAUGHT' : 'SURVIVED', r.failures.length]);
  console.log(`${name}: ${ok ? 'CAUGHT' : 'SURVIVED'} (${r.failures.length} failing)`);
  for (const f of r.failures.slice(0, 4)) console.log('    ' + f);
  if (!ok) console.log(r.output.split('\n').slice(-25).join('\n'));
}

if (process.argv.includes('--e2e')) {
  // The browser test against S1 (key ignored in the database): it must see the second item.
  const migration = readFileSync(join(root, 'supabase/migrations/20261030130000_budget_item_creation_key.sql'), 'utf8');
  const fn = migration.match(/create or replace function public\.budget_save_item\([\s\S]*?\n\$\$;/)[0];
  try {
    await db.unsafe(replace(fn, "coalesce((p_item ->> 'creationKey')::uuid, gen_random_uuid())", 'gen_random_uuid()'));
    const r = spawnSync(join(root, 'node_modules/.bin/playwright'), ['test', 'tests/e2e/miesiac.spec.ts', '-g', '#175', '--project=webkit-iphone'], { cwd: root, encoding: 'utf8', timeout: 590000 });
    console.log((r.stdout + r.stderr).split('\n').filter(l => /✓|✘|passed|failed|Expected|Received|toHaveLength|Error/.test(l)).slice(0, 20).join('\n'));
    console.log(`E2E vs S1: ${r.status !== 0 ? 'CAUGHT' : 'SURVIVED'}`);
  } finally { try { await db.unsafe(fn); } catch { /* teardown reset the stack */ } await db.end({ timeout: 5 }); rmSync(temp, { recursive: true, force: true }); }
  process.exit(0);
}

try {
  // ---------- TS mutants on a copy ----------
  mkdirSync(join(temp, 'supabase/functions'), { recursive: true });
  cpSync(join(root, 'supabase/functions/_shared'), join(temp, 'supabase/functions/_shared'), { recursive: true });
  cpSync(join(root, 'supabase/config.toml'), join(temp, 'supabase/config.toml'));
  cpSync(join(root, 'src'), join(temp, 'src'), { recursive: true });
  cpSync(join(root, 'tests'), join(temp, 'tests'), { recursive: true });
  cpSync(join(root, 'vitest.config.ts'), join(temp, 'vitest.config.ts'));
  cpSync(join(root, 'tsconfig.json'), join(temp, 'tsconfig.json'));
  writeFileSync(join(temp, 'package.json'), '{"type":"module"}');
  symlinkSync(join(root, 'node_modules'), join(temp, 'node_modules'), 'dir');
  const FORM = 'src/components/budget-item/item-form.tsx', ITEMS = 'src/lib/budget/items.ts';
  const ts = ['tests/item-save-175/form.test.ts', 'tests/item-save-175/action.test.ts'];
  const base = run(temp, ts);
  if (base.status !== 0) throw new Error('copy baseline failed\n' + base.output);
  console.log('copy baseline: form + action pass');
  const tsMutants = [
    ['F1 new key on every send (no ref)', FORM, 'creationKey: creationKey.current ??= crypto.randomUUID()', 'creationKey: crypto.randomUUID()'],
    ['F2 key never sent', FORM, '? { planId: plan.id, creationKey: creationKey.current ??= crypto.randomUUID() }', '? { planId: plan.id }'],
    ['F3 key also sent on an edit', FORM, ': { id: item.id }),', ': { id: item.id, creationKey: creationKey.current ??= crypto.randomUUID() }),'],
    ['F4 key reset after a failed save', FORM, "      default:\n        failed(SAVE_NOT_SENT, true);", "      default:\n        creationKey.current = null;\n        failed(SAVE_NOT_SENT, true);"],
    ['A1 performSaveItem drops the key', ITEMS, '...(creationKey === undefined ? {} : { creationKey }),', ''],
    ['A2 performSaveItem accepts a non-uuid key', ITEMS, '|| !(creationKey === undefined || isUuid(creationKey))', ''],
  ];
  for (const [name, file, from, to] of tsMutants) {
    const original = readFileSync(join(temp, file), 'utf8');
    try { writeFileSync(join(temp, file), replace(original, from, to)); record(name, run(temp, ts)); }
    finally { writeFileSync(join(temp, file), original); }
  }

  // ---------- SQL mutants on the local stack ----------
  const migration = readFileSync(join(root, 'supabase/migrations/20261030130000_budget_item_creation_key.sql'), 'utf8');
  const fn = migration.match(/create or replace function public\.budget_save_item\([\s\S]*?\n\$\$;/)[0];
  const sql = ['tests/item-save-175/rpc.test.ts', 'tests/item-save-175/race.test.ts', 'tests/item-save-175/action.test.ts'];
  const sqlMutants = [
    ['S1 key ignored (gen_random_uuid always)', replace(fn, "coalesce((p_item ->> 'creationKey')::uuid, gen_random_uuid())", 'gen_random_uuid()')],
    ['S2 no ON CONFLICT (primary key raises on resend)', replace(fn, '    on conflict (id) do nothing\n', '')],
    ['S3 replay falls through and appends children', replace(fn, "      set constraints public.budget_items_need_payment immediate;\n      return v_id;\n    end if;\n  else", "    end if;\n  else")],
    ['S4 replay lookup ignores plan_id', replace(fn, "\n         and i.plan_id = (p_item ->> 'planId')::uuid;", ';')],
    ['S5 non-uuid key not refused with BU053', replace(fn, "\n     or (jsonb_typeof(p_item -> 'creationKey') = 'string' and (p_item ->> 'creationKey') !~ v_uuid) then", ' then')],
    ['S6 replay overwrites (last write wins)', replace(fn, "      -- Do not append payments or refunds on replay.", "      update public.budget_items set name = p_item ->> 'name' where id = v_id;\n      -- Do not append payments or refunds on replay.")],
    ['S7 check-then-insert instead of ON CONFLICT', replace(replace(fn, '    on conflict (id) do nothing\n', ''),
      '    insert into public.budget_items (id, plan_id, name, kind, category_id, suggestion)',
      "    select i.id into v_id from public.budget_items i where i.id = (p_item ->> 'creationKey')::uuid and i.plan_id = (p_item ->> 'planId')::uuid;\n    if found then set constraints public.budget_items_need_payment immediate; return v_id; end if;\n    insert into public.budget_items (id, plan_id, name, kind, category_id, suggestion)")],
  ];
  for (const [name, broken] of sqlMutants) {
    try { await db.unsafe(broken); record(name, run(root, sql)); }
    finally { await db.unsafe(fn); }
  }
  const after = run(root, sql);
  console.log(`restored function: ${after.status === 0 ? 'suite passes again' : 'SUITE STILL FAILING'}`);
} finally {
  await db.end({ timeout: 5 });
  rmSync(temp, { recursive: true, force: true });
  console.log(JSON.stringify(results));
}

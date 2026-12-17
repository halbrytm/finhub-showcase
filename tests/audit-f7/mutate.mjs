/** Break source copies only, outside the repository; invented local fixtures clean themselves up. */
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const dir = mkdtempSync(join(tmpdir(), 'finhub-f7-'));
const originals = Object.fromEntries(['month.ts', 'assemble.ts'].map(f => [f, readFileSync(join(root, 'src/lib/budget', f), 'utf8')]));
const cases = [
  ['Z1 omit no-refund reach-back', 'month.ts', 'for (const item of previousItems)', 'for (const item of [])', 'no-refund expense'],
  ['Z1 limit carry to January', 'month.ts', 'readPreviousItems(supabase, previous, month === currentMonth)', 'readPreviousItems(supabase, previous, month === currentMonth && monthNumber === 1)', 'no-refund expense'],
  ['Z2 lose manual-realised embed', 'month.ts', ', budget_item_realised(item_id)', '', 'partial payment remains'],
  ['Z2/Z5 read previous items on non-current months', 'month.ts', 'readPreviousItems(supabase, previous, month === currentMonth)', 'readPreviousItems(supabase, previous, true)', 'suggestions, realised'],
  ['Z3 remove existing refund carry', 'month.ts', 'readPreviousRefunds(supabase, previous),', 'Promise.resolve([]),', 'historical no-pin refund'],
  ['Z4 duplicate an item from two selection paths', 'month.ts', 'items: [...items.values()], payments, refunds, pins, flags, baseline,', 'items: [...items.values(), ...previousItems], payments, refunds, pins, flags, baseline,', 'refund-in-month, overdue-refund'],
  ['Z4 count previous payments in this year', 'assemble.ts', 'input.items.filter((row) => row.plan_id === input.plan!.id)', 'input.items', 'no-refund expense'],
  ['Z5 silently truncate at 1000', 'month.ts', 'if (page.length < PAGE) return rows;', 'if (page.length <= PAGE) return rows;', '1001st item'],
  ['Z5 introduce N+1 progress reads', 'month.ts', 'const IDS = 100;', 'const IDS = 1;', 'bounded small read'],
];
function run(filter) {
  return spawnSync(join(root, 'node_modules/.bin/vitest'), ['run', 'tests/audit-f7/loader.test.ts', '--reporter=verbose', ...(filter ? ['-t', filter] : [])], {
    cwd: root, encoding: 'utf8', timeout: 60000,
    env: { ...process.env, FINHUB_F7_LOADER_COPY: join(dir, 'month.ts') },
  });
}
try {
  for (const [file, content] of Object.entries(originals)) writeFileSync(join(dir, file), content);
  const baseline = run();
  if (baseline.status !== 0) throw new Error('External-copy baseline failed\n' + baseline.stdout + baseline.stderr);
  console.log('External-copy baseline: ' + baseline.stdout.split('\n').find(l => /^\s*Tests\s/.test(l))?.trim());
  let caught = 0;
  for (const [name, file, from, to, filter] of cases) {
    if (originals[file].split(from).length !== 2) throw new Error('Mutation anchor is not unique: ' + name);
    writeFileSync(join(dir, file), originals[file].replace(from, to));
    let result;
    try { result = run(filter); } finally { writeFileSync(join(dir, file), originals[file]); }
    const output = result.stdout + '\n' + result.stderr;
    const fail = output.split('\n').find(l => l.trim().startsWith('FAIL ') && l.includes('.test.ts >'));
    const assertion = output.split('\n').find(l => /^AssertionError:|^Error: budget:/.test(l));
    const detected = result.status !== 0 && Boolean(fail) && Boolean(assertion);
    if (detected) caught++;
    console.log(`${name}: ${detected ? 'CAUGHT' : 'SURVIVED/ERROR'}\n${fail?.trim() ?? output}\n${assertion ?? ''}`);
  }
  console.log(`Mutations caught: ${caught}/${cases.length}`);
  if (caught !== cases.length) process.exitCode = 1;
} finally { rmSync(dir, { recursive: true, force: true }); }

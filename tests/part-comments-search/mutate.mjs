/** Run after the normal focused suite. Mutates ONLY a throwaway copy; SQL is applied by database.test.ts
 * inside each test's ALWAYS-ROLLED-BACK transaction. No reset, production access or dependencies. */
import { cpSync, mkdirSync, readFileSync, writeFileSync, symlinkSync, mkdtempSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const parent = '/private/tmp/finhub-search-verifier';
mkdirSync(parent, { recursive: true });
const copy = mkdtempSync(join(parent, 'copy-'));
for (const path of ['src', 'supabase/config.toml', 'supabase/functions/_shared', 'tests/part-comments-search', 'tests/part-comments-db', 'tests/rls', 'tests/support', 'vitest.config.ts', 'tsconfig.json', 'package.json']) {
  mkdirSync(dirname(join(copy, path)), { recursive: true });
  cpSync(join(root, path), join(copy, path), { recursive: true });
}
symlinkSync(join(root, 'node_modules'), join(copy, 'node_modules'));
const filter = 'supabase/functions/_shared/transactions/filter.ts';
const data = 'src/lib/transakcje/data.ts';
const sql = readFileSync(join(root, 'supabase/migrations/20261109200500_part_comment_search.sql'), 'utf8');
const originals = new Map([filter, data].map(p => [p, readFileSync(join(copy, p), 'utf8')]));
const mutations = [
  { name: 'ignore-part-search', file: filter, change: s => s.replace('...(row.partComments ?? []).map((comment) => comment.body),', '') },
  { name: 'ignore-part-filter', file: filter, change: s => s.replace('(row.partComments ?? []).some((comment) => comment.body.trim() !== "")', 'false') },
  { name: 'lose-part-identity', file: data, change: s => s.replace('.map(({ part, body }) => ({ part, body }))', '.map(({ body }) => ({ part: null, body }))') },
  { name: 'omit-slim-embed', file: data, change: s => { const at = s.indexOf('export const SLIM_COLUMNS'); return s.slice(0, at) + s.slice(at).replace('transaction_part_comments(part, body), ', ''); } },
  { name: 'omit-full-embed', file: data, change: s => s.replace('transaction_part_comments(part, body), ', '') },
  { name: 'sql-remove-part-branch', sql: sql.replace(/\s+union\s+select p.transaction_id[\s\S]*?like \(select s.pattern from search as s\)/, '') },
  { name: 'sql-definer-bypasses-RLS', sql: sql.replace('security invoker\n', 'security definer\n') },
  { name: 'sql-part-case-sensitive', sql: sql.replace('public.fold_for_search(p.body)', 'p.body') },
];
const baseline = spawnSync(join(root, 'node_modules/.bin/vitest'), ['run', 'tests/part-comments-search'], { cwd: copy, env: { ...process.env, NO_COLOR: '1' }, encoding: 'utf8', timeout: 120_000 });
writeFileSync(join(copy, 'baseline.log'), baseline.stdout + baseline.stderr);
console.log('Copy baseline:');
console.log((baseline.stdout + baseline.stderr).split('\n').filter(l => /Test Files|Tests  /.test(l)).join('\n'));
if (baseline.status !== 0) throw Error(`Copy baseline failed; inspect ${copy}/baseline.log`);
let escaped = false;
console.log(`Isolated mutation copy: ${copy}`);
for (const mutation of mutations) {
  for (const [path, body] of originals) writeFileSync(join(copy, path), body);
  const env = { ...process.env, NO_COLOR: '1' };
  if (mutation.file) {
    const before = originals.get(mutation.file);
    const after = mutation.change(before);
    if (before === after) throw Error(`Mutation did not apply: ${mutation.name}`);
    writeFileSync(join(copy, mutation.file), after);
  } else {
    env.FINHUB_SEARCH_MUTATION_SQL = join(copy, `${mutation.name}.sql`);
    writeFileSync(env.FINHUB_SEARCH_MUTATION_SQL, mutation.sql);
  }
  const targets = mutation.sql ? ['tests/part-comments-search/database.test.ts'] : ['tests/part-comments-search/predicates.test.ts', 'tests/part-comments-search/loaders.test.ts'];
  const result = spawnSync(join(root, 'node_modules/.bin/vitest'), ['run', ...targets], { cwd: copy, env, encoding: 'utf8', timeout: 120_000 });
  const output = result.stdout + result.stderr;
  writeFileSync(join(copy, `${mutation.name}.log`), output);
  console.log(`\n${mutation.name}: exit ${result.status}`);
  console.log(output.split('\n').filter(l => /Test Files|Tests  |^ FAIL |AssertionError:/.test(l)).join('\n'));
  if (result.status === 0 || !output.includes('AssertionError:')) { escaped = true; console.log('NOT PROVEN CAUGHT (passed or non-assertion error)'); }
}
for (const [path, body] of originals) writeFileSync(join(copy, path), body);
console.log(`\nFull mutation logs: ${copy}`);
process.exitCode = escaped ? 1 : 0;

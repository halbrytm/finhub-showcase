/** #186 page mutations: break a copy of the Budżet page outside the repository, never the checked implementation,
 * and check tests/audit-f4-f5/budget-page.test.ts notices. No DB I/O. `node tests/audit-f4-f5/mutate.mjs` */
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
const root = process.cwd(), dir = mkdtempSync('/private/tmp/finhub-f4-mutations-');
const file = 'src/app/(app)/miesiac/budzet/page.tsx';
const source = readFileSync(file, 'utf8').replace(/from "(\.\.?\/[^"]+)"/g, (_, p) => `from "${resolve(root, dirname(file), p)}"`);
const cases = [
  ['title/bar padlock never told', 'closed={closure !== undefined}', 'closed={false}'],
  ['banner dropped', '{closure !== undefined && (\n        <ClosedBanner', '{false && (\n        <ClosedBanner'],
  ['current/future closure counted', 'allClosures.filter((closure) => closure.month < currentMonth)', 'allClosures.filter(() => true)'],
  ['sheet told only the shown month', 'closedMonths={closures.map((found) => found.month)}', 'closedMonths={closure ? [month] : []}'],
  ['banner names the wrong closer', '${closure.closedOn} · ${closure.closedBy}', '${closure.closedOn}'],
  ['closures read before the gate', '  await requireMember();', '  void readClosures(undefined as never).catch(() => {});\n  await requireMember();'],
  ['banner below the summary', '      {screen.nextYearCard !== null && (', '      {null}\n      {screen.nextYearCard !== null && ('],
];
const copy = join(dir, 'page.tsx');
const run = () => spawnSync(join(root, 'node_modules/.bin/vitest'), ['run', 'tests/audit-f4-f5/budget-page'], { cwd: root, env: { ...process.env, FINHUB_F4_PAGE_COPY: copy }, encoding: 'utf8', timeout: 60000 });
let caught = 0, total = 0;
try {
  writeFileSync(copy, source);
  const base = run();
  if (base.status !== 0) throw Error(`copy baseline failed:\n${base.stdout}\n${base.stderr}`);
  console.log('baseline copy: green');
  for (const [label, from, to] of cases) {
    if (label === 'banner below the summary') continue; // a reorder, done below
    if (!source.includes(from)) throw Error(`Missing mutation target: ${label}`);
    total++;
    writeFileSync(copy, source.replace(from, to));
    const result = run();
    const output = result.stdout + result.stderr;
    const hit = result.status === 1 && /AssertionError|expected/.test(output);
    if (hit) caught++;
    const failed = [...output.matchAll(/FAIL .*? > (.*)$/gm)].map(m => m[1]);
    console.log(`${hit ? 'CAUGHT' : 'MISSED'}: ${label}${failed.length ? ` — ${[...new Set(failed)].join(' | ')}` : ''}`);
  }
  // The banner moved below the summary card.
  const banner = source.match(/      \{closure !== undefined && \(\n        <ClosedBanner[^\n]*\n      \)\}\n/);
  if (!banner) throw Error('Missing mutation target: banner block');
  const moved = source.replace(banner[0], '').replace('      {screen.expenseLines !== null && (', `${banner[0]}      {screen.expenseLines !== null && (`);
  total++;
  writeFileSync(copy, moved);
  const result = run(), output = result.stdout + result.stderr;
  const hit = result.status === 1;
  if (hit) caught++;
  console.log(`${hit ? 'CAUGHT' : 'MISSED'}: banner below the summary${hit ? ` — ${[...new Set([...output.matchAll(/FAIL .*? > (.*)$/gm)].map(m => m[1]))].join(' | ')}` : ''}`);
  console.log(`${caught}/${total} mutations caught`);
} finally { rmSync(dir, { recursive: true, force: true }); }
if (caught !== total) process.exit(1);

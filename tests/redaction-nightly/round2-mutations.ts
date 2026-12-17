/** Only external disposable implementation copies are mutated. */
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
const root = resolve(import.meta.dirname, '../..');
const src = join(root, 'scripts/redaction-guard');
const mutants = [
  { name: 'item 1: omit helper copy', file: 'install-nightly.ts', before: '  copyCredentialHelpers(mirrorPath, credentialHelpers);', after: '', filter: 'copies empty reset, command, scoped and quoted values exactly' },
  { name: 'item 1: discard empty reset values', file: 'install-nightly.ts', before: '  for (const value of plain) entries.push({ key: "credential.helper", value });', after: '  for (const value of plain) if (value) entries.push({ key: "credential.helper", value });', filter: 'copies empty reset, command, scoped and quoted values exactly' },
  { name: 'item 1: helper copied but not usable by fetch', file: 'install-nightly.ts', before: '  copyCredentialHelpers(mirrorPath, credentialHelpers);', after: '', filter: 'job fetch actually invokes' },
  { name: 'item 2a: remove checkpoint descendant guard', file: 'nightly.ts', before: '      if (behind.code === 0) return "superseded";', after: '      if (false) return "superseded";', filter: 'adversarial overlap: a slower old run cannot rewind' },
  { name: 'item 2a: bypass checkpoint write lock', file: 'nightly.ts', before: '  const lockPath = join(stateDir, "state.lock");', after: '  return fn();\n  const lockPath = join(stateDir, "state.lock");', filter: 'fresh live checkpoint lock serializes' },
];
for (const mutant of mutants) {
  const dir = mkdtempSync(join(tmpdir(), 'finhub-nightly-r2-mutation-'));
  try {
    for (const file of ['index.ts', 'nightly.ts', 'install-nightly.ts', 'scan.ts']) copyFileSync(join(src, file), join(dir, file));
    const path = join(dir, mutant.file), original = readFileSync(path, 'utf8');
    if (!original.includes(mutant.before)) throw Error(`Missing mutation anchor: ${mutant.name}`);
    writeFileSync(path, original.replace(mutant.before, mutant.after));
    const env: NodeJS.ProcessEnv = { ...process.env, FINHUB_NIGHTLY_SOURCE: dir }; delete env.NODE_OPTIONS;
    const r = spawnSync(process.execPath, [join(root, 'node_modules/vitest/vitest.mjs'), 'run', 'redaction-nightly', '-t', mutant.filter], { cwd: root, env, encoding: 'utf8', timeout: 30000 });
    console.log(`\nMUTATION: ${mutant.name}\nexit=${r.status}\n${r.stdout}${r.stderr}`);
    if (r.status !== 1 || !r.stdout.includes('1 failed')) process.exitCode = 1;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

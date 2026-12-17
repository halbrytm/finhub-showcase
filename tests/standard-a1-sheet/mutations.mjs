// Run with `node tests/standard-a1-sheet/mutations.mjs`. No repository implementation is edited.
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const repo = resolve(import.meta.dirname, '../..');
const target = mkdtempSync(join(tmpdir(), 'finhub-sheet-mutations-'));
const source = readFileSync(join(repo, 'src/components/standard/sheet.tsx'), 'utf8');
const mutations = [
  ['immediate-close', 'element ? exitMs(element) : 0', '0', 'AC11 callback is deferred'],
  ['allow-dismiss-while-busy', 'busyRef.current || closingRef.current', 'closingRef.current', 'AC13 busy refuses'],
  ['duplicate-close-events', 'if (finished.current) return;', '', 'AC14 exactly one callback'],
  ['callback-after-unmount', 'if (timer.current !== null) window.clearTimeout(timer.current);', '', 'unmount during exit'],
];
try {
  for (const dir of ['src/components/standard', 'src/lib/sheet', 'tests/standard-a1-sheet']) mkdirSync(join(target, dir), { recursive: true });
  symlinkSync(join(repo, 'node_modules'), join(target, 'node_modules'));
  writeFileSync(join(target, 'package.json'), '{"type":"module"}');
  copyFileSync(join(repo, 'tsconfig.json'), join(target, 'tsconfig.json'));
  copyFileSync(join(repo, 'vitest.config.ts'), join(target, 'vitest.config.ts'));
  for (const file of ['use-keyboard-fit.ts', 'use-modal-scroll-lock.ts', 'viewport-fit.ts']) copyFileSync(join(repo, 'src/lib/sheet', file), join(target, 'src/lib/sheet', file));
  copyFileSync(join(repo, 'tests/standard-a1-sheet/lifecycle.test.ts'), join(target, 'tests/standard-a1-sheet/lifecycle.test.ts'));
  // Prove each selected assertion passes before introducing its own mutation.
  for (const [name, from, to, filter] of mutations) {
    if (!source.includes(from)) throw new Error(`Mutation anchor absent: ${name}`);
    for (const changed of [false, true]) {
      let code = changed ? source.replace(from, to) : source;
      if (changed && name === 'duplicate-close-events') code = code.replace('busyRef.current || closingRef.current', 'busyRef.current');
      writeFileSync(join(target, 'src/components/standard/sheet.tsx'), code);
      const result = spawnSync(process.execPath, [join(repo, 'node_modules/vitest/vitest.mjs'), 'run', 'tests/standard-a1-sheet', '-t', filter], { cwd: target, encoding: 'utf8' });
      console.log(`\n=== ${name}: ${changed ? 'MUTATED' : 'BASELINE'}; exit=${result.status} ===`);
      console.log(result.stdout); console.log(result.stderr);
      if (changed ? result.status === 0 : result.status !== 0) throw new Error(`Unexpected mutation result: ${name}`);
    }
  }
} finally { rmSync(target, { recursive: true, force: true }); }

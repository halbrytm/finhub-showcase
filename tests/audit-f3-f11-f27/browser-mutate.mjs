/** H1–H3: build baseline and broken Home in an isolated APFS-cloned copy outside the repository. */
import { cpSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { join } from 'node:path';
const root = process.cwd(), copy = mkdtempSync('/private/tmp/finhub-audit-home-mutation-');
for (const path of ['src', 'public', 'supabase/config.toml', 'supabase/migrations', 'supabase/functions', 'tests/e2e', 'next.config.ts', 'postcss.config.mjs', 'tsconfig.json', 'package.json', 'package-lock.json', 'playwright.config.ts']) {
  mkdirSync(join(copy, path, '..'), { recursive: true });
  cpSync(join(root, path), join(copy, path), { recursive: true });
}
execFileSync('cp', ['-cR', join(root, 'node_modules'), join(copy, 'node_modules')]);
const ts = JSON.parse(readFileSync(join(copy, 'tsconfig.json'), 'utf8'));
ts.include = ['next-env.d.ts', 'src/**/*.ts', 'src/**/*.tsx', 'supabase/functions/_shared/**/*.ts', '.next/types/**/*.ts'];
writeFileSync(join(copy, 'tsconfig.json'), JSON.stringify(ts));
const status = execFileSync('npx', ['supabase', 'status', '-o', 'env'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const key = /^PUBLISHABLE_KEY="?([^"\n]+)/m.exec(status)?.[1];
if (!key) throw Error('Missing local publishable key');
const env = { ...process.env, SUPABASE_URL: 'http://127.0.0.1:54321', SUPABASE_PUBLISHABLE_KEY: key };
delete env.FINHUB_SHOT_DIR;
const config = join(copy, 'tests/e2e/audit-mutation.config.ts');
writeFileSync(config, `import base from '../../playwright.config';export default {...base,testDir:${JSON.stringify(join(copy, 'tests/e2e'))},webServer:{...base.webServer,cwd:${JSON.stringify(copy)}},globalSetup:${JSON.stringify(join(copy, 'tests/e2e/global-setup.ts'))},globalTeardown:${JSON.stringify(join(copy, 'tests/e2e/global-teardown.ts'))}};`);
const run = label => {
  const result = spawnSync(join(copy, 'node_modules/.bin/playwright'), ['test', '-c', config, '--project=webkit-iphone', '-g', 'audit-f3 H1 H2 H3'], { cwd: copy, env, encoding: 'utf8', timeout: 300000, maxBuffer: 10 * 1024 * 1024 });
  writeFileSync(join(copy, `${label}.log`), result.stdout + result.stderr);
  console.log(`${label}: exit ${result.status}`);
  console.log((result.stdout + result.stderr).split('\n').filter(l => /✓|✘|Error:|Expected:|Received:|passed \(|failed|toHaveURL|toBeChecked|toHaveCount/.test(l)).join('\n'));
  return result;
};
console.log(`Browser copy: ${copy}`);
const baseline = run('baseline');
if (baseline.status !== 0) throw Error('Copy baseline failed; see baseline.log');
const target = join(copy, 'src/app/(app)/home/home-lists.tsx');
const original = readFileSync(target, 'utf8');
const old = execFileSync('git', ['show', 'bc0be9d^:src/app/(app)/home/home-lists.tsx'], { cwd: root, encoding: 'utf8' });
try {
  writeFileSync(target, old);
  const broken = run('per-day-providers');
  const caught = broken.status === 1 && /expect\(.*\)\.(?:toHaveURL|toBeChecked)\(\) failed/.test(broken.stdout);
  console.log(`H family per-day providers: ${caught ? 'CAUGHT (cross-day row was not retained in the selection)' : 'SURVIVED/ERROR'}`);
  if (!caught) process.exitCode = 1;
} finally { writeFileSync(target, original); }

/** #264: mutate only a disposable copy outside the repository; no DB or bank access. */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
const repo = resolve(import.meta.dirname, '../..');
const temp = mkdtempSync(join(tmpdir(), 'finhub-retry-264-'));
const target = 'supabase/functions/_shared/eb/syncRun.ts';
const cases = [
  ['60 s strict off by one', 'remainingMs() >= 2 * REQUEST_TIMEOUT_MS', 'remainingMs() > 2 * REQUEST_TIMEOUT_MS', 'remaining 60000'],
  ['59 999 ms admitted off by one', 'remainingMs() >= 2 * REQUEST_TIMEOUT_MS', 'remainingMs() >= 2 * REQUEST_TIMEOUT_MS - 1', 'remaining 59999'],
  ['per-connection budget removed', 'retryState.used || !(remainingMs()', 'false || !(remainingMs()', 'retry spent on first error'],
  ['hold pages retried', 'const fetched = await withinDeadline((timeoutMs) =>\n                      ports.fetchPage', 'const fetched = await withRetry(retryState, holdEndpoint, (timeoutMs) =>\n                      ports.fetchPage', 'plenty of time: one hold'],
  ['retries always present', '...(retryState.records.length === 0 ? {} : { retries: retryState.records })', '...({ retries: retryState.records })', 'no retry: literal deep equality'],
  ['retries always present in outer catch', '...(retryState.records.length === 0 ? {} : { retries: retryState.records })', '...({ retries: retryState.records })', 'no retry: literal deep equality', 'last'],
  ['recovered balances still recordConnectionFailure', 'if (balancesFetch.ok) {\n            const stored', 'if (balancesFetch.ok) {\n            if (retryState.used) await ports.recordConnectionFailure({ connectionId: connection.id, errorCode: "network_error", endpoint: balancesPath });\n            const stored', 'balances recovery has exactly'],
  ['retry timeout shortened', 'const second = await withinDeadline(send);', 'const second = await withinDeadline(() => send(15000));', 'remaining 60000'],
  ['catch drops retries', '...(retryState.records.length === 0 ? {} : { retries: retryState.records })', '...({})', 'per-connection catch after recovery', 'last'],
  ['retry throw not recorded', 'result: failureForThrown(err).errorCode,', 'result: "network_error",', 'retry throws, spent attempt'],
  ['retry returns original failure', 'return second;', 'return first;', 'recovery has exactly first-attempt effects'],
];
let missed = false;
function run(filter) {
  return spawnSync(process.execPath, [join(repo, 'node_modules/vitest/vitest.mjs'), 'run', 'tests/sync/retry-264.test.ts', '--root', temp, '--config', join(repo, 'vitest.config.ts'), ...(filter ? ['-t', filter] : [])], { cwd: temp, encoding: 'utf8', maxBuffer: 2 ** 20 });
}
try {
  cpSync(join(repo, 'supabase/functions/_shared'), join(temp, 'supabase/functions/_shared'), { recursive: true });
  const test = 'tests/sync/retry-264.test.ts'; mkdirSync(dirname(join(temp, test)), { recursive: true }); cpSync(join(repo, test), join(temp, test));
  symlinkSync(join(repo, 'node_modules'), join(temp, 'node_modules')); writeFileSync(join(temp, 'package.json'), '{"type":"module"}');
  const baseline = run(); console.log('COPY BASELINE'); console.log(baseline.stdout + baseline.stderr);
  if (baseline.status !== 0) throw Error('unmutated copy failed');
  const file = join(temp, target); const original = readFileSync(file, 'utf8');
  for (const [name, from, to, filter, position] of cases) {
    const index = position === 'last' ? original.lastIndexOf(from) : original.indexOf(from);
    if (index < 0) throw Error(`missing target: ${name}`);
    writeFileSync(file, original.slice(0, index) + to + original.slice(index + from.length));
    const r = run(filter); const output = r.stdout + r.stderr;
    const caught = r.status === 1 && output.includes('AssertionError');
    console.log(`\n${caught ? 'CAUGHT' : 'MISSED'}: ${name} -> ${filter}`); console.log(output);
    if (!caught) missed = true;
    writeFileSync(file, original);
  }
} finally { rmSync(temp, { recursive: true, force: true }); console.log('Removed disposable mutation directory.'); }
process.exitCode = missed ? 1 : 0;

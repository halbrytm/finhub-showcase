/** Acceptance-test sensitivity: implementation is modified ONLY in a disposable /tmp copy. */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
const repo = resolve(import.meta.dirname, '../..');
const temp = mkdtempSync(join(tmpdir(), 'finhub-expired-session-'));
const sync = 'supabase/functions/_shared/eb/syncRun.ts';
const detector = 'supabase/functions/_shared/eb/expiredSession.ts';
const edge = 'supabase/functions/sync/index.ts';
const unitTest = 'tests/sync/expired-session.test.ts', dbTest = 'tests/sync/expired-session-db.test.ts';
const cases = [
  ['detector disabled', detector, 'if (httpStatus !== 401) return false;', 'return false; if (httpStatus !== 401) return false;', unitTest, 'rejects once'],
  ['any 401 retires connection', detector, 'return (body as { error?: unknown }).error === "EXPIRED_SESSION";', 'return true;', unitTest, 'narrow'],
  ['403 false positive', detector, 'if (httpStatus !== 401) return false;', 'if (httpStatus !== 401 && httpStatus !== 403) return false;', unitTest, '403'],
  ['status port omitted', sync, 'if (sessionRejected) await ports.markConnectionRejected(connection.id);', 'if (false) await ports.markConnectionRejected(connection.id);', unitTest, 'rejects once'],
  ['booked detector lost', sync, 'if (!fetched.ok && isExpiredSessionResponse(fetched.httpStatus, fetched.body)) {', 'if (false) {', unitTest, 'booked: rejects once'],
  ['holds detector lost', sync, 'if (!fetched.ok && isExpiredSessionResponse(fetched.httpStatus, fetched.body)) {', 'if (false) {', unitTest, 'hold: rejects once', 'last'],
  ['balances keeps fetching', sync, 'sessionRejected = true;\n              break;', 'sessionRejected = true;\n              /* mutated: continue bank calls */', unitTest, 'balances: rejects once'],
  ['hold refusal advisory instead of failure', sync, 'if (sessionRejected) {\n                  // The bank ended the session on a hold page:', 'if (false) {\n                  // The bank ended the session on a hold page:', unitTest, 'hold: rejects once'],
  ['retry hides final refusal', sync, 'return second;', 'return first;', unitTest, 'retry: final 401'],
  ['active guard removed from rejection port', edge, '.eq("status", "active");\n  if (error) throw new Error("failed to mark connection rejected");', ';\n  if (error) throw new Error("failed to mark connection rejected");', dbTest, 'X4 actual port'],
  ['id guard removed from rejection port', edge, '.update({ status: "rejected" })\n    .eq("id", connectionId)', '.update({ status: "rejected" })', dbTest, 'X4 actual port'],
  ['list admits rejected', edge, '.eq("status", "active")\n    // #154 D5:', '.in("status", ["active", "rejected"])\n    // #154 D5:', dbTest, 'X5 actual list'],
];
let missed = false;
function run(file, filter) {
  return spawnSync(process.execPath, [join(repo, 'node_modules/vitest/vitest.mjs'), 'run', file, '--root', temp, '--config', join(repo, 'vitest.config.ts'), ...(filter ? ['-t', filter] : [])], { cwd: temp, encoding: 'utf8', maxBuffer: 2 ** 22 });
}
try {
  cpSync(join(repo, 'supabase/functions/_shared'), join(temp, 'supabase/functions/_shared'), { recursive: true });
  for (const file of [edge, 'supabase/config.toml', unitTest, dbTest, 'tests/rls/support.ts', 'tests/sync/local-edge-credentials.ts', 'tests/bootstrap/bootstrap-end-to-end.test.ts', 'tests/bootstrap/support.ts', 'tests/bootstrap/fetch-stub.mjs', 'scripts/bootstrap-connection/index.ts', 'scripts/run-sync/run.ts']) {
    mkdirSync(dirname(join(temp, file)), { recursive: true }); cpSync(join(repo, file), join(temp, file));
  }
  symlinkSync(join(repo, 'node_modules'), join(temp, 'node_modules')); writeFileSync(join(temp, 'package.json'), '{"type":"module"}');
  for (const [file, filter] of [[unitTest, undefined], [dbTest, 'X4 actual port|X5 actual list']]) {
    const r = run(file, filter); console.log('COPY BASELINE'); console.log(r.stdout + r.stderr);
    if (r.status !== 0) throw Error('unmutated copy failed');
  }
  // Run the same independent X3 acceptance examples against the pre-change orchestration.
  const syncPath = join(temp, sync), currentSync = readFileSync(syncPath, 'utf8');
  const previous = spawnSync('git', ['show', 'HEAD~1:' + sync], { cwd: repo, encoding: 'utf8' });
  if (previous.status !== 0) throw Error('cannot read pre-change orchestration');
  writeFileSync(syncPath, previous.stdout);
  const unchanged = run(unitTest, 'narrow');
  console.log('PRE-CHANGE X3 CONTROL'); console.log(unchanged.stdout + unchanged.stderr);
  if (unchanged.status !== 0) throw Error('X3 expectations disagree with pre-change behaviour');
  writeFileSync(syncPath, currentSync);
  const consentPath = join(temp, 'supabase/functions/_shared/eb/consent.ts');
  const currentConsent = readFileSync(consentPath, 'utf8');
  const parentConsent = spawnSync('git', ['show', 'HEAD~1:supabase/functions/_shared/eb/consent.ts'], { cwd: repo, encoding: 'utf8' });
  if (parentConsent.status !== 0) throw Error('cannot read parent consent code');
  writeFileSync(consentPath, parentConsent.stdout);
  const parentBootstrap = run('tests/bootstrap/bootstrap-end-to-end.test.ts', 'reports the 90 days');
  console.log('PRE-CHANGE BOOTSTRAP REPRODUCTION'); console.log(parentBootstrap.stdout + parentBootstrap.stderr);
  if (parentBootstrap.status !== 1 || !(parentBootstrap.stdout + parentBootstrap.stderr).includes('150 dni')) throw Error('expected bootstrap failure not reproduced on parent');
  console.log('CONFIRMED PRE-EXISTING BOOTSTRAP FAILURE');
  writeFileSync(consentPath, currentConsent);
  for (const [name, file, from, to, test, filter, position] of cases) {
    const path = join(temp, file), original = readFileSync(path, 'utf8');
    const i = position === 'last' ? original.lastIndexOf(from) : original.indexOf(from);
    if (i < 0) throw Error(`mutation target missing: ${name}`);
    writeFileSync(path, original.slice(0, i) + to + original.slice(i + from.length));
    const r = run(test, filter), output = r.stdout + r.stderr;
    const caught = r.status === 1 && output.includes('AssertionError');
    console.log(`${caught ? 'CAUGHT' : 'MISSED'}: ${name} -> ${filter}`); console.log(output);
    if (!caught) missed = true;
    writeFileSync(path, original);
  }
} finally { rmSync(temp, { recursive: true, force: true }); console.log('Removed disposable mutation directory.'); }
process.exitCode = missed ? 1 : 0;

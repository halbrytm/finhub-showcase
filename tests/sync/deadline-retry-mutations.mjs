// Independent verifier: all mutations are in a throwaway copy, never in the repository.
// Local stack only. Do not run alongside another test (ports 54390/54392).
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
const repo = resolve(import.meta.dirname, '../..');
const temp = mkdtempSync(join(tmpdir(), 'finhub-deadline-retry-'));
const test = 'tests/sync/deadline.test.ts';
const router = 'tests/sync/deadline-runtime/index.js';
const sync = 'supabase/functions/_shared/eb/syncRun.ts';
const entry = 'supabase/functions/sync/index.ts';
function put(path, text) { mkdirSync(dirname(join(temp, path)), { recursive: true }); writeFileSync(join(temp, path), text); }
function replace(path, from, to) {
  const text = readFileSync(join(temp, path), 'utf8');
  if (!text.includes(from)) throw new Error(`Missing mutation target ${path}: ${from}`);
  put(path, text.replace(from, to));
}
function run(file, filter) {
  const result = spawnSync(process.execPath, [join(repo, 'node_modules/vitest/vitest.mjs'), 'run', file,
    '--silent=false', '--disableConsoleIntercept', '--root', temp, '--config', join(repo, 'vitest.config.ts'), ...(filter ? ['-t', filter] : [])],
    { cwd: temp, encoding: 'utf8', maxBuffer: 8 * 2 ** 20, timeout: 180000 });
  return { status: result.status, output: result.stdout + result.stderr };
}
let failed = false;
function report(name, result, wantPass) {
  const failure = name === 'actual router always empty 503' ? /Error: empty 503 after/ : /AssertionError/;
  const expected = wantPass ? result.status === 0 : result.status === 1 && failure.test(result.output);
  console.log(`\n=== ${name}: ${expected ? (wantPass ? 'PASS' : 'CAUGHT') : 'UNEXPECTED'} (exit ${result.status}) ===\n${result.output}`);
  if (!expected) failed = true;
}
try {
  for (const dir of ['supabase/functions/_shared', 'supabase/functions/sync', 'tests/sync/deadline-runtime']) cpSync(join(repo, dir), join(temp, dir), { recursive: true });
  for (const file of [test, 'tests/sync/deadline-retry.test.ts', 'tests/sync/local-edge-credentials.ts', 'tests/rls/support.ts', 'supabase/config.toml']) put(file, readFileSync(join(repo, file), 'utf8'));
  symlinkSync(join(repo, 'node_modules'), join(temp, 'node_modules'));
  put('package.json', '{"type":"module"}');
  const originals = new Map([test, router, sync, entry].map(p => [p, readFileSync(join(temp, p), 'utf8')]));
  const restore = () => { for (const [path, content] of originals) put(path, content); };
  // C1's historical comparison uses git show; a read-only link provides its history.
  symlinkSync(join(repo, '.git'), join(temp, '.git'));
  report('verifier tests baseline', run('tests/sync/deadline-retry.test.ts'), true);
  const unitMutations = [
    ['retry router-body 503', test, "response.status === 503 && text === '' && !workerMs", 'response.status === 503 && !workerMs', 'C2'],
    ['retry intentional worker cut', test, "response.status === 503 && text === '' && !workerMs", "response.status === 503 && text === ''", 'explicit worker cut'],
    ['retry assertion errors', test, '!(error instanceof EdgeTransportError) || attempt >= 2', 'false || attempt >= 2', 'ordinary assertion failure'],
    ['allow a third attempt', test, 'attempt >= 2', 'attempt >= 3', 'second empty 503'],
    ['omit between-attempt cleanup', test, 'await cleanup(); await workerReady();', 'await workerReady();', 'C3'],
    ['leave bank observations on retry', test, 'bank?.closeAllConnections(); seen = []; await cleanup(); await workerReady();', 'bank?.closeAllConnections(); await cleanup(); await workerReady();', 'real cleanup'],
    ['loosen an original expect', test, 'expect(elapsed).toBeLessThan(10000)', 'expect(elapsed).toBeLessThan(99000)', 'C1'],
    ['restore D5 short deadline', test, 'expect((await invoke(null)).body.status)', 'expect((await invoke()).body.status)', 'C5'],
    ['change router failure body', router, "new Response('test worker stopped', { status: 503 })", "new Response('wrong body', { status: 503 })", 'C6'],
  ];
  for (const [name, path, from, to, filter] of unitMutations) {
    restore(); replace(path, from, to);
    report(name, run('tests/sync/deadline-retry.test.ts', filter), false);
  }
  restore();
  // Measure the actual D5 HTTP calls without changing its assertions.
  replace(test, "return { response, body: response.ok ? JSON.parse(text) : text, elapsed: performance.now() - start };",
    "console.log(`VERIFIER invoke: deadline=${deadline}, status=${response.status}, elapsed=${Math.round(performance.now()-start)}ms`);\n  return { response, body: response.ok ? JSON.parse(text) : text, elapsed: performance.now() - start };");
  report('D5 original production deadline', run(test, 'D5:'), true);
  restore();
  replace(sync, 'if (left === null) return -1;\n    if (right === null) return 1;', 'if (left === null) return 1;\n    if (right === null) return -1;');
  report('D5 null-last mutation', run(test, 'D5:'), false);
  restore();
  replace(sync, 'left.getTime() - right.getTime()', 'right.getTime() - left.getTime()');
  report('D5 newest-first mutation', run(test, 'D5:'), false);
  restore();
  // The stable helper keeps ties; their created_at/id order is supplied by the SQL adapter.
  replace(entry, '.order("created_at", { ascending: true })\n    .order("id", { ascending: true });', ';');
  report('D5 drop created_at/id tie-break', run(test, 'D5:'), false);
  restore();
  // Deterministic UUIDs make each tie-break mutation observable, not a 50/50 heap-order sample.
  const deterministicIds = () => {
    replace(test, 'const [c] = await sql`insert into public.bank_connections (institution_name,',
      "const fixtureId = '00000000-0000-4000-8000-' + ({'deadline-recent':'000000000004','deadline-old':'000000000003','deadline-null-new':'000000000002','deadline-null-old':'000000000001'}[uid]);\n  const [c] = await sql`insert into public.bank_connections (id,institution_name,");
    replace(test, "values ('Lazur',${crypto.randomUUID()}", "values (${fixtureId},'Lazur',${crypto.randomUUID()}");
    // Successful-sync updates can coincidentally leave heap tuples in id order.
    // Move the low-id tied row last before run two; the expected order is unchanged.
    replace(test, "seen=[]; expect((await invoke(null)).body.status)",
      "await sql`update public.bank_connections set created_at=created_at where id=${nullOld.id}`; seen=[]; expect((await invoke(null)).body.status)");
  };
  deterministicIds();
  report('D5 deterministic UUID fixture baseline', run(test, 'D5:'), true);
  for (const [name, from, to] of [
    ['D5 drop created_at only', '.order("created_at", { ascending: true })\n    .order("id", { ascending: true });', '.order("id", { ascending: true });'],
    ['D5 drop id only', '.order("created_at", { ascending: true })\n    .order("id", { ascending: true });', '.order("created_at", { ascending: true });'],
  ]) {
    restore(); deterministicIds(); replace(entry, from, to);
    report(name, run(test, 'D5:'), false);
  }
  restore();
  replace(router, '  try {', "  if (request.headers.has('x-finhub-sync-trigger')) return new Response(null, {status:503});\n  try {");
  report('actual router always empty 503', run(test, 'D5:'), false);
  restore();
  // A transient empty response on the second call must rerun the WHOLE page test.
  replace(router, 'Deno.serve(async (request) => {', 'let verifierCalls=0;\nDeno.serve(async (request) => {');
  replace(router, '  try {', "  if (request.headers.has('x-finhub-sync-trigger') && ++verifierCalls === 2) return new Response(null, {status:503});\n  try {");
  replace(test, 'await cleanup(); await workerReady();', "await cleanup(); expect(await publicCounts()).toEqual(countsBefore); expect(ids).toEqual([]); expect(seen).toEqual([]); console.log('VERIFIER retry: all public table counts restored, ids/seen empty'); await workerReady();");
  report('later invoke transport error: full page-test rerun and double cleanup', run(test, 'stored page and continuation'), true);
  restore();
} finally {
  rmSync(temp, { recursive: true, force: true });
  console.log('\nScratch copy removed; repository implementation and original deadline tests never mutated.');
}
process.exitCode = failed ? 1 : 0;

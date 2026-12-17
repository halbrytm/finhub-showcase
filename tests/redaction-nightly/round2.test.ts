import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, closeSync, createReadStream, existsSync, mkdirSync, openSync, rmSync, statSync, utimesSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { baselineRepo, fixture, install, needle, plist, read, write } from './helpers';

type C = ReturnType<typeof fixture>;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function until(check: () => boolean) {
  const deadline = Date.now() + 8000;
  while (!check() && Date.now() < deadline) await sleep(20);
  expect(check(), 'child reached the controlled scheduling point').toBe(true);
}
function jobAsync(c: C, extra: Record<string, string | undefined> = {}) {
  const child = spawn(process.execPath, [join(c.job, 'nightly.ts')], { cwd: c.repo, env: { ...c.env, ...extra }, stdio: 'ignore' });
  const done = new Promise<number | null>((resolve, reject) => { child.on('exit', resolve); child.on('error', reject); });
  return { child, done };
}
function addHelper(c: C, file: string, key: string, value: string) {
  c.git('config', '--file', file, '--add', key, value);
}
function helpers(c: C, file: string) {
  const out = execFileSync('/usr/bin/git', ['config', '--file', file, '--list', '-z'], { env: c.env, encoding: 'utf8' });
  return out.split('\0').filter(Boolean).map(record => {
    const n = record.indexOf('\n'); return [record.slice(0, n), record.slice(n + 1)];
  }).filter(([key]) => /^credential(?:\..*)?\.helper$/.test(key!));
}
function ownerConfig(c: C) {
  const file = join(c.root, 'owner-global'); write(file, ''); c.env.GIT_CONFIG_GLOBAL = file; return file;
}
function credentialFill(c: C, config: string, url: string) {
  return spawnSync('/usr/bin/git', ['-c', 'credential.interactive=false', 'credential', 'fill'], {
    cwd: c.root, env: { ...c.env, GIT_CONFIG_GLOBAL: config, GIT_TERMINAL_PROMPT: '0' },
    input: `url=${url}\n\n`, encoding: 'utf8', timeout: 5000,
  });
}

describe('round 2 item 1: owner credential helpers', () => {
  it('copies empty reset, command, scoped and quoted values exactly; reinstall does not duplicate', () => {
    const c = fixture(); c.setupRemote(); const global = ownerConfig(c);
    const expected = [
      ['credential.helper', ''],
      ['credential.helper', '!printf \'spaces and "quotes"\\n\''],
      ['credential.https://invented.example.invalid/repo.helper', '!a "quoted value" with spaces'],
      ['credential.https://invented.example.invalid/repo.helper', ''],
      ['credential.https://invented.example.invalid/repo.helper', '!last "helper"'],
    ];
    for (const [key, value] of expected) addHelper(c, global, key!, value!);
    for (let n = 0; n < 2; n++) {
      expect(install(c).status).toBe(0);
      expect(helpers(c, join(c.state, 'mirror.git/config'))).toEqual(expected);
    }
  });
  it('preserves interleaved scoped/global order and the effective empty-reset semantics', () => {
    const c = fixture(); c.setupRemote(); const global = ownerConfig(c);
    const expected = [
      ['credential.https://invented.example.invalid.helper', '!echo username=scoped; echo password=invented-scoped'],
      ['credential.helper', ''],
      ['credential.helper', '!echo username=owner; echo password=invented-owner'],
    ];
    for (const [key, value] of expected) addHelper(c, global, key!, value!);
    expect(install(c).status).toBe(0);
    expect(helpers(c, join(c.state, 'mirror.git/config'))).toEqual(expected);
  });
  it('copying scoped reset after plain helpers must not break previously usable authentication', () => {
    const c = fixture(); c.setupRemote(); const global = ownerConfig(c);
    addHelper(c, global, 'credential.https://invented.example.invalid.helper', '');
    addHelper(c, global, 'credential.helper', '!echo username=owner; echo password=invented-password');
    const before = credentialFill(c, global, 'https://invented.example.invalid/repo');
    expect(before.status).toBe(0); expect(before.stdout).toContain('username=owner');
    expect(install(c).status).toBe(0);
    const after = credentialFill(c, join(c.state, 'mirror.git/config'), 'https://invented.example.invalid/repo');
    expect(after.status, 'copied helpers still supply the same invented credentials').toBe(0);
    expect(after.stdout).toBe(before.stdout);
  });
  it('existing mirror helper sections cannot reorder the owner sequence during reinstall', () => {
    const c = fixture(); c.setupRemote(); const global = ownerConfig(c);
    const scoped = 'credential.https://invented.example.invalid.helper';
    const expected = [['credential.helper', ''], ['credential.helper', '!invented-owner'], [scoped, '']];
    for (const [key, value] of expected) addHelper(c, global, key!, value!);
    const mirrorConfig = join(c.state, 'mirror.git/config');
    addHelper(c, mirrorConfig, scoped, '!old-scoped');
    addHelper(c, mirrorConfig, 'credential.helper', '!old-plain');
    expect(install(c).status).toBe(0);
    expect(helpers(c, mirrorConfig)).toEqual(expected);
  });
  it('no owner helpers leaves mirror config byte-for-byte untouched, excluding --repo-local helpers', () => {
    const c = fixture(); c.setupRemote(); ownerConfig(c);
    const repoConfig = join(baselineRepo(), 'config');
    // The shared baseline fixture must be restored even if an assertion fails.
    const beforeRepo = read(repoConfig);
    try {
      addHelper(c, repoConfig, 'credential.helper', '!invented-repo-only-helper');
      const mirrorConfig = join(c.state, 'mirror.git/config');
      addHelper(c, mirrorConfig, 'credential.helper', '!existing-mirror-helper');
      const beforeMirror = read(mirrorConfig);
      expect(install(c).status).toBe(0); expect(read(mirrorConfig)).toBe(beforeMirror);
      expect(read(mirrorConfig)).not.toContain('invented-repo-only-helper');
    } finally { write(repoConfig, beforeRepo); }
  });
  it('job fetch actually invokes the copied helper at a loopback-only authenticated dumb HTTP remote', async () => {
    const c = fixture(); c.setupRemote(); const global = ownerConfig(c);
    const helper = join(c.root, 'helper with spaces'), marker = join(c.root, 'helper-calls');
    write(helper, `#!/bin/sh\nprintf '%s\\n' "$1" >> '${marker}'\ncat >/dev/null\nif [ "$1" = get ]; then printf 'username=invented\\npassword=invented-password\\n'; fi\n`); chmodSync(helper, 0o755);
    addHelper(c, global, 'credential.helper', `!'${helper}'`);
    expect(install(c).status).toBe(0);
    write(join(c.repo, 'new-clean'), 'invented'); const target = c.commit(); c.push();
    c.git('-C', c.remote, 'update-server-info');
    let challenged = 0, authorized = 0;
    const server = createServer((req, res) => {
      if (req.headers.authorization !== `Basic ${Buffer.from('invented:invented-password').toString('base64')}`) {
        challenged++; res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="invented"' }); res.end(); return;
      }
      authorized++;
      const path = join(c.remote, new URL(req.url!, 'http://127.0.0.1').pathname);
      if (!existsSync(path) || !statSync(path).isFile()) { res.writeHead(404); res.end(); return; }
      res.setHeader('Content-Type', 'text/plain'); createReadStream(path).pipe(res);
    });
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const port = (server.address() as { port: number }).port;
    c.git('-C', join(c.state, 'mirror.git'), 'remote', 'set-url', 'origin', `http://127.0.0.1:${port}`);
    let run: ReturnType<typeof jobAsync> | undefined;
    try {
      run = jobAsync(c, { GIT_ALLOW_PROTOCOL: 'file:http', GIT_CONFIG_GLOBAL: '/dev/null', NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' });
      expect(await run.done).toBe(0); expect(read(marker)).toContain('get\n');
      expect(challenged).toBeGreaterThan(0); expect(authorized).toBeGreaterThan(0);
      expect(JSON.parse(read(c.stateFile)).lastScanned).toBe(target);
    } finally { run?.child.kill(); await new Promise<void>(r => server.close(() => r())); }
  }, 20000);
});

describe('round 2 item 2: checkpoint and shell trust', () => {
  it('a live lock owner paused beyond the stale lease cannot overwrite a newer checkpoint', async () => {
    const c = fixture(); c.setupRemote(); write(join(c.repo, 'first-clean'), 'safe'); const first = c.commit(); c.push();
    const waiting = join(c.root, 'before-rename'), release = join(c.root, 'release'), preload = join(c.root, 'pause-rename.mjs');
    // Fault injection, not an implementation edit: suspend the atomic rename while A owns state.lock.
    // Age only its mtime to model a >60-second process suspension without making every suite sleep a minute.
    write(preload, `import fs from 'node:fs'; import {syncBuiltinESMExports} from 'node:module';
const rename = fs.renameSync;
fs.renameSync = function(a,b) {
 if (String(b).endsWith('redaction-nightly.json')) {
  fs.writeFileSync(${JSON.stringify(waiting)}, 'ready');
  while (!fs.existsSync(${JSON.stringify(release)})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,20);
 }
 return rename(a,b);
}; syncBuiltinESMExports();`);
    const run = jobAsync(c, { NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` });
    try {
      await until(() => existsSync(waiting)); expect(existsSync(join(c.state, 'state.lock'))).toBe(true);
      if (process.env.FINHUB_R2_REAL_STALE_WAIT === '1') await sleep(61000);
      else { const past = new Date(Date.now() - 61000); utimesSync(join(c.state, 'state.lock'), past, past); }
      write(join(c.repo, 'second-clean'), 'safe'); const second = c.commit(); c.push();
      expect(c.runJob().status).toBe(0); expect(JSON.parse(read(c.stateFile)).lastScanned).toBe(second);
      write(release, 'resume'); expect(await run.done).toBe(0);
      expect(first).not.toBe(second);
      expect(JSON.parse(read(c.stateFile)).lastScanned, 'old live lock owner must not rewind acknowledged state').toBe(second);
    } finally { write(release, 'resume'); run.child.kill(); await run.done; }
  }, 75000);
  it('fresh live checkpoint lock serializes writers before the newer state is committed', async () => {
    const c = fixture(); c.setupRemote(); write(join(c.repo, 'first'), 'safe'); c.commit(); c.push();
    const waiting = join(c.root, 'waiting'), release = join(c.root, 'release'), attempted = join(c.root, 'attempted');
    const pause = join(c.root, 'pause.mjs'), observe = join(c.root, 'observe.mjs');
    write(pause, `import fs from 'node:fs'; import {syncBuiltinESMExports} from 'node:module';
const orig=fs.renameSync; fs.renameSync=function(a,b) {
 if(String(b).endsWith('redaction-nightly.json')) { fs.writeFileSync(${JSON.stringify(waiting)},'ready');
 while(!fs.existsSync(${JSON.stringify(release)})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,20); }
 return orig(a,b); }; syncBuiltinESMExports();`);
    write(observe, `import fs from 'node:fs'; import {syncBuiltinESMExports} from 'node:module';
const orig=fs.mkdirSync; fs.mkdirSync=function(p,...args) {
 if(String(p).endsWith('/state.lock')) fs.writeFileSync(${JSON.stringify(attempted)},'ready');
 return orig(p,...args); }; syncBuiltinESMExports();`);
    const first = jobAsync(c, { NODE_OPTIONS: `--import=${pathToFileURL(pause).href}` });
    let second: ReturnType<typeof jobAsync> | undefined;
    try {
      await until(() => existsSync(waiting)); write(join(c.repo, 'second'), 'safe'); const target = c.commit(); c.push();
      second = jobAsync(c, { NODE_OPTIONS: `--import=${pathToFileURL(observe).href}` });
      await until(() => existsSync(attempted)); await sleep(100);
      expect(JSON.parse(read(c.stateFile)).lastScanned).toBe(c.base);
      write(release, 'resume'); expect(await first.done).toBe(0); expect(await second.done).toBe(0);
      expect(JSON.parse(read(c.stateFile)).lastScanned).toBe(target);
    } finally { write(release, 'resume'); first.child.kill(); second?.child.kill(); await first.done; if(second) await second.done; }
  }, 15000);
  it('ordinary overlapping finding runs may repeat the alert but retain every finding and the newest checkpoint', async () => {
    const c = fixture(); c.setupRemote(); write(join(c.repo, 'first-finding'), needle); c.commit(); c.push();
    const waiting = join(c.root, 'waiting'), release = join(c.root, 'release'), slow = join(c.root, 'slow');
    write(slow, `#!/bin/sh\nprintf '%s\\n' "$2" >> '${c.calls}'\ntouch '${waiting}'\nwhile [ ! -f '${release}' ]; do /bin/sleep 0.02; done\n`); chmodSync(slow, 0o755);
    const run = jobAsync(c, { FINHUB_REDACTION_NOTIFY_CMD: slow });
    try {
      await until(() => existsSync(waiting)); write(join(c.repo, 'second-finding'), needle); const second = c.commit(); c.push();
      expect(c.runJob().status).toBe(0); write(release, 'resume'); expect(await run.done).toBe(0);
      expect(JSON.parse(read(c.stateFile)).lastScanned).toBe(second);
      expect(c.alerts().match(/strażnik znalazł/g)).toHaveLength(2);
      expect(c.alerts()).toContain('1 trafień'); expect(c.alerts()).toContain('2 trafień');
    } finally { write(release, 'resume'); run.child.kill(); await run.done; }
  }, 15000);
  it('ZDOTDIR excludes all user startup files and actual inherited launchd descriptors stay empty', () => {
    const c = fixture(); c.setupRemote();
    write(join(c.repo, 'scripts/redaction-guard/nightly.ts'), `console.log('${needle}'); console.error('${needle}'); throw Error('${needle}');`);
    c.commit(); c.push(); c.git('-C', join(c.state, 'mirror.git'), 'fetch', '--quiet');
    expect(install(c).status).toBe(0); const p = plist(c), marker = join(c.root, 'startup-executed');
    for (const name of ['.zshenv', '.zprofile', '.zshrc', '.zlogin', '.zlogout']) {
      write(join(c.root, name), `print '${needle}'; print -u2 '${needle}'; /usr/bin/touch '${marker}'\n`);
    }
    expect(p.EnvironmentVariables.ZDOTDIR).toBe('/var/empty');
    const fd = openSync(p.StandardOutPath, 'a');
    try {
      const r = spawnSync('/usr/bin/env', ['-i', ...Object.entries({ ...p.EnvironmentVariables, HOME: c.root }).map(([k,v]) => `${k}=${v}`), ...p.ProgramArguments], {
        cwd: c.root, env: c.env, stdio: ['ignore', fd, fd], timeout: 15000,
      });
      expect(r.status).toBe(1); expect(c.alerts()).toContain('nie mogło wystartować');
    } finally { closeSync(fd); }
    expect(existsSync(marker)).toBe(false); expect(read(p.StandardOutPath)).toBe('');
    expect(c.alerts()).not.toContain(needle);
  });
});

describe('round 2 item 3: findings log failure and recovery', () => {
  it.each([1, 73])('only log-broken alert at %s hours; recovery retries findings before advancing', hours => {
    const c = fixture(); c.setupRemote(); const old = c.setState(c.base, hours);
    write(join(c.repo, 'finding'), needle); const target = c.commit(); c.push(); mkdirSync(c.logFile);
    expect(c.runJob().status).toBe(3); expect(read(c.stateFile)).toBe(old);
    const firstAlerts = c.alerts();
    // Check recovery even if the alert-cardinality assertion below fails.
    rmSync(c.logFile, { recursive: true }); expect(c.runJob().status).toBe(0);
    expect(JSON.parse(read(c.stateFile)).lastScanned).toBe(target);
    expect(c.alerts().slice(firstAlerts.length)).toContain('1 trafień');
    expect(c.log()).toContain('redaction guard: found — ');
    expect(firstAlerts).toBe('FinHub: strażnik danych\nFinHub: nocne sprawdzanie strażnika nie może zapisać swojego dziennika.\n');
  });
});

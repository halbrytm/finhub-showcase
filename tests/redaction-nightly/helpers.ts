import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll } from 'vitest';

export const repository = resolve(import.meta.dirname, '../..');
export const source = process.env.FINHUB_NIGHTLY_SOURCE ?? join(repository, 'scripts/redaction-guard');
export const needle = 'INVENTED_NIGHTLY_Q263_CANARY';
export const stableNode = '/opt/homebrew/opt/node@24/bin/node';
const roots: string[] = [];
export function write(path: string, body: string | Uint8Array) {
  mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, body);
}
export function read(path: string) { return existsSync(path) ? readFileSync(path, 'utf8') : ''; }
export function temp() { const root = mkdtempSync(join(tmpdir(), 'finhub-nightly-263-')); roots.push(root); return root; }
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });
export function fixture(stateSuffix = 'state') {
  const root = temp();
  const repo = join(root, 'working'); mkdirSync(repo);
  const state = join(root, stateSuffix), remote = join(root, 'remote.git');
  const notify = join(root, 'record-notify'), calls = join(root, 'alerts');
  const list = join(root, 'invented-list'); write(list, `# invented\n${needle}\n`);
  write(notify, `#!/bin/sh\nprintf '%s\\n' "$1" "$2" >> '${calls}'\nexit 0\n`); chmodSync(notify, 0o755);
  const env: NodeJS.ProcessEnv = {
    ...process.env, HOME: root, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_COUNT: '0', GIT_ALLOW_PROTOCOL: 'file', GIT_TERMINAL_PROMPT: '0',
    FINHUB_REDACT_LIST: list, FINHUB_REDACTION_STATE_DIR: state,
    FINHUB_LAUNCH_AGENTS_DIR: join(root, 'agents'), FINHUB_REDACTION_NOTIFY_CMD: notify,
    FINHUB_REDACTION_REMOTE_URL: remote,
  };
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_COMMON_DIR', 'GIT_NAMESPACE', 'NODE_OPTIONS', 'FINHUB_NODE_PATH']) delete env[name];
  const git = (...args: string[]) => execFileSync('/usr/bin/git', args, { cwd: repo, env, encoding: 'utf8', stdio: ['ignore','pipe','pipe'] }).trim();
  git('init', '-q', '-b', 'main'); git('config', 'user.name', 'Invented verifier'); git('config', 'user.email', 'verifier@example.invalid');
  const commit = (message = 'invented change') => { git('add', '.'); git('-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', 'commit', '-qm', message); return git('rev-parse', 'HEAD'); };
  write(join(repo, 'base.txt'), 'invented baseline\n'); const base = commit();
  const range = (from = base, to = 'HEAD', changes: Partial<NodeJS.ProcessEnv> = {}, cwd = repo) => spawnSync(process.execPath, [join(source, 'index.ts'), 'range', from, to], { cwd, env: { ...env, ...changes }, encoding:'utf8', timeout: 30_000, maxBuffer: 20 * 1024 * 1024 });
  const job = join(root, 'job'); mkdirSync(job);
  for (const name of ['index.ts','nightly.ts','scan.ts']) copyFileSync(join(source, name), join(job, name));
  const stateFile = join(state, 'redaction-nightly.json'), logFile = join(state, 'redaction-nightly.log');
  const setState = (sha = base, hours = 1) => { write(stateFile, JSON.stringify({ lastScanned: sha, lastSuccessAt: new Date(Date.now()-hours*3600000).toISOString() })); return read(stateFile); };
  const setupRemote = () => { git('clone', '--bare', repo, remote); mkdirSync(state, {recursive:true}); git('clone','--mirror',remote,join(state,'mirror.git')); setState(); };
  const push = () => git('push', remote, 'main', '--force');
  const runJob = (changes: Partial<NodeJS.ProcessEnv> = {}) => spawnSync(process.execPath,[join(job,'nightly.ts')],{cwd:repo, env:{...env,...changes}, encoding:'utf8', timeout:30_000});
  const alerts = () => read(calls);
  const log = () => read(logFile);
  return { root, repo, state, remote, notify, calls, list, env, git, commit, base, range, job, stateFile, logFile, setState, setupRemote, push, runJob, alerts, log };
}
export type Fixture = ReturnType<typeof fixture>;
let baseline: string | undefined;
export function baselineRepo() {
  if (!baseline) {
    const ctx = fixture(); baseline = join(ctx.root, 'baseline.git');
    execFileSync('/usr/bin/git', ['clone', '--bare', '--no-hardlinks', repository, baseline], {env:ctx.env,stdio:'pipe'});
  }
  return baseline;
}
export function install(ctx: Fixture, args: string[] = [], changes: Partial<NodeJS.ProcessEnv> = {}) {
  return spawnSync(process.execPath, [join(source,'install-nightly.ts'), '--repo', baselineRepo(), ...args], { cwd:ctx.repo, env:{...ctx.env,...changes},encoding:'utf8', timeout:30_000 });
}
export function plist(ctx: Fixture) {
  const path = join(ctx.env.FINHUB_LAUNCH_AGENTS_DIR!, 'com.finhub.redaction-nightly.plist');
  return JSON.parse(execFileSync('/usr/bin/plutil',['-convert','json','-o','-',path], {encoding:'utf8'})) as {
    StartCalendarInterval: {Hour:number;Minute:number}; EnvironmentVariables: Record<string,string>;
    ProgramArguments: string[]; StandardOutPath:string; StandardErrorPath:string;
  };
}

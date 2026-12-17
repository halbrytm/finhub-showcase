import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { baselineRepo, fixture, install, needle, plist, read, source, stableNode, write } from './helpers';

function pushJob(c:ReturnType<typeof fixture>, body?:string) {
  for(const name of ['index.ts','scan.ts','nightly.ts']) { const to=join(c.repo,'scripts/redaction-guard',name); write(to,''); copyFileSync(join(source,name),to); }
  if(body!==undefined) write(join(c.repo,'scripts/redaction-guard/nightly.ts'),body);
  c.commit('invented job'); c.push();
  c.git('-C',join(c.state,'mirror.git'),'fetch','--quiet');
}
function runPlist(c:ReturnType<typeof fixture>, p=plist(c)) {
  const r=spawnSync('/usr/bin/env',['-i',...Object.entries(p.EnvironmentVariables).map(([k,v])=>`${k}=${v}`),...p.ProgramArguments],{cwd:c.root,env:c.env,encoding:'utf8',timeout:30_000});
  write(p.StandardOutPath,read(p.StandardOutPath)+r.stdout+r.stderr);
  return r;
}
describe('N10 installer and actual zsh one-liner',()=>{
  it('writes 03:30 stable-node plist, baseline only once, and keeps state and mirror on reinstall',()=>{
    const c=fixture(); c.git('clone','--bare',c.repo,c.remote);
    const r=install(c); expect(r.status).toBe(0); const p=plist(c);
    expect(p.StartCalendarInterval).toEqual({Hour:3,Minute:30}); expect(p.EnvironmentVariables.FINHUB_REDACTION_STATE_DIR).toBe(c.state);
    expect(p.ProgramArguments.slice(0,2)).toEqual(['/bin/zsh','-c']); expect(p.ProgramArguments[2]).toContain(`'${stableNode}'`); expect(p.ProgramArguments[2]).not.toContain('/Cellar/');
    expect(p.ProgramArguments[2]).toContain('archive refs/heads/main scripts/redaction-guard'); expect(p.ProgramArguments[2]).toContain('nightly.ts');
    expect(p.StandardOutPath).toBe(join(c.state,'launchd.log')); expect(p.StandardErrorPath).toBe(p.StandardOutPath);
    expect(JSON.parse(read(c.stateFile)).lastScanned).toBe(execFileSync('/usr/bin/git',['-C',baselineRepo(),'rev-parse','274e7e3b^{commit}'],{encoding:'utf8',env:c.env}).trim());
    const old=c.setState(c.base,73), config=read(join(c.state,'mirror.git/config')); write(join(c.state,'mirror.git/keep-marker'),'invented');
    const again=install(c); expect(again.status).toBe(0); expect(read(c.stateFile)).toBe(old); expect(read(join(c.state,'mirror.git/config'))).toBe(config); expect(read(join(c.state,'mirror.git/keep-marker'))).toBe('invented');
    expect(r.stdout).toContain('launchctl bootstrap'); expect(again.stdout).toContain('launchctl bootout');
  });
  it('refuses a Cellar path and missing node without writing',()=>{
    const c=fixture(); for(const path of [process.execPath,join(c.root,'missing-node')]) { const r=install(c,[],{FINHUB_NODE_PATH:path}); expect(r.status).toBe(1); expect(existsSync(c.state)).toBe(false); expect(existsSync(c.env.FINHUB_LAUNCH_AGENTS_DIR!)).toBe(false); }
  });
  it('refuses absent baseline rather than inventing state',()=>{
    const c=fixture(); const r=spawnSync(process.execPath,[join(source,'install-nightly.ts'),'--repo',c.repo],{env:c.env,encoding:'utf8'}); expect(r.status).toBe(1); expect(existsSync(c.state)).toBe(false);
  });
  it('dry-run writes nothing into either override directory',()=>{
    const c=fixture(); const r=install(c,['--dry-run']); expect(r.status).toBe(0); expect(r.stdout).toContain('<plist'); expect(existsSync(c.state)).toBe(false); expect(existsSync(c.env.FINHUB_LAUNCH_AGENTS_DIR!)).toBe(false);
  });
  it('env -i healthy archived job runs without could-not-start alert or leakage',()=>{
    const c=fixture(); c.setupRemote(); pushJob(c); expect(install(c).status).toBe(0);
    const r=runPlist(c); expect(r.status).toBe(0); expect(c.alerts()).toBe(''); expect(c.log()).toContain('czysto');
    expect(r.stdout+r.stderr+c.log()+read(join(c.state,'launchd.log'))).not.toContain(needle);
  });
  it('env -i real findings run uses recording notifier and masked logs, not a second startup alert',()=>{
    const c=fixture(); c.setupRemote(); pushJob(c); expect(install(c).status).toBe(0);
    write(join(c.repo,`${needle}.txt`),needle); c.commit(`safe\n\n${needle}`); c.push();
    const r=runPlist(c); expect(r.status).toBe(0); expect(c.alerts()).toContain('2 trafień'); expect(c.alerts()).not.toContain('nie mogło wystartować'); expect(c.alerts()+c.log()+read(join(c.state,'launchd.log'))).not.toContain(needle);
  });
  it.each([
    ['module-level crash',`throw new Error('invented module crash')`,1],
    ['handled failure',`process.exit(3)`,3],
    ['misconfiguration',`process.exit(2)`,2],
  ])('env -i %s obeys the startup exit-code contract',(_label,body,code)=>{
    const c=fixture(); c.setupRemote(); pushJob(c,body); expect(install(c).status).toBe(0);
    const r=runPlist(c); expect(r.status).toBe(code); if(code===3) expect(c.alerts()).toBe(''); else expect(c.alerts()).toContain('nie mogło wystartować');
  });
  it('env -i missing node path alerts through override notifier',()=>{
    const c=fixture(); c.setupRemote(); pushJob(c); expect(install(c).status).toBe(0); const p=plist(c);
    p.ProgramArguments[2]=p.ProgramArguments[2]!.replaceAll(stableNode,join(c.root,'missing-node'));
    expect(runPlist(c,p).status).toBe(1); expect(c.alerts()).toContain('nie mogło wystartować');
  });
  it('env -i missing mirror/archive alerts through override notifier',()=>{
    const c=fixture(); c.setupRemote(); expect(install(c).status).toBe(0); rmSync(join(c.state,'mirror.git'),{recursive:true});
    expect(runPlist(c).status).toBe(1); expect(c.alerts()).toContain('nie mogło wystartować');
  });
  it('N5 module-level crash does not leak its error into launchd.log',()=>{
    const c=fixture(); c.setupRemote(); pushJob(c,`throw new Error('${needle}')`); expect(install(c).status).toBe(0);
    const r=runPlist(c); expect(r.status).toBe(1); expect(c.alerts()).toContain('nie mogło wystartować');
    expect(r.stdout+r.stderr+c.alerts()+read(join(c.state,'launchd.log'))).not.toContain(needle);
  });
  it('N5 archive failure does not leak a state-directory value into launchd.log',()=>{
    const c=fixture(`state-${needle}`); c.setupRemote(); expect(install(c).status).toBe(0); rmSync(join(c.state,'mirror.git'),{recursive:true});
    const r=runPlist(c); expect(r.status).toBe(1); expect(c.alerts()).toContain('nie mogło wystartować');
    expect(r.stdout+r.stderr+c.alerts()+read(join(c.state,'launchd.log'))).not.toContain(needle);
  });
  it('N10 startup must not execute unpushed user .zshenv code',()=>{
    const c=fixture(); c.setupRemote(); pushJob(c); expect(install(c).status).toBe(0);
    const marker=join(c.root,'unpushed-startup-ran'); write(join(c.root,'.zshenv'),`/usr/bin/touch '${marker}'\n`);
    const p=plist(c); p.EnvironmentVariables.HOME=c.root;
    expect(runPlist(c,p).status).toBe(0); expect(existsSync(marker)).toBe(false);
  });
  it('one-liner paths with spaces, apostrophes and XML metacharacters remain quoted',()=>{
    const c=fixture("state space ' & < >"); c.env.FINHUB_LAUNCH_AGENTS_DIR=join(c.root,"agents space ' & < >"); c.setupRemote(); pushJob(c); expect(install(c).status).toBe(0);
    expect(runPlist(c).status).toBe(0); expect(c.log()).toContain('czysto'); expect(c.alerts()).toBe('');
  });
});

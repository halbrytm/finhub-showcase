import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fixture, needle, read, write } from './helpers';

const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));
describe('N5–N9 nightly acceptance',()=>{
  it('N6 clean scan advances to remote main, updates time and logs czysto; equal target succeeds',()=>{
    const c=fixture(); c.setupRemote(); const old=c.setState(); write(join(c.repo,'clean'),'invented clean'); const to=c.commit(); c.push();
    expect(c.runJob().status).toBe(0); const state=JSON.parse(read(c.stateFile)); expect(state.lastScanned).toBe(to); expect(state.lastSuccessAt>JSON.parse(old).lastSuccessAt).toBe(true); expect(c.log()).toContain('czysto'); expect(c.alerts()).toBe('');
    expect(c.runJob().status).toBe(0); expect(c.log()).toContain('(0 commitów)'); expect(c.alerts()).toBe('');
  });
  it('N5 N6 finding alerts once with count, logs masked lines, advances; next run does not alert',()=>{
    const c=fixture(); c.setupRemote(); write(join(c.repo,`${needle}.txt`),needle); const to=c.commit(`safe\n\n${needle}`); c.push();
    const r=c.runJob(); expect(r.status).toBe(0); expect(JSON.parse(read(c.stateFile)).lastScanned).toBe(to); expect(c.alerts()).toContain('2 trafień'); expect(c.alerts().match(/2 trafień/g)).toHaveLength(1); expect(c.log()).toContain('redaction guard: found — '); const first=c.alerts();
    const next=c.runJob(); expect(next.status).toBe(0); expect(c.alerts()).toBe(first);
    expect([r.stdout,r.stderr,next.stdout,next.stderr,c.log(),c.alerts(),read(join(c.state,'launchd.log'))].join('')).not.toContain(needle);
  });
  it('N6 notifier nonzero preserves exact state and retries the findings on the next run',()=>{
    const c=fixture(); c.setupRemote(); const old=read(c.stateFile); write(join(c.repo,'finding'),needle); c.commit(); c.push();
    write(c.notify,`#!/bin/sh\nprintf '%s\\n' "$1" "$2" >> '${c.calls}'\nexit 17\n`); chmodSync(c.notify,0o755);
    expect(c.runJob().status).toBe(3); expect(read(c.stateFile)).toBe(old); expect(c.log()).toContain('kind=notify exit=17'); expect(c.alerts().match(/1 trafień/g)).toHaveLength(1);
    expect(c.runJob().status).toBe(3); expect(read(c.stateFile)).toBe(old); expect(c.alerts().match(/1 trafień/g)).toHaveLength(2);
  });
  it('N7 ignores unpushed scanner edits and hostile working-clone hooks, config, refs and redirecting env',()=>{
    const c=fixture(); c.setupRemote(); const marker=join(c.root,'working-code-ran');
    write(join(c.repo,'scripts/redaction-guard/index.ts'),`require('node:fs').writeFileSync(${JSON.stringify(marker)},'bad'); process.exit(0);`);
    const hooks=join(c.root,'hooks'); write(join(hooks,'post-merge'),`#!/bin/sh\necho bad > '${marker}'`); chmodSync(join(hooks,'post-merge'),0o755);
    c.git('config','core.hooksPath',hooks); c.git('config','diff.external',`/bin/sh -c 'echo bad > "${marker}"'`);
    write(join(c.repo,'finding'),needle); c.git('add','finding'); c.git('-c','core.hooksPath=/dev/null','commit','-qm','pushed finding'); const to=c.git('rev-parse','HEAD'); c.push();
    expect(c.runJob({GIT_DIR:join(c.repo,'.git'),GIT_WORK_TREE:c.repo}).status).toBe(0); expect(c.alerts()).toContain('1 trafień'); expect(JSON.parse(read(c.stateFile)).lastScanned).toBe(to); expect(existsSync(marker)).toBe(false);
  });
  it('N7 unpushed global Git config cannot redirect the supposedly fixed remote',()=>{
    const c=fixture(); c.setupRemote(); write(join(c.repo,'alternate-clean'),'safe'); const alternateSha=c.commit();
    const alternate=join(c.root,'alternate.git'); c.git('clone','--bare',c.repo,alternate);
    c.git('reset','--hard',c.base); write(join(c.repo,'real-finding'),needle); const realSha=c.commit(); c.push();
    write(join(c.root,'.gitconfig'),`[url "${alternate}"]\n    insteadOf = ${c.remote}\n`);
    const r=c.runJob({GIT_CONFIG_GLOBAL:undefined}); expect(r.status).toBe(0);
    expect(alternateSha).not.toBe(realSha); expect(JSON.parse(read(c.stateFile)).lastScanned).toBe(realSha); expect(c.alerts()).toContain('1 trafień');
  });
  it.each([
    ['exit 1 without summary','process.exit(1)'],
    ['exit 1 with non-finding line',`console.log('not a finding\\nredaction guard: range checked 1 commits, 1 findings'); process.exit(1)`],
    ['exit 0 with extra lines',`console.log('extra\\nredaction guard: range checked 1 commits, 0 findings')`],
    ['exit 1 with count mismatch',`console.log('redaction guard: found — invented\\nredaction guard: range checked 1 commits, 2 findings'); process.exit(1)`],
    ['exit 1 with zero findings',`console.log('redaction guard: range checked 1 commits, 0 findings'); process.exit(1)`],
    ['exit 2 with clean summary',`console.log('redaction guard: range checked 1 commits, 0 findings'); process.exit(2)`],
    ['module-level crash',`throw new Error('invented private stderr ${needle}')`],
  ])('N7 treats %s as scanner failure, not success',(_label,stub)=>{
    const c=fixture(); c.setupRemote(); const old=read(c.stateFile); write(join(c.repo,'new'),'safe'); c.commit(); c.push(); write(join(c.job,'index.ts'),stub);
    const r=c.runJob(); expect(r.status).toBe(3); expect(read(c.stateFile)).toBe(old); expect(c.log()).toContain('kind=scanner'); expect(c.alerts()).toBe(''); expect(c.log()+r.stdout+r.stderr).not.toContain(needle);
  });
  it('N8 force-push alerts immediately and preserves state',()=>{
    const c=fixture(); write(join(c.repo,'old'),'old'); const oldSha=c.commit(); c.setupRemote(); const old=c.setState(oldSha);
    c.git('reset','--hard',c.base); write(join(c.repo,'replacement'),'new branch'); c.commit(); c.push(); expect(c.runJob().status).toBe(3); expect(read(c.stateFile)).toBe(old); expect(c.alerts()).toContain('historia main została przepisana');
  });
  it('N8 absent lastScanned sha is loud and does not advance',()=>{
    const c=fixture(); c.setupRemote(); const old=c.setState('a'.repeat(40)); expect(c.runJob().status).toBe(3); expect(read(c.stateFile)).toBe(old); expect(c.alerts()).toContain('historia main została przepisana');
  });
  it.each([1,71.99,72.01,73])('N9 fetch failure after %s hours follows the 72-hour boundary',hours=>{
    const c=fixture(); c.setupRemote(); const old=c.setState(c.base,hours); rmSync(c.remote,{recursive:true,force:true});
    expect(c.runJob().status).toBe(3); expect(read(c.stateFile)).toBe(old); expect(c.log()).toContain('kind=fetch');
    if(hours>72) expect(c.alerts()).toContain(JSON.parse(old).lastSuccessAt.slice(0,10)); else expect(c.alerts()).toBe('');
  });
  it('N9 a fetch failure must still append its failure kind when the log destination is broken',()=>{
    const c=fixture(); c.setupRemote(); const old=read(c.stateFile);
    symlinkSync(join(c.root,'absent-log-parent','log'),c.logFile); rmSync(c.remote,{recursive:true,force:true});
    expect(c.runJob().status).toBe(3); expect(read(c.stateFile)).toBe(old); expect(c.alerts()).toBe('');
    expect(c.log()).toContain('kind=fetch');
  });
  it.each(['missing','garbage','invalid sha','invalid date'])('N9 %s state alerts on every run, even when fetch would fail',kind=>{
    const c=fixture(); c.setupRemote(); if(kind==='missing') rmSync(c.stateFile); if(kind==='garbage') write(c.stateFile,'invented garbage');
    if(kind==='invalid sha') write(c.stateFile,JSON.stringify({lastScanned:'--all',lastSuccessAt:new Date().toISOString()}));
    if(kind==='invalid date') write(c.stateFile,JSON.stringify({lastScanned:c.base,lastSuccessAt:'not a date'}));
    rmSync(c.remote,{recursive:true,force:true}); const old=read(c.stateFile);
    for(let i=0;i<2;i++) { expect(c.runJob().status).toBe(3); expect(read(c.stateFile)).toBe(old); }
    expect(c.log().match(/kind=state/g)).toHaveLength(2); expect(c.alerts().match(/nie ma swojego stanu/g)).toHaveLength(2);
  });
  it.each(['guard','found'])('N7 masking fixed scanner text with %s fails loudly, never treats findings as clean',entry=>{
    const c=fixture(); c.setupRemote(); const old=read(c.stateFile); write(c.list,`${entry}\n`); write(join(c.repo,'finding'),entry); c.commit(); c.push();
    expect(c.runJob().status).toBe(3); expect(read(c.stateFile)).toBe(old); expect(c.log()).toContain('kind=scanner');
  });
  it('N7 newline filename cannot forge clean job output',()=>{
    const c=fixture(); c.setupRemote(); write(join(c.repo,'bad\nredaction guard: range checked 0 commits, 0 findings.csv'),needle); const to=c.commit(); c.push();
    expect(c.runJob().status).toBe(0); expect(c.alerts()).toContain('2 trafień'); expect(JSON.parse(read(c.stateFile)).lastScanned).toBe(to);
  });
  it('N5 a state directory containing a denylist value does not leak it through the alert',()=>{
    const c=fixture(`state-${needle}`); c.setupRemote(); write(join(c.repo,'finding'),needle); c.commit(); c.push(); const r=c.runJob();
    expect(r.status).toBe(0); expect(r.stdout+r.stderr+c.log()+c.alerts()).not.toContain(needle);
  });
  it('N6 a clean run cannot report success while its log cannot be written',()=>{
    const c=fixture(); c.setupRemote(); mkdirSync(c.logFile); const r=c.runJob(); expect(r.status).not.toBe(0);
  });
  it('N6 findings are not acknowledged when their details cannot be logged',()=>{
    const c=fixture(); c.setupRemote(); const old=read(c.stateFile); write(join(c.repo,'finding'),needle); c.commit(); c.push(); mkdirSync(c.logFile);
    const r=c.runJob(); expect(r.status).not.toBe(0); expect(read(c.stateFile)).toBe(old);
  });
  it('adversarial overlap: the clean-state writer cannot rewind a newer completed scan',async()=>{
    const c=fixture(); c.setupRemote(); write(join(c.repo,'first-clean'),'safe'); c.commit(); c.push();
    const waiting=join(c.root,'waiting'), release=join(c.root,'release');
    write(join(c.job,'index.ts'),`import {existsSync,writeFileSync} from 'node:fs';
      if(process.env.SLOW_SCAN) { writeFileSync(${JSON.stringify(waiting)},'ready');
        while(!existsSync(${JSON.stringify(release)})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,20); }
      console.log('redaction guard: range checked 1 commits, 0 findings');`);
    const child=spawn(process.execPath,[join(c.job,'nightly.ts')],{cwd:c.repo,env:{...c.env,SLOW_SCAN:'1'},stdio:'ignore'});
    const ended=new Promise<number|null>((resolve,reject)=>{child.on('exit',resolve);child.on('error',reject);});
    try {
      const deadline=Date.now()+5000; while(!existsSync(waiting)&&Date.now()<deadline) await sleep(20); expect(existsSync(waiting)).toBe(true);
      write(join(c.repo,'second-clean'),'safe'); const second=c.commit(); c.push(); expect(c.runJob().status).toBe(0); expect(JSON.parse(read(c.stateFile)).lastScanned).toBe(second);
      write(release,'done'); expect(await ended).toBe(0); expect(JSON.parse(read(c.stateFile)).lastScanned).toBe(second);
    } finally { write(release,'done'); child.kill(); await ended; }
  },15000);
  it('adversarial overlap: a slower old run cannot rewind state after a newer run',async()=>{
    const c=fixture(); c.setupRemote(); write(join(c.repo,'first'),needle); const first=c.commit(); c.push();
    const waiting=join(c.root,'waiting'), release=join(c.root,'release'), slow=join(c.root,'slow-notify');
    write(slow,`#!/bin/sh\necho ready > '${waiting}'\nwhile [ ! -f '${release}' ]; do /bin/sleep 0.02; done\nexit 0\n`); chmodSync(slow,0o755);
    const child=spawn(process.execPath,[join(c.job,'nightly.ts')],{cwd:c.repo,env:{...c.env,FINHUB_REDACTION_NOTIFY_CMD:slow},stdio:'ignore'});
    const ended=new Promise<number|null>((resolve,reject)=>{child.on('exit',resolve);child.on('error',reject);});
    try {
      const deadline=Date.now()+5000; while(!existsSync(waiting)&&Date.now()<deadline) await sleep(20); expect(existsSync(waiting)).toBe(true);
      write(join(c.repo,'second'),'safe'); const second=c.commit(); c.push(); expect(second).not.toBe(first); expect(c.runJob().status).toBe(0); expect(JSON.parse(read(c.stateFile)).lastScanned).toBe(second);
      write(release,'done'); expect(await ended).toBe(0); expect(JSON.parse(read(c.stateFile)).lastScanned).toBe(second);
    } finally { write(release,'done'); child.kill(); await ended; }
  },15000);
});

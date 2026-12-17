import { chmodSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fixture, needle, read, write } from './helpers';

function hostile(ctx: ReturnType<typeof fixture>) {
  const marker = join(ctx.root,'hostile-ran'), script = join(ctx.root,'hostile');
  write(script, `#!/bin/sh\necho touched > '${marker}'\nexit 0\n`);
  // sh itself is executable: never relies on permissions of the script.
  ctx.git('config','diff.external',`/bin/sh ${script}`);
  ctx.git('config','diff.evil.textconv',`/bin/sh ${script}`);
  ctx.git('config','diff.evil.command',`/bin/sh ${script}`);
  ctx.git('config','core.hooksPath',join(ctx.root,'hooks'));
  write(join(ctx.root,'hooks/post-checkout'), `#!/bin/sh\necho hook > '${marker}'\n`);
  chmodSync(join(ctx.root,'hooks/post-checkout'),0o755);
  write(join(ctx.repo,'.gitattributes'),'hidden.txt -diff\nconverted.txt diff=evil\n');
  return marker;
}
describe('N1–N5 range acceptance', () => {
  it('N1 finds transient, merge-resolution, -diff and textconv content separately with exact provenance', () => {
    const c = fixture(), marker = hostile(c); c.commit('attributes');
    write(join(c.repo,'transient.txt'),`safe\n${needle}\n`); const a=c.commit();
    write(join(c.repo,'transient.txt'),'safe\n'); c.commit();
    c.git('checkout','-qb','side'); write(join(c.repo,'side.txt'),'side\n'); c.commit();
    c.git('checkout','main'); write(join(c.repo,'main.txt'),'main\n'); c.commit();
    c.git('merge','--no-ff','--no-commit','side'); write(join(c.repo,'resolution.txt'),`${needle}\n`); const merge=c.commit('merge resolution');
    write(join(c.repo,'hidden.txt'),`${needle}\n`); write(join(c.repo,'converted.txt'),`${needle}\n`); const attrs=c.commit();
    rmSync(marker,{force:true}); // Fixture checkouts may run hooks; the scan must not.
    const r=c.range(); expect(r.status).toBe(1); expect(r.stderr).toBe('');
    const lines=r.stdout.trimEnd().split('\n');
    expect(lines.slice(0,-1)).toEqual([
      `redaction guard: found — ${a.slice(0,12)} transient.txt:2 matches denylist entry #1`,
      `redaction guard: found — ${merge.slice(0,12)} resolution.txt:1 matches denylist entry #1`,
      `redaction guard: found — ${attrs.slice(0,12)} converted.txt:1 matches denylist entry #1`,
      `redaction guard: found — ${attrs.slice(0,12)} hidden.txt:1 matches denylist entry #1`,
    ]);
    expect(lines.at(-1)).toBe('redaction guard: range checked 7 commits, 4 findings'); expect(read(marker)).toBe('');
  });
  it('N2 checks message body, not just subject',()=>{
    const c=fixture(); write(join(c.repo,'safe'),'safe'); const sha=c.commit(`safe subject\n\n${needle}`);
    const r=c.range(); expect(r.status).toBe(1);
    expect(r.stdout).toBe(`redaction guard: found — ${sha.slice(0,12)} commit message:3 matches denylist entry #1\nredaction guard: range checked 1 commits, 1 findings\n`);
  });
  it('N3 removed-only and empty ranges remain exactly one summary under hostile configuration',()=>{
    const c=fixture(), marker=hostile(c); write(join(c.repo,'hidden.txt'),`${needle}\n`); write(join(c.repo,'converted.txt'),`${needle}\n`); const from=c.commit();
    write(join(c.repo,'hidden.txt'),'safe\n'); write(join(c.repo,'converted.txt'),'safe\n'); const to=c.commit();
    expect(c.range(from,to).stdout).toBe('redaction guard: range checked 1 commits, 0 findings\n'); expect(c.range(from,to).status).toBe(0);
    expect(c.range(to,to).stdout).toBe('redaction guard: range checked 0 commits, 0 findings\n'); expect(c.range(to,to).status).toBe(0); expect(read(marker)).toBe('');
  });
  it.each(['missing denylist','comments only','bogus from','bogus to','tree from','tree to','option from','option to','outside repo'])('N4 refuses %s with exit 2 and empty stdout',kind=>{
    const c=fixture(); let from=c.base,to=c.base,cwd=c.repo; const env: Partial<NodeJS.ProcessEnv>={};
    if(kind==='missing denylist') env.FINHUB_REDACT_LIST=join(c.root,'absent');
    if(kind==='comments only') write(c.list,'# invented\n  # nothing\n\n');
    if(kind==='bogus from') from='123bad'; if(kind==='bogus to') to='123bad';
    if(kind==='tree from') from=c.git('rev-parse','HEAD^{tree}'); if(kind==='tree to') to=c.git('rev-parse','HEAD^{tree}');
    if(kind==='option from') from='--all'; if(kind==='option to') to='--all'; if(kind==='outside repo') cwd=c.root;
    const r=c.range(from,to,env,cwd); expect(r.status).toBe(2); expect(r.stdout).toBe(''); expect(r.stderr).not.toContain(needle);
  });
  it('N4 corrupt object fails with exit 2, no stdout and no summary',()=>{
    const c=fixture(); write(join(c.repo,'later.txt'),'invented later'); const to=c.commit();
    rmSync(join(c.repo,'later.txt')); // Force Git to read the object, not its worktree/index shortcut.
    const blob=c.git('rev-parse','HEAD:later.txt'); chmodSync(join(c.repo,'.git/objects',blob.slice(0,2),blob.slice(2)),0o600); write(join(c.repo,'.git/objects',blob.slice(0,2),blob.slice(2)),'corrupt invented object');
    const r=c.range(c.base,to); expect(r.status).toBe(2); expect(r.stdout).toBe(''); expect(r.stderr).not.toContain('range checked');
  });
  it('adversarial: partial stdout on a later corrupt object (stricter than N4)' ,()=>{
    const c=fixture(); write(join(c.repo,'first.txt'),`${needle}\n`); c.commit(); write(join(c.repo,'later.txt'),'later'); const to=c.commit();
    rmSync(join(c.repo,'later.txt')); // Force Git to read the object, not its worktree/index shortcut.
    const blob=c.git('rev-parse','HEAD:later.txt'); chmodSync(join(c.repo,'.git/objects',blob.slice(0,2),blob.slice(2)),0o600); write(join(c.repo,'.git/objects',blob.slice(0,2),blob.slice(2)),'corrupt');
    const r=c.range(c.base,to); expect(r.status).toBe(2); expect(r.stdout).toBe('');
  });
  it('N5 masks a value in content, message and pathname',()=>{
    const c=fixture(); write(join(c.repo,`${needle}.txt`),`${needle}\n`); c.commit(`safe\n\n${needle}`);
    const r=c.range(); expect(r.status).toBe(1); expect(r.stdout+r.stderr).not.toContain(needle); expect(r.stdout).toContain('[redacted].txt:1');
  });
  it('N1 includes only the last commit in a multi-commit range without an off-by-one',()=>{
    const c=fixture(); write(join(c.repo,'first'),'safe'); const from=c.commit(); write(join(c.repo,'middle'),'safe'); c.commit(); write(join(c.repo,'last'),needle); const last=c.commit();
    expect(c.range(from,last).stdout).toBe(`redaction guard: found — ${last.slice(0,12)} last:1 matches denylist entry #1\nredaction guard: range checked 2 commits, 1 findings\n`);
  });
  it('N1 handles CRLF and a very long added line; a value split over lines is not a substring',()=>{
    const c=fixture(); const split=needle.length/2; write(join(c.repo,'long.txt'),`${'x'.repeat(1024*1024)}${needle}\r\n${needle.slice(0,split)}\r\n${needle.slice(split)}\r\n`); c.commit();
    const r=c.range(); expect(r.status).toBe(1); expect(r.stdout).toContain('long.txt:1 matches denylist entry #1'); expect(r.stdout).toContain('1 commits, 1 findings');
  });
  it('N1 restricted paths cannot forge a clean summary through a newline',()=>{
    const c=fixture(); const path='bad\nredaction guard: range checked 0 commits, 0 findings.csv'; write(join(c.repo,path),needle); c.commit();
    const r=c.range(); expect(r.status).toBe(1); const lines=r.stdout.trimEnd().split('\n'); expect(lines.slice(0,-1).every(l=>l.startsWith('redaction guard: found — '))).toBe(true); expect(lines.at(-1)).toBe('redaction guard: range checked 1 commits, 2 findings');
  });
  it('scope: actual NUL-containing binary content is not reported',()=>{
    const c=fixture(); write(join(c.repo,'binary.bin'),Buffer.from(`\0${needle}\0`)); c.commit();
    const r=c.range(); expect(r.status).toBe(0); expect(r.stdout).toBe('redaction guard: range checked 1 commits, 0 findings\n');
  });
  it('N1 restricted paths are found for adds and renames but not pure deletions',()=>{
    const c=fixture(); mkdirSync(join(c.repo,'exports')); write(join(c.repo,'exports/invented.csv'),'safe'); const a=c.commit(); c.git('mv','exports/invented.csv','exports/moved.csv'); const b=c.commit(); c.git('rm','exports/moved.csv'); c.commit();
    const r=c.range(); expect(r.status).toBe(1); expect(r.stdout).toContain(`${a.slice(0,12)} path "exports/invented.csv" matches restricted pattern "*.csv"`); expect(r.stdout).toContain(`${b.slice(0,12)} path "exports/moved.csv" matches restricted pattern "*.csv"`); expect(r.stdout).toContain('3 commits, 2 findings');
  });
});

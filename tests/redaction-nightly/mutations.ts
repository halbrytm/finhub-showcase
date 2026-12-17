/** Mutation work happens only in disposable external copies; never modifies implementation. */
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
const root=resolve(import.meta.dirname,'../..'), src=join(root,'scripts/redaction-guard');
const mutants=[
  {name:'handled exit code 3 changed to 1',file:'nightly.ts',before:'const EXIT_HANDLED_FAILURE = 3;',after:'const EXIT_HANDLED_FAILURE = 1;',filter:'N9 fetch failure after 1 hours'},
  {name:'launch one-liner accepts crash exit 1',file:'install-nightly.ts',before:'[ "$rc" -ne 3 ]',after:'[ "$rc" -ne 1 ]',filter:'env -i module-level crash'},
  {name:'clean scanner summary validation removed',file:'nightly.ts',before:'scan.code === 0 && summary && found === 0 && otherLines.length === 0',after:'scan.code === 0',filter:'exit 0 with extra lines'},
  {name:'--text removed from range',file:'index.ts',before:'        "--text",\n',after:'',filter:'N1 finds transient'},
  {name:'72-hour threshold changed to 720 hours',file:'nightly.ts',before:'72 * 60 * 60 * 1000',after:'720 * 60 * 60 * 1000',filter:'N9 fetch failure after 73 hours'},
  {name:'state advanced before notifier succeeds',file:'nightly.ts',before:'    const delivered = notify(',after:'    writeState({ lastScanned: target, lastSuccessAt: nowIso });\n    const delivered = notify(',filter:'N6 notifier nonzero'},
];
for(const m of mutants) {
  const dir=mkdtempSync(join(tmpdir(),'finhub-nightly-mutation-'));
  try {
    for(const name of ['index.ts','nightly.ts','install-nightly.ts','scan.ts']) copyFileSync(join(src,name),join(dir,name));
    const path=join(dir,m.file), original=readFileSync(path,'utf8');
    if(!original.includes(m.before)) throw new Error(`missing mutation anchor: ${m.name}`);
    writeFileSync(path,original.replace(m.before,m.after));
    const env:NodeJS.ProcessEnv={...process.env,FINHUB_NIGHTLY_SOURCE:dir}; delete env.NODE_OPTIONS; delete env.npm_config_ignore_scripts;
    const result=spawnSync(process.execPath,[join(root,'node_modules/vitest/vitest.mjs'),'run','redaction-nightly','-t',m.filter],{cwd:root,env,encoding:'utf8',timeout:60000});
    console.log(`\nMUTATION: ${m.name}\nexit=${result.status}\n${result.stdout}${result.stderr}`);
    if(result.status===0||result.status===null) process.exitCode=1;
  } finally { rmSync(dir,{recursive:true,force:true}); }
}
// Record an independent merge count without reading any tracked data content.
console.log('merge count:',execFileSync('/usr/bin/git',['rev-list','--count','--merges','274e7e3b..origin/main'],{cwd:root,encoding:'utf8'}).trim());

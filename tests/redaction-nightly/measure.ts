import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
const root=resolve(import.meta.dirname,'../..'), tmp=mkdtempSync(join(tmpdir(),'finhub-nightly-measure-'));
try {
  const list=join(tmp,'invented-list'), remote=join(tmp,'clone.git'); writeFileSync(list,'INVENTED_BENCHMARK_NEVER_PRESENT_Q263\n');
  const env={...process.env,HOME:tmp,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:'file',FINHUB_REDACT_LIST:list,FINHUB_REDACTION_STATE_DIR:join(tmp,'state'),FINHUB_LAUNCH_AGENTS_DIR:join(tmp,'agents'),FINHUB_REDACTION_NOTIFY_CMD:join(tmp,'unused-notifier'),FINHUB_REDACTION_REMOTE_URL:remote};
  execFileSync('/usr/bin/git',['clone','--bare','--no-hardlinks',root,remote],{env,stdio:'pipe'});
  const count=execFileSync('/usr/bin/git',['rev-list','--count','274e7e3b..HEAD'],{cwd:remote,env,encoding:'utf8'}).trim();
  const start=performance.now(); const r=spawnSync(process.execPath,[join(root,'scripts/redaction-guard/index.ts'),'range','274e7e3b','HEAD'],{cwd:remote,env,encoding:'utf8',timeout:120000,maxBuffer:10*1024*1024});
  // No historical content is printed: only the scanner's aggregate line.
  console.log(JSON.stringify({commits:count,seconds:Number(((performance.now()-start)/1000).toFixed(3)),exit:r.status,summary:r.stdout.trimEnd().split('\n').at(-1),execPath:process.execPath,merges:execFileSync('/usr/bin/git',['rev-list','--count','--merges','274e7e3b..origin/main'],{cwd:root,env,encoding:'utf8'}).trim()},null,2));
} finally { rmSync(tmp,{recursive:true,force:true}); }

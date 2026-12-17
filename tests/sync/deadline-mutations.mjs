// #154 verifier mutations. Only throwaway copies outside the repository are changed.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
const repo=resolve(import.meta.dirname,'../..');
const temp=mkdtempSync(join(tmpdir(),'finhub-154-mutations-'));
const deadline='supabase/functions/_shared/eb/deadline.ts';
const sync='supabase/functions/_shared/eb/syncRun.ts';
const deliver='supabase/functions/_shared/notify/deliver.ts';
const cases=[
  ['request floor removed',deadline,'remainingMs >= MIN_REQUEST_BUDGET_MS','remainingMs >= 0','30s ceiling'],
  ['request timeout not capped',deadline,'Math.min(REQUEST_TIMEOUT_MS, remainingMs)','remainingMs','30s ceiling'],
  ['override lengthens deadline',deadline,'value > RUN_DEADLINE_MS','value > 999999999','test override'],
  ['full timeout mislabelled',deadline,'params.timeoutMs < REQUEST_TIMEOUT_MS','params.timeoutMs <= REQUEST_TIMEOUT_MS','full 30s timeouts'],
  ['post-run starts too late',deadline,'POST_RUN_LIMIT_MS - elapsedMs >= POST_RUN_STEP_MIN_MS','elapsedMs <= POST_RUN_LIMIT_MS','post-run steps start'],
  ['send gate disabled',deadline,'elapsedMs <= POST_RUN_LIMIT_MS','true','post-run steps start'],
  ['abandon restored to 15min',sync,'5 * 60 * 1000','15 * 60 * 1000','abandon boundary'],
  ['date order reversed',sync,'left.getTime() - right.getTime()','right.getTime() - left.getTime()','null first, oldest dates'],
  ['connection admission disabled',sync,'firstAccount !== undefined && requestTimeoutMs(remainingMs()) === null','false','no bank request or access'],
  ['resume key lost',sync,'resumeContinuationKey: outcome.resumeContinuationKey','resumeContinuationKey: null','no time for next page'],
  ['cut accounts not skipped for holds',sync,'for (const later of connection.accounts.slice(fromIndex)) deadlineStoppedAccountIds.add(later.id);','void fromIndex;','no time for next page'],
  ['finishRun omitted',sync,'await ports.finishRun({ runId, status, pagesFetched, connectionOutcomes, accessCount: accessesClaimed });','/* mutation: omitted */','no bank request or access'],
  ['send admission removed',deliver,'ports.mayStartSend !== undefined && !ports.mayStartSend()','false','past 140s claims nothing'],
  ['per-device send gate removed',deliver,'if (ports.mayStartSend !== undefined && !ports.mayStartSend()) {\n          ports.log','if (false) {\n          ports.log','stops the next device send'],
  ['time_budget label missing','supabase/functions/_shared/health/errorClass.ts','if (code === TIME_BUDGET_ERROR_CODE) return ERROR_CLASS.TIME_BUDGET;','/* omitted */','exact new label'],
];
let failed=false;
function run(filter){
  return spawnSync(process.execPath,[join(repo,'node_modules/vitest/vitest.mjs'),'run','tests/sync/deadline-unit.test.ts','--root',temp,'--config',join(repo,'vitest.config.ts'),'-t',filter],{cwd:temp,encoding:'utf8',maxBuffer:2**20});
}
try {
  for(const dir of ['supabase/functions/_shared','supabase/functions/sync'])cpSync(join(repo,dir),join(temp,dir),{recursive:true});
  for(const file of ['tests/sync/deadline-unit.test.ts','tests/push-p1/decrypt.ts']){mkdirSync(dirname(join(temp,file)),{recursive:true});cpSync(join(repo,file),join(temp,file));}
  symlinkSync(join(repo,'node_modules'),join(temp,'node_modules'));
  writeFileSync(join(temp,'package.json'),'{"type":"module"}');
  for(const [name,path,from,to,filter] of cases){
    const original=readFileSync(join(temp,path),'utf8');
    if(!original.includes(from)) throw Error(`mutation target missing: ${name}`);
    const baseline=run(filter);
    if(baseline.status!==0) throw Error(`baseline failed: ${name}\n${baseline.stdout}\n${baseline.stderr}`);
    writeFileSync(join(temp,path),original.replace(from,to));
    const result=run(filter);
    writeFileSync(join(temp,path),original);
    const out=result.stdout+result.stderr;
    const caught=result.status===1 && out.includes('AssertionError');
    console.log(`${caught?'CAUGHT':'MISSED'}: ${name} -> ${filter}`);
    if(!caught){failed=true;console.log(out);}
  }
  // Diagnosis only, not a repository repair: place a check immediately before post on a copy.
  const path=join(temp,deliver);const original=readFileSync(path,'utf8');
  writeFileSync(path,original.replace('const status = await ports.post(request);','if (ports.mayStartSend !== undefined && !ports.mayStartSend()) break everyNotification;\n        const status = await ports.post(request);'));
  const diagnosis=run('does not start an HTTP send when request construction crosses');
  console.log(`COPY-ONLY DIAGNOSIS: immediate pre-post gate -> ${diagnosis.status===0?'strict D6 test passes':'still fails'}`);
  if(diagnosis.status!==0){failed=true;console.log(diagnosis.stdout+diagnosis.stderr);}
} finally { rmSync(temp,{recursive:true,force:true}); }
process.exitCode=failed?1:0;

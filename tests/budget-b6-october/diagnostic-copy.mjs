// Isolated counterfactual diagnostic. This NEVER changes repository implementation.
import { cpSync,mkdirSync,mkdtempSync,readFileSync,symlinkSync,writeFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
const scratch=mkdtempSync(join(tmpdir(),'finhub-october-diagnostic-'));
try {
  for(const [src,dst] of [['scripts/budget-import-2026','scripts/budget-import-2026'],['supabase/functions/_shared','supabase/functions/_shared'],['src/lib/transakcje/accounts.ts','src/lib/transakcje/accounts.ts']]) {
    mkdirSync(join(scratch,dst,'..'),{recursive:true});cpSync(src,join(scratch,dst),{recursive:true});
  }
  symlinkSync(resolve('node_modules'),join(scratch,'node_modules'));
  writeFileSync(join(scratch,'package.json'),'{"type":"module"}');
  const path=join(scratch,'scripts/budget-import-2026/index.ts');
  writeFileSync(path,readFileSync(path,'utf8').replace('${JSON.stringify(rows)}::jsonb','${tx.json(rows)}::jsonb'));
  console.log('COUNTERFACTUAL ONLY: JSON recordset binding repaired in an external throwaway copy, not the submitted implementation.');
  const r=spawnSync('npx',['vitest','run','tests/budget-b6-october/october.test.ts'],{encoding:'utf8',timeout:60000,env:{...process.env,OCTOBER_MUTATION_ROOT:scratch}});
  console.log(r.stdout+r.stderr);process.exitCode=r.status;
} finally {rmSync(scratch,{recursive:true,force:true});}

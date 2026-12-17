// Explicit, serial verifier probe: only a throwaway source copy outside the repository is mutated.
// The live local TEST database is snapshot/restored by each test file; no bank calls occur.
import {cpSync,mkdtempSync,mkdirSync,readFileSync,writeFileSync,symlinkSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
const root=resolve(fileURLToPath(new URL('../..',import.meta.url))),copy=mkdtempSync('/private/tmp/finhub-b4b2-mutations-');
const mutations=[
 ['forget-Y-minus-1','src/lib/budget/edit.ts','previousAmounts: amountsOf(previous)','previousAmounts: null','edits.test.ts','draft edit reloads'],
 ['omit-Y-plus-1','src/lib/budget/edit.ts','if (next === null || next.refund === null) return null;','return null; // mutated: omit propagation\n  if (next === null || next.refund === null) return null;','edits.test.ts','draft edit reloads'],
 ['overwrite-edited-refund','supabase/functions/_shared/budget/refund.ts','if (m > lastMonth || month.refundEdited)','if (m > lastMonth)','edits.test.ts','draft edit reloads'],
 ['lose-Drobne-amounts','src/lib/budget/edit.ts','moveIntoDrobne(drobneAmounts, categoryAmounts)','moveIntoDrobne(drobneAmounts, categoryAmounts.map(() => 0))','edits.test.ts','in adds, out zeros'],
 ['wrong-no-payment-message','src/lib/budget/items.ts','Dodaj co najmniej jedną płatność','Invented wrong message','edits.test.ts','empty payments'],
 ['drop-action-guard','src/app/(app)/budzet/actions.ts','  await requireMember();\n  const outcome = await performSaveLineAmount','  const outcome = await performSaveLineAmount','actions.test.ts','aal1: every action'],
 ['drop-stale-retry','src/lib/budget/edit.ts','if (code === "BU051" && attempt === 0) continue;','if (false) continue;','races.test.ts','different-cell race'],
];
try{
 mkdirSync(join(copy,'supabase/functions'),{recursive:true});mkdirSync(join(copy,'tests/rls'),{recursive:true});
 for(const path of ['src','supabase/functions/_shared','tests/support','tests/budget-b4b1','tests/budget-b4b2','tests/budget-b2','tests/budget-b3a','tests/budget-b1'])cpSync(join(root,path),join(copy,path),{recursive:true});
 for(const path of ['vitest.config.ts','supabase/config.toml','tests/rls/support.ts'])cpSync(join(root,path),join(copy,path));
 writeFileSync(join(copy,'package.json'),'{"type":"module"}');symlinkSync(join(root,'node_modules'),join(copy,'node_modules'),'dir');
 // Reproduce the two original committed fixture conflicts without touching repository tests.
 for(const [path,test,code] of [['tests/budget-b2/approval.test.ts','baseline survives each','BU056'],['tests/budget-b3a/budget-b3a-db.test.ts','part category determines eligibility','BU055']]){
  const original=spawnSync('git',['show',`HEAD:${path}`],{cwd:root,encoding:'utf8'});if(original.status!==0)throw new Error('Cannot read committed test');
  writeFileSync(join(copy,path),original.stdout);
  const result=spawnSync(join(root,'node_modules/.bin/vitest'),['run',path,'-t',test,'--reporter=verbose'],{cwd:copy,encoding:'utf8',timeout:120000});
  const out=result.stdout+result.stderr;
  // SQLSTATE is not printed by Vitest; check the exact trigger message that precedes the setup failure.
  const msg=code==='BU056'?"turn the refund off first":"move it out first";
  if(result.status!==1 || !out.includes(msg))throw new Error(`Original conflict not reproduced: ${code}\n${out}`);
  console.log(`REPRODUCED committed fixture setup ${code}: ${path} / ${test}`);
 }
 const run=(file,name)=>spawnSync(join(root,'node_modules/.bin/vitest'),['run',`tests/budget-b4b2/${file}`,'-t',name,'--reporter=verbose'],{cwd:copy,encoding:'utf8',timeout:120000});
 for(const [name,path,from,to,file,test] of mutations){
  const baseline=run(file,test);if(baseline.status!==0)throw new Error(`Baseline ${name} failed:\n${baseline.stdout}\n${baseline.stderr}`);
  const original=readFileSync(join(copy,path),'utf8');if(!original.includes(from))throw new Error(`Mutation anchor missing: ${name}`);
  writeFileSync(join(copy,path),original.replaceAll(from,to));
  const result=run(file,test);writeFileSync(join(copy,path),original);
  const failed=result.stdout+result.stderr;
  if(result.status!==1 || !failed.includes('AssertionError'))throw new Error(`Mutation ${name} not caught by assertion:\n${failed}`);
  console.log(`CAUGHT ${name} → ${file} / ${test}`);
 }
 console.log(`${mutations.length}/${mutations.length} mutations caught; every selected copy baseline passed.`);
}finally{rmSync(copy,{recursive:true,force:true});}

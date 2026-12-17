/** Mutation evidence: edits a disposable copy OUTSIDE the repository, never production code here.
 * Run sequentially with all other DB suites: node tests/mutations/smooth-98.mjs duplicates|open-only
 */
import { constants, cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { resolve, join } from 'node:path';
const root = resolve(import.meta.dirname, '../..');
const mode = process.argv[2];
if (!['duplicates','open-only'].includes(mode)) throw Error('Choose duplicates or open-only');
const copy = mkdtempSync('/private/tmp/finhub-smooth-98-mutation-');
function change(path, before, after) {
  const file = join(copy,path), old = readFileSync(file,'utf8');
  if (!old.includes(before)) throw Error('Mutation target absent: '+path);
  writeFileSync(file,old.replace(before,after));
}
try {
  // Explicit allowlist: no .env, home directories, spike responses, spreadsheets or docs.
  for (const path of ['src','supabase','scripts','tests','package.json','package-lock.json','next.config.ts','postcss.config.mjs','playwright.config.ts','vitest.config.ts','tsconfig.json','eslint.config.mjs']) {
    cpSync(join(root,path),join(copy,path),{recursive:true});
  }
  if (mode==='open-only') cpSync(join(root,'node_modules'),join(copy,'node_modules'),{recursive:true,verbatimSymlinks:true,mode:constants.COPYFILE_FICLONE});
  else symlinkSync(join(root,'node_modules'),join(copy,'node_modules'),'dir');
  const status = execFileSync('npx',['supabase','status','-o','env'],{cwd:root,encoding:'utf8',stdio:['ignore','pipe','ignore']});
  const key = /^PUBLISHABLE_KEY="?([^"\n]+)"?$/m.exec(status)?.[1];
  if (!key) throw Error('Missing local test key');
  let args;
  if (mode==='duplicates') {
    change('src/lib/seen/clear-on-open.ts','ignoreDuplicates: true','ignoreDuplicates: false');
    args=['test','--','smooth-98'];
  } else {
    change('src/app/(app)/transakcje/transaction-row.tsx','drawer.markActed([row.id]);','// mutation: no immediate clear');
    change('src/app/(app)/transakcje/[id]/details-screen.tsx','prefetch={false}','prefetch={true}');
    args=['run','test:e2e','--','smooth-98','--grep','AC20 Transakcje|S5: paired-partner'];
  }
  console.log('Mutation:',mode,'(disposable copy outside repository)');
  const result = spawnSync('npm',args,{cwd:copy,env:{...process.env,SUPABASE_URL:'http://127.0.0.1:54321',SUPABASE_PUBLISHABLE_KEY:key},encoding:'utf8',maxBuffer:10*1024*1024,timeout:10*60_000});
  process.stdout.write(result.stdout ?? '');
  process.stderr.write(result.stderr ?? '');
  if (result.error) throw result.error;
  // A mutant must fail; a green result means the verification test missed it.
  if (result.status===0) { console.error('MUTATION SURVIVED'); process.exitCode=1; }
  else if (result.status===1 && /AssertionError|Error: expect/.test((result.stdout ?? '')+(result.stderr ?? ''))) console.log('MUTATION REJECTED by assertion (see output above).');
  else throw Error('Unexpected mutation run status: '+result.status);
} finally { rmSync(copy,{recursive:true,force:true}); }

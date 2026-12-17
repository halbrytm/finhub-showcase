/** Mutate a COPY outside the repository. Each replacement SQL function is installed only in the
 * selected test's rolled-back transaction; the live local database definition never changes. */
import { cpSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync,symlinkSync } from 'node:fs';
import { dirname,join,resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const parent='/tmp/finhub-part-comments-verifier/';mkdirSync(parent,{recursive:true});
const copy=mkdtempSync(join(parent,'save-'));
for(const path of ['tests/part-comments-save','tests/part-comments-db','tests/rls','tests/support','vitest.config.ts','package.json']){
  mkdirSync(dirname(join(copy,path)),{recursive:true});cpSync(join(root,path),join(copy,path),{recursive:true});
}
symlinkSync(join(root,'node_modules'),join(copy,'node_modules'));
const source=readFileSync(join(root,'supabase/migrations/20261109200400_czesci_editor_save.sql'),'utf8');
const original=source.slice(source.indexOf('create function public.save_czesci(')).replace('create function','create or replace function');
writeFileSync(join(copy,'original.sql'),original);
const mutations=[
  {name:'membership-bypass',target:'AC72: authenticated outsiderId',change:s=>s.replace('if not public.is_household_member() then','if false then')},
  {name:'ignore-expected-amount',target:'AC35 / step 1',change:s=>s.replace('if v_transaction.amount_minor <> v_expected then','if false then')},
  {name:'ignore-status',target:'paired HOLD refuses',change:s=>s.replace('perform private.split_check_status(v_transaction);','perform 1;')},
  {name:'delete-unseen-text',target:'AC63 / step 2',change:s=>{const start=s.indexOf('-- Every other stored part');const end=s.indexOf('-- ---- step 3',start);const block=s.slice(start,end).replace(/v_fold := v_fold \|\| jsonb_build_array\([\s\S]*?\);/,'perform 1;');return s.slice(0,start)+block+s.slice(end);}},
  {name:'empty-null-folds-old-remainder',target:'AC51/61 / steps 6/8',change:s=>s.replace('v_null_joined := true;','v_null_joined := false;')},
  {name:'lose-comment-moves',target:'category swap carries comments',change:s=>{const a=s.indexOf('    update public.transaction_part_comments as c\n       set part = m.new_part');const b=s.indexOf('\n  end if;',a);return s.slice(0,a)+'    perform 1;'+s.slice(b);}},
  {name:'ignore-line-override',target:'explicit line overrides a moved mark',change:s=>s.replace('if v_key = any (v_budget_parts) then','if false then')},
  {name:'wrong-fold-author',target:'AC54 / step 9',change:s=>s.replace('v_fold, v_before, v_remainder_amount, auth.uid()','v_fold, v_before, v_remainder_amount, null')},
  {name:'rewrite-equal-structure',target:'AC50 equal structure:',change:s=>s.replace('if v_remainder_category_id is distinct from v_transaction.category_id or v_new_parts is distinct from v_before then','if true then')},
  {name:'swallow-BU018',target:'M3 catches only',change:s=>s.replace("or sqlstate 'BU016' or sqlstate 'BU017' then","or sqlstate 'BU016' or sqlstate 'BU017' or sqlstate 'BU018' then")},
];
console.log(`Mutation copy: ${copy}`);let missed=false;
for(const m of mutations){
  const env={...process.env,NO_COLOR:'1'};delete env.FORCE_COLOR;
  const args=['run','tests/part-comments-save/database.test.ts','-t',m.target];
  const baseline=spawnSync(join(root,'node_modules/.bin/vitest'),args,{cwd:copy,env,encoding:'utf8',timeout:60000});
  writeFileSync(join(copy,m.name+'-baseline.log'),baseline.stdout+baseline.stderr);
  if(baseline.status!==0||! /[1-9]\d* passed/.test(baseline.stdout))throw Error(`${m.name}: baseline failed or selected no test`);
  const changed=m.change(original);if(changed===original)throw Error(`Mutation did not apply: ${m.name}`);
  const file=join(copy,m.name+'.sql');writeFileSync(file,changed);env.FINHUB_PART_COMMENTS_MUTATION=file;
  const r=spawnSync(join(root,'node_modules/.bin/vitest'),args,{cwd:copy,env,encoding:'utf8',timeout:60000});
  const output=r.stdout+r.stderr;writeFileSync(join(copy,m.name+'.log'),output);
  // A behavioural assertion/guard refusal counts. A syntax/import/setup failure does not.
  const caught=r.status!==0 && /[1-9]\d* failed/.test(output) && !/syntax error|Failed to load|Error in setup|beforeAll/.test(output);
  console.log(`${m.name}: baseline ${baseline.status}; mutant ${r.status}; ${caught?'CAUGHT':'NOT PROVEN'}`);
  console.log(output.split('\n').filter(l=>/FAIL |AssertionError:|PostgresError:|TypeError:|Test Files|Tests  /.test(l)).join('\n'));
  if(!caught)missed=true;
}
console.log(`Full baseline and mutant outputs: ${copy}`);process.exitCode=missed?1:0;

/** Mutate an implementation COPY outside the repository. Replacement DDL is rolled back in each test. */
import {cpSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync,symlinkSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const copy=mkdtempSync('/tmp/finhub-save-one-');
for(const path of ['tests/part-comments-save-one','tests/part-comments-db','tests/rls','tests/support','vitest.config.ts','package.json']) {
  mkdirSync(dirname(join(copy,path)),{recursive:true});cpSync(join(root,path),join(copy,path),{recursive:true});
}
symlinkSync(join(root,'node_modules'),join(copy,'node_modules'));
const original=readFileSync(join(root,'supabase/migrations/20261109200300_save_part_comment.sql'),'utf8').replace('create function','create or replace function');
writeFileSync(join(copy,'original.sql'),original);
const mutations=[
 {name:'bypass-membership',test:'AC72: outsider',change:s=>s.replace('if not public.is_household_member() then','if false then')},
 {name:'omit-trim',test:'extra trimmed create',change:s=>s.replace("v_body := btrim(p_body, E' \\t\\r\\n');",'v_body := p_body;')},
 {name:'keep-empty-comment',test:'extra trimmed create',change:s=>s.replace('delete from public.transaction_part_comments as c where c.id = v_row.id;','perform 1;')},
 {name:'ignore-version',test:'stale extra update',change:s=>s.replace('if v_row.updated_at is distinct from p_expected_updated_at then','if false then')},
 {name:'wrong-author',test:'historical author/time',change:s=>s.replace('v_actor := auth.uid();',"v_actor := '00000000-0000-0000-0000-000000000001'::uuid;")},
 {name:'wrong-time',test:'historical author/time',change:s=>s.replace('updated_at = now()',"updated_at = '2000-01-01Z'::timestamptz")},
 {name:'omit-cleared',test:'extra trimmed create',change:s=>s.replace(/insert into public.transaction_cleared \(user_id, transaction_id\)[\s\S]*?on conflict do nothing;/,'perform 1;')},
 {name:'omit-vanished-fold',test:'vanished extra on a STILL',change:s=>s.replace(/perform private.fold_part_comments\([\s\S]*?\n    \);/,'perform 1;')},
 {name:'raise-vanished-limit',test:'vanished, 😀',change:s=>s.replace('if char_length(v_body) > 500 then','if char_length(v_body) > 501 then')},
 {name:'reject-500',test:'vanished, a',change:s=>s.replace('if char_length(v_body) > 500 then','if char_length(v_body) >= 500 then')},
 {name:'ignore-status',test:'expired/paired/nonexistent',change:s=>s.replace("and (t.status = 'BOOK' or t.hold_state = 'pending')",'')},
 {name:'no-remainder-disappearance',test:'remainder gone ignores stale version; whole length 0',change:s=>s.replace('if not v_part_exists then','if not v_part_exists and p_part is not null then')},
];
console.log(`Outside-repository mutation copy: ${copy}`);let missed=false;
for(const m of mutations) {
 const env={...process.env,NO_COLOR:'1'};delete env.FORCE_COLOR;delete env.FINHUB_SAVE_ONE_MUTATION;
 const args=['run','tests/part-comments-save-one/database.test.ts','-t',m.test];
 const baseline=spawnSync(join(root,'node_modules/.bin/vitest'),args,{cwd:copy,env,encoding:'utf8',timeout:60000});
 const baselineOutput=baseline.stdout+baseline.stderr;writeFileSync(join(copy,m.name+'-baseline.log'),baselineOutput);
 if(baseline.status!==0||!/[1-9]\d* passed/.test(baselineOutput))throw Error(`${m.name}: baseline did not pass/select test`);
 const mutant=m.change(original);if(mutant===original)throw Error(`${m.name}: mutation did not apply`);
 const path=join(copy,m.name+'.sql');writeFileSync(path,mutant);env.FINHUB_SAVE_ONE_MUTATION=path;
 const result=spawnSync(join(root,'node_modules/.bin/vitest'),args,{cwd:copy,env,encoding:'utf8',timeout:60000});
 const output=result.stdout+result.stderr;writeFileSync(join(copy,m.name+'.log'),output);
 const caught=result.status!==0&&/[1-9]\d* failed/.test(output)&&!/syntax error|Failed to load|beforeAll/.test(output);
 console.log(`${m.name}: baseline ${baseline.status}; mutant ${result.status}; ${caught?'CAUGHT':'NOT PROVEN'}`);
 console.log(output.split('\n').filter(l=>/FAIL |AssertionError:|PostgresError:|TypeError:|Test Files|Tests  /.test(l)).join('\n'));
 if(!caught)missed=true;
}
console.log(`Full baseline and mutant output: ${copy}`);process.exitCode=missed?1:0;

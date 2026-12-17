/** #197 mutations. Only source copies outside the repository are broken; the repository is untouched.
 * Run from the repository root: `node tests/budget-e4/supersede-mutate.mjs`. */
import {cpSync,mkdtempSync,readFileSync,writeFileSync,symlinkSync,mkdirSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {spawnSync} from 'node:child_process';
const root=process.cwd(),copy=mkdtempSync('/private/tmp/finhub-197-mutations-');
for(const p of ['src','supabase/functions/_shared','tests/budget-e4','tests/budget-b4b1','tests/budget-b4b2','tests/support']){mkdirSync(resolve(copy,p,'..'),{recursive:true});cpSync(join(root,p),join(copy,p),{recursive:true});}
cpSync(join(root,'vitest.config.ts'),join(copy,'vitest.config.ts'));mkdirSync(join(copy,'supabase'),{recursive:true});cpSync(join(root,'supabase/config.toml'),join(copy,'supabase/config.toml'));
writeFileSync(join(copy,'package.json'),'{"type":"module"}');symlinkSync(join(root,'node_modules'),join(copy,'node_modules'));
const grid='src/app/(plan)/plan/[rok]/plan-grid.tsx';
const cases=[
 ['M1','perform does not drop superseded failed ops','const left = trimChange(entry.change, covered);','const left = entry.change;'],
 ['M2','dispatch does not trim before sending','const change = trimChange(given.change, coveredAfter(given.id));','const change = given.change;'],
 ['M3','a failure after a later op is kept whole','const left = trimChange(op.change, coveredAfter(op.id));','const left = op.change;'],
 ['M4','an op covers itself','if (entry.id > id)','if (entry.id >= id)'],
 ['M5','a partly covered drag is sent whole','if (amounts.length === write.amounts.length && refunds.length === write.refunds.length) return change;','return change;'],
 ['M6','trimmed months keep their failed marks','cells: change.cells.filter((cell) => left.has(Number(cell.slice(cell.lastIndexOf("#") + 1)))),\n    };\n  }\n  if (write.kind === "item-months")','cells: change.cells,\n    };\n  }\n  if (write.kind === "item-months")'],
 ['M7','an amount target without its month','return { sets: named([`amount:${write.month}`]), decides: named([`amount:${write.month}`]) };','return { sets: named(["amount"]), decides: named(["amount"]) };'],
 ['M8','a target without its entity','const named = (fields: string[]) => fields.map((field) => `${entity}|${field}`);','const named = (fields: string[]) => fields.map((field) => `x|${field}`);'],
 ['M9','a refund cell targets the amount cell','return { sets: named([`refund:${write.month}`]), decides: named([`refund:${write.month}`]) };','return { sets: named([`amount:${write.month}`]), decides: named([`amount:${write.month}`]) };'],
 ['M10','retry in reverse order','for (const op of ops) if (op.status === "failed" || op.status === "waiting") dispatch(op);','for (const op of [...ops].reverse()) if (op.status === "failed" || op.status === "waiting") dispatch(op);'],
 ['M11','no entity chain','const before = chains.current.get(key) ?? Promise.resolve();','const before = Promise.resolve();'],
 ['M12','item months trim ignores partial','if (months.length === write.months.length) return change;','return change;'],
 ['M13','made log never written','made.current.push({ id: op.id, sets });','// mutated: not logged'],
];
const run=()=>spawnSync(join(root,'node_modules/.bin/vitest'),['run','tests/budget-e4/supersede.test.ts','--reporter=verbose'],{cwd:copy,encoding:'utf8',timeout:180000,maxBuffer:10*1024*1024});
const failing=(out)=>[...out.matchAll(/^\s*×\s+(.+?)\s+\d+ms$/gm)].map(m=>m[1]);
console.log(`Copy: ${copy}`);
const original=readFileSync(join(copy,grid),'utf8');
const baseline=run();const base=failing(baseline.stdout+baseline.stderr);writeFileSync(join(copy,'baseline.log'),baseline.stdout+baseline.stderr);
console.log(`BASELINE failing (${base.length}):`);for(const t of base)console.log(`  - ${t}`);
// The implementation before #197 (8537abb^), on the same tests.
const before=spawnSync('git',['show',`8537abb^:${grid}`],{cwd:root,encoding:'utf8',maxBuffer:10*1024*1024});
if(before.status===0){writeFileSync(join(copy,grid),before.stdout);const r=run();const out=r.stdout+r.stderr;writeFileSync(join(copy,'pre-fix.log'),out);writeFileSync(join(copy,grid),original);
 const f=failing(out).filter(t=>!base.includes(t));console.log(`PRE-FIX (8537abb^): ${f.length} more failing:`);for(const t of f)console.log(`  - ${t}`);}
else console.log('PRE-FIX: git show failed');
for(const [id,label,from,to] of cases){
 if(!original.includes(from)){console.log(`ANCHOR MISSING ${id}: ${label}`);continue;}
 writeFileSync(join(copy,grid),original.replaceAll(from,to));const r=run();writeFileSync(join(copy,grid),original);const out=r.stdout+r.stderr;writeFileSync(join(copy,`${id}.log`),out);
 const f=failing(out).filter(t=>!base.includes(t));
 console.log(`${f.length>0?'CAUGHT':'SURVIVED'} ${id}: ${label}${f.length>0?` -> ${f.join(' | ')}`:''}`);
}
console.log('Copy and logs retained for audit; repository implementation untouched.');

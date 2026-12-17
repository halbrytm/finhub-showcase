/** Only source copies outside the repository are broken. No original implementation is changed. */
import {cpSync,mkdtempSync,readFileSync,writeFileSync,symlinkSync,mkdirSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {spawnSync} from 'node:child_process';
const root=process.cwd(),copy=mkdtempSync('/private/tmp/finhub-e4-mutations-');
for(const p of ['src','supabase/functions/_shared','tests/budget-e4','tests/budget-b4b1','tests/budget-b4b2','tests/support']){mkdirSync(resolve(copy,p,'..'),{recursive:true});cpSync(join(root,p),join(copy,p),{recursive:true});}
cpSync(join(root,'vitest.config.ts'),join(copy,'vitest.config.ts'));mkdirSync(join(copy,'supabase'),{recursive:true});cpSync(join(root,'supabase/config.toml'),join(copy,'supabase/config.toml'));
writeFileSync(join(copy,'package.json'),'{"type":"module"}');symlinkSync(join(root,'node_modules'),join(copy,'node_modules'));
const grid='src/app/(plan)/plan/[rok]/plan-grid.tsx',view='src/lib/budget/grid-screen.ts',rows='supabase/functions/_shared/budget/grid-rows.ts',edit='src/lib/budget/edit.ts';
const cases=[
 ['AC57','year totals zero',view,'amountTotal: line.amount.totalMinor','amountTotal: 0','figures','AC57/58'],
 ['AC58','cumulative year total drawn',grid,'<YearFigure className="text-[12.5px] font-bold text-ink-muted">—</YearFigure>','<YearFigure className="text-[12.5px] font-bold text-ink-muted">+100</YearFigure>','interactions','AC58 rendered'],
 ['AC57a','ascending magnitude',rows,'Math.abs(key.total(b)) - Math.abs(key.total(a))','Math.abs(key.total(a)) - Math.abs(key.total(b))','figures','AC57a'],
 ['AC57b','drag writes source months instead of covered',grid,'months.push(month);','months.push(current.from);','interactions','no moved handle'],
 ['AC57e','mixed cell becomes editable',grid,'month.shape === "empty" || month.shape === "payment"','month.shape === "empty" || month.shape === "payment" || month.shape === "mixed"','interactions','item payment drag'],
 ['AC57d','omit previous-year items',view,'previousPlanItems: data.previousItems.map(asItem)','previousPlanItems: []','figures','AC57d'],
 ['AC59','edit forbidden shell', 'src/components/app-shell.tsx','export function','// MUTATED forbidden shell\nexport function','figures','AC59'],
 ['AC2','drop amount writes',edit,'months[month - 1] = { ...(months[month - 1] as PlanLineMonth), amountMinor, edited };','months[month - 1] = { ...(months[month - 1] as PlanLineMonth), amountMinor: 0, edited };','writes','AC57b drag and undo'],
 ['AC5','drop sixth month write',edit,'months[month - 1] = { ...(months[month - 1] as PlanLineMonth), amountMinor, edited };','months[(month === 6 ? 5 : month) - 1] = { ...(months[month - 1] as PlanLineMonth), amountMinor, edited };','writes','AC5 approved'],
 ['AC8','include suggestions in figures',view,'suggestion: item.suggestion','suggestion: false','figures','AC8'],
 ['Usage','omit fill event',grid,'trackAction("budget_grid_filled", { months: countBucket(months.length) });','// mutated usage omitted','interactions','toast 5s'],
 ['Undo','redo instead of undo',grid,'perform(step.backward);','perform(step.forward);','interactions','committed row'],
 ['Concurrency','remove entity chain',grid,'const before = chains.current.get(key) ?? Promise.resolve();','const before = Promise.resolve();','interactions','serialize two'],
 ['Offline','send before reconnect',grid,'!navigator.onLine','false','interactions','offline writes'],
 ['Retry','discard failed mark',grid,'setStatus(op.id, ok ? "done" : "failed");','setStatus(op.id, "done");','interactions','failed save retains'],
 ['E4-a','wrong selected-year link','src/app/(app)/miesiac/budzet/header.tsx','planGridHref(Number(month.slice(0, 4)))','planGridHref(2000)','entry','E4-a'],
 ['E4-b','creation opens wrong year','src/app/(app)/miesiac/budzet/create-plan.tsx','navigate.push(planGridHref(year))','navigate.push(planGridHref(year - 1))','entry','E4-b'],
 ['W1d','omit income block',grid,'view.inflowItems.length > 0','false','interactions','W1d outside'],
 ['Phone','wrong text keyboard',grid,'inputMode="decimal"','inputMode="text"','interactions','phone tap'],
 ['W1c','forget Drobne expansion',grid,'return window.localStorage.getItem(DROBNE_KEY) === "1";','return false;','interactions','W1c remembers'],
 ['Toast','success has alert role','src/components/category-drawer/toast.tsx','role={failed ? "alert" : "status"}','role="alert"','interactions','toast backward'],
 ['Validation','allow duplicate months',edit,'if (!unique(amounts) || !unique(refunds))','if (false)','writes','untrusted malformed input'],
 ['Refunds','do not propagate Y+1',edit,'if (next === null || next.refund === null) return null;','return null; // mutated\n  if (next === null || next.refund === null) return null;','writes','AC17–19'],
 ['Atomicity','commit first month separately then main write refuses',edit,'return saveLine(supabase, lineId, ({ line, previous, next }) => {\n    if (refunds.length','await performSaveLineAmount(supabase, {lineId,month:amounts[0]?.month,amountMinor:amounts[0]?.amountMinor});\n  return saveLine(supabase, lineId, ({ line, previous, next }) => {\n    if (refunds.length','writes','atomicity'],
 ['Route','omit UsageMount','src/app/(plan)/layout.tsx','<UsageMount person={usagePerson()} />','<span />','route','plan layout mounts'],
 ['Access','omit server action guard','src/app/(plan)/plan/[rok]/actions.ts','await requireMember();','// guard omitted','writes','access:'],
];
const run=(file,test)=>spawnSync(join(root,'node_modules/.bin/vitest'),['run',`tests/budget-e4/${file}.test.ts`,'-t',test,'--reporter=verbose'],{cwd:copy,env:{...process.env,FINHUB_E4_BASE:root},encoding:'utf8',timeout:180000,maxBuffer:10*1024*1024});
console.log(`Copy: ${copy}`);
for(const [ac,label,path,from,to,file,test] of cases){
 const baseline=run(file,test);writeFileSync(join(copy,`${ac}-baseline.log`),baseline.stdout+baseline.stderr);
 if(baseline.status!==0){console.log(`BASELINE FAILED ${ac}: ${label}; see ${copy}/${ac}-baseline.log`);continue;}
 const original=readFileSync(join(copy,path),'utf8');if(!original.includes(from)){console.log(`ANCHOR MISSING ${ac}: ${label}`);continue;}
 writeFileSync(join(copy,path),original.replaceAll(from,to));const result=run(file,test);writeFileSync(join(copy,path),original);const out=result.stdout+result.stderr;writeFileSync(join(copy,`${ac}.log`),out);
 console.log(`${result.status===1&&out.includes('AssertionError')?'CAUGHT':'SURVIVED/ERROR'} ${ac}: ${label} -> ${file} / ${test}`);
}
console.log('Copy and individual logs retained for audit; repository implementation untouched.');

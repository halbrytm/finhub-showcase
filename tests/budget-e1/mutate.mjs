/** Test only external /tmp source copies; never edit implementation in the checkout. */
import {mkdtempSync,readFileSync,writeFileSync,rmSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join,resolve} from 'node:path';import {spawnSync} from 'node:child_process';
const root=process.cwd(),dir=mkdtempSync(join(tmpdir(),'finhub-e1-mutations-'));
symlinkSync(join(root,'node_modules'),join(dir,'node_modules'));
const files={ENTRY:'src/lib/budget/entry.ts',SCREEN:'src/lib/budget/screen.ts',MONEY:'supabase/functions/_shared/money.ts',CREATE:'src/app/(app)/miesiac/budzet/create-plan.tsx',LINES:'src/app/(app)/miesiac/budzet/lines-card.tsx'};
const originals=Object.fromEntries(Object.entries(files).map(([k,f])=>[k,readFileSync(f,'utf8').replace(/from "\.\/(.*?)"/g,(_,p)=>`from "${resolve(root,f,'..',p)}"`)]));
const cases=[
 ['R1','ENTRY','return value === "budzet";','return false;','per-device preference'],
 ['AC40','SCREEN','oneOffs: (oneOffsByLine.get(line.key) ?? []).map((oneOff) => oneOffRow(oneOff, drobne)),','oneOffs: [],','AC40/R6'],
 ['AC49','SCREEN','actual: formatNet(-figures.actualExpensesMinor, BASE_CURRENCY, WHOLE),','actual: formatNet(-figures.plannedExpensesMinor, BASE_CURRENCY, WHOLE),','AC49/R2'],
 ['AC51','SCREEN','const outsideEntries = [...figures.outsidePlan];','const outsideEntries = [];','AC51 only'],
 ['AC52','SCREEN','const uncategorisedCount = view?.uncategorisedCount ?? 0;','const uncategorisedCount = 0;','AC52'],
 ['AC53','SCREEN','actual: signed(-member.actualMinor),','actual: signed(0),','AC53'],
 ['AC54','SCREEN','-baseline.plannedExpensesMinor','-figures.plannedExpensesMinor','AC54'],
 ['AC55','SCREEN','data.items.filter((view) => view.plannedInMonth || view.pinnedInMonth)','data.items.filter((view) => view.plannedInMonth)','AC55'],
 ['R2','MONEY','fractionMinor >= 50','fractionMinor > 50','whole złoty'],
 ['R3','SCREEN','yearTotalOf(b) - yearTotalOf(a)','yearTotalOf(a) - yearTotalOf(b)','R3 absolute'],
 ['R4','SCREEN','`ponad plan +${formatMagnitude(inflowsLeftMinor, WHOLE)} zł`','`brakuje −${formatMagnitude(inflowsLeftMinor, WHOLE)} zł`','R4 header'],
 ['R5','CREATE','if (outcome.reason === "plan-exists") startTransition(() => router.refresh());','if (false) startTransition(() => router.refresh());','refusal plan-exists'],
 ['R6','SCREEN','    month,\n    filters: categoryId === null','    month: "2027-01",\n    filters: categoryId === null','AC40/R6'],
 ['R7','SCREEN','outsideEntries.map(({ piece, reason })','outsideEntries.filter(({reason}) => reason !== "kategoria_wycofana").map(({ piece, reason })','R7 retired'],
 ['R8','SCREEN','today >= `${year}-11-01`','today >= `${year}-10-01`','R8 B1e'],
 ['R9','SCREEN','[...new Set([...byYear.keys(), currentYear])]','[...new Set([...byYear.keys()])]','R9 sheet'],
 ['§4.10','CREATE','createPlan({ year })','createPlan({ year: year + 1 })','create success'],
];
function run(kind,filter){return spawnSync(join(root,'node_modules/.bin/vitest'),['run','tests/budget-e1','-t',filter],{cwd:root,encoding:'utf8',env:{...process.env,[`FINHUB_E1_${kind}_COPY`]:join(dir,`${kind}.tsx`)},timeout:30000});}
try{
 let count=0;
 for(const [criterion,kind,from,to,filter] of cases){
  const source=originals[kind];if(!source.includes(from))throw new Error(`Unmatched mutation: ${criterion}`);
  writeFileSync(join(dir,`${kind}.tsx`),source);
  const baseline=run(kind,filter);if(baseline.status!==0){console.log(`${criterion} BASELINE ERROR\n${baseline.stdout}\n${baseline.stderr}`);continue;}
  writeFileSync(join(dir,`${kind}.tsx`),source.replace(from,to));
  const r=run(kind,filter),out=r.stdout+r.stderr;
  const assertions=out.split('\n').filter(l=>/^ FAIL |^AssertionError:/.test(l));const caught=r.status!==0&&assertions.some(l=>l.includes('.test.ts >'));
  if(caught)count++;
  console.log(`${criterion}: ${caught?'CAUGHT':'SURVIVED/ERROR'}\n${assertions.join('\n')||out}`);
 }
 console.log(`Mutations caught: ${count}/${cases.length}`);if(count!==cases.length)process.exitCode=1;
}finally{rmSync(dir,{recursive:true,force:true});}

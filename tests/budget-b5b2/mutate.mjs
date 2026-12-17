/** Mutate only source copies outside this repository. Real HTTP uses invented local fixtures. */
import { mkdtempSync,readFileSync,writeFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
const root=resolve(fileURLToPath(new URL('../..',import.meta.url)));
const copy=mkdtempSync(join(tmpdir(),'finhub-b5b2-mutations-'));
const originals=Object.fromEntries(['month.ts','assemble.ts'].map(f=>[f,readFileSync(join(root,'src/lib/budget',f),'utf8')]));
const mutations=[
  ['baseline-from-current','assemble.ts','? baselineFigures(input.baseline) : null','? { plannedExpensesMinor: 0, plannedInflowsMinor: 0 } : null','AC4/AC54: all twelve'],
  ['baseline-refunds-added','assemble.ts','? -row.amount_minor : row.amount_minor','? row.amount_minor : row.amount_minor','baseline source signs'],
  ['baseline-on-mixed-currency','assemble.ts',`input.plan.status === "approved" && view.figures.kind !== "mixed-currencies"`,`input.plan.status === "approved"`,'counted non-PLN'],
  ['foreign-items-omitted','month.ts','if (!items.has(pin.item_id)) items.set(pin.item_id, pin.budget_items);','if (false) items.set(pin.item_id, pin.budget_items);','foreign-year item'],
  ['only-month-progress','month.ts','.in("budget_pins.item_id", ids).order(','.in("budget_pins.item_id", ids).gte("transaction_date_resolved", `${month}-01`).lt("transaction_date_resolved", `${month}-28`).order(','foreign-year item'],
  ['expired-holds-in-progress','month.ts',
    'visibleTransactions(supabase.from("transactions")\n      .select(`${TRANSACTION_COLUMNS}, budget_pins!inner(item_id)`))',
    'supabase.from("transactions")\n      .select(`${TRANSACTION_COLUMNS}, budget_pins!inner(item_id)`)',
    'holds, splits, flags and exclusions'],
  ['page-cap-silently-accepted','month.ts','if (page.length < PAGE) return rows;','return rows;','1001 pins/payments/refunds'],
  ['N-plus-one-id-queries','month.ts','const IDS = 100;','const IDS = 1;','conditional second level'],
  ['deduplication-removed','month.ts','[...itemTransactions.values()].map','transactionChunks.map','1005 month transactions'],
  ['retired-categories-omitted','assemble.ts','input.monthData.categories.map','input.monthData.categories.filter(row => row.active).map','retired category line'],
  ['embedded-month-order-trusted','assemble.ts','[...row.budget_line_months].sort((a, b) => a.month - b.month)','[...row.budget_line_months]','out-of-order embedded'],
  ['draft-shown-as-no-plan','assemble.ts','if (input.plan === null)',`if (input.plan === null || input.plan.status === "draft")`,'draft: current'],
];
function run(filter) {
  return spawnSync(join(root,'node_modules/.bin/vitest'),['run','tests/budget-b5b2','--reporter=verbose',...(filter?['-t',filter]:[])],{
    cwd:root,encoding:'utf8',timeout:60000,
    env:{...process.env,FINHUB_B5B2_LOADER_COPY:join(copy,'month.ts'),FINHUB_B5B2_ASSEMBLY_COPY:join(copy,'assemble.ts')},
  });
}
try {
  for(const [file,source] of Object.entries(originals)) writeFileSync(join(copy,file),source);
  const baseline=run();
  if(baseline.status!==0) throw new Error(`Copy baseline failed\n${baseline.stdout}\n${baseline.stderr}`);
  console.log('External-copy baseline: '+baseline.stdout.split('\n').find(l=>/^\s*Tests\s/.test(l))?.trim());
  let caught=0;
  for(const [name,file,from,to,filter] of mutations) {
    const original=originals[file];
    if(original.split(from).length!==2) throw new Error('Mutation not unique: '+name);
    writeFileSync(join(copy,file),original.replace(from,to));
    let r;try{r=run(filter);}finally{writeFileSync(join(copy,file),original);}
    const output=r.stdout+'\n'+r.stderr;
    const failed=output.split('\n').filter(l=>l.trim().startsWith('FAIL '));
    const detected=r.status!==0 && failed.some(l=>l.includes('.test.ts >'));
    if(detected)caught++;
    console.log(`${name}: ${detected?'CAUGHT':'SURVIVED/ERROR'} | ${failed[0]?.trim()??output}`);
    // Preserve concise assertion evidence as well as the named test.
    const assertion=output.split('\n').find(l=>/^AssertionError:|^Error: budget:/.test(l));
    if(assertion)console.log(assertion);
  }
  console.log(`Mutations caught: ${caught}/${mutations.length}`);
  if(caught!==mutations.length)process.exitCode=1;
} finally {rmSync(copy,{recursive:true,force:true});}

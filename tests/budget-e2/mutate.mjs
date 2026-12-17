/** Mutation targets are temporary copies outside the repository. Baseline each copy before breaking it. */
import {mkdtempSync,readFileSync,writeFileSync,rmSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join,resolve,dirname} from 'node:path';import {spawnSync} from 'node:child_process';
const root=process.cwd(),dir=mkdtempSync(join(tmpdir(),'finhub-e2-mutations-'));symlinkSync(join(root,'node_modules'),join(dir,'node_modules'));
const files={FORM:'src/lib/budget/item-form.ts',SCREEN:'src/lib/budget/item-screen.ts',COMPONENT:'src/components/budget-item/item-form.tsx',MONTH:'src/components/budget-item/month-sheet.tsx',ENTRY:'src/app/(app)/miesiac/budzet/page.tsx',ACTION:'src/app/(app)/budzet/item-actions.ts',SHELL:'src/components/app-shell.tsx'};
const cases=[
 ['AC59','SHELL','import type { ReactNode }','/* mutation */ import type { ReactNode }','AC59 app layout'],
 ['AC29','FORM','state.payments.length === 0 ? NO_PAYMENT_MESSAGE : null','false ? NO_PAYMENT_MESSAGE : null','AC29 refuses zero'],
 ['AC30','MONTH','...(withNextYear','...(true','AC30 payment month sheet'],
 ['AC30c','FORM','state.kind === "wydatek" ? readRows(state.refunds, rowErrors) : []','readRows(state.refunds, rowErrors)','AC30c switching'],
 ['AC36','SCREEN','text: "zrealizowana", tone: "zrealizowana"','text: "planowana", tone: "planowana"','AC36 completion'],
 ['AC37','SCREEN','text: "zaległa", tone: "zalegla"','text: "w trakcie", tone: "w_trakcie"','AC37'],
 ['AC38','SCREEN','if (view.refundOverdue === true)','if (false)','AC38 refund overdue'],
 ['AC39','SCREEN','    pieces,','    pieces: [],','AC39 every pinned'],
 ['Usage','COMPONENT','trackAction("budget_item_saved", itemSavedProps(payload, item === null, from), context);','/* deliberately omit success event */','Usage success'],
 ['E2-a','ENTRY','href={itemHref(row.key, month)}','href="/wrong"','E2-a every current'],
 ['E2-b','ENTRY','addHref={screen.state === "no-plan" ? null : newItemHref(month)}','addHref={null}','E2-b add exists'],
 ['E2-c','ACTION','const pinned = await performPin(supabase, {','const pinned = await (async () => ({ok: true}))({','E2-c save and pin'],
];
let caught=0;
try{for(const [ac,kind,from,to,filter] of cases){
 const f=files[kind],source=readFileSync(f,'utf8').replace(/from "(\.\.?\/[^\"]+)"/g,(_,p)=>`from "${resolve(root,dirname(f),p)}"`);if(!source.includes(from))throw Error(`Missing mutation ${ac}`);
 const copy=join(dir,`${kind}.tsx`);const run=()=>spawnSync(join(root,'node_modules/.bin/vitest'),['run','tests/budget-e2','-t',filter],{cwd:root,encoding:'utf8',timeout:90000,env:{...process.env,[`FINHUB_E2_${kind}_COPY`]:copy}});
 writeFileSync(copy,source);const base=run();if(base.status!==0){console.log(`${ac} BASELINE ERROR\n${base.stdout}\n${base.stderr}`);continue;}
 writeFileSync(copy,source.replace(from,to));const r=run(),out=r.stdout+r.stderr,lines=out.split('\n').filter(l=>/^ FAIL |^AssertionError:/.test(l));const hit=r.status!==0&&lines.some(l=>l.includes('.test.ts >'));if(hit)caught++;console.log(`${ac}: ${hit?'CAUGHT':'SURVIVED/ERROR'}\n${lines.join('\n')||out}`);
 }console.log(`Mutations caught: ${caught}/${cases.length}`);if(caught!==cases.length)process.exitCode=1;
}finally{rmSync(dir,{recursive:true,force:true});}

/** E5 round 1b mutations. Only source copies outside the repository are broken; no original file is changed.
 * Usage: node tests/budget-e5/mutate.mjs <copy-parent-dir>. Needs the local stack (approval/edits use the DB). */
import {cpSync,mkdtempSync,readFileSync,writeFileSync,symlinkSync,mkdirSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {spawnSync} from 'node:child_process';
const root=process.cwd(),parent=process.argv[2];if(!parent)throw Error('pass a directory outside the repository');
const copy=mkdtempSync(join(parent,'finhub-e5-mutations-'));
for(const p of ['src','supabase/functions/_shared','tests/budget-e5','tests/budget-e4','tests/budget-b4b1','tests/budget-b4b2','tests/support']){mkdirSync(resolve(copy,p,'..'),{recursive:true});cpSync(join(root,p),join(copy,p),{recursive:true});}
cpSync(join(root,'vitest.config.ts'),join(copy,'vitest.config.ts'));cpSync(join(root,'tsconfig.json'),join(copy,'tsconfig.json'));mkdirSync(join(copy,'supabase'),{recursive:true});cpSync(join(root,'supabase/config.toml'),join(copy,'supabase/config.toml'));
writeFileSync(join(copy,'package.json'),'{"type":"module"}');symlinkSync(join(root,'node_modules'),join(copy,'node_modules'));
const grid='src/app/(plan)/plan/[rok]/plan-grid.tsx',panel='src/app/(plan)/plan/[rok]/line-panel.tsx',itemPanel='src/app/(plan)/plan/[rok]/item-panel.tsx',
 follow='src/lib/budget/item-follow.ts',form='src/components/budget-item/item-form.tsx',edit='src/lib/budget/edit.ts',
 settings='src/lib/budget/plan-settings.ts',approve='src/lib/budget/approve.ts',refund='supabase/functions/_shared/budget/refund.ts',drobne='supabase/functions/_shared/budget/drobne.ts';
const cases=[
 ['AC6','Zatwierdź offered on an approved plan',grid,'{data.status === "draft" && (','{(data.status === "draft" || true) && (','interactions'],
 ['AC7','UI confirms 0 instead of the suggestions it names',grid,'expectedDiscarded: current.suggestions.length','expectedDiscarded: 0','interactions'],
 ['AC7','action sends 0 to budget_approve whatever was confirmed',approve,'p_expected_discarded: expected','p_expected_discarded: 0','approval'],
 ['AC17','refund rounded down instead of half up',refund,'floorDiv(2n * product + 100n, 200n)','floorDiv(2n * product, 200n)','edits'],
 ['AC18','months before January take 0 although the previous plan has the line',refund,'(previousAmounts[12 + source - 1] as number)','0','edits'],
 ['AC19','a hand-edited refund is recomputed on a p change',refund,'if (m > lastMonth || month.refundEdited) return { ...month };','if (m > lastMonth) return { ...month };','edits'],
 ['AC20','W2 accepts p = 101',settings,'return wholeIn(text, MAX_REFUND_PERCENT);','return wholeIn(text, MAX_REFUND_PERCENT + 1);','panels'],
 ['AC20','W2 p/n sent swapped (AC17–19 UI)',panel,'onRefundSettings(line, percent.value, delay.value);','onRefundSettings(line, delay.value, percent.value);','panels'],
 ['AC23','moving in does not add the category amounts',drobne,'exactSum([value, categoryAmounts[i] as number])','exactSum([value])','edits'],
 ['AC24','moved-out category keeps Drobne amounts instead of zeros',drobne,'categoryAmounts: Array.from({ length: 12 }, () => 0),','categoryAmounts: [...drobneAmounts],','edits'],
 ['Usage','budget_plan_approved device swapped',grid,'? "wide" : "phone"','? "phone" : "wide"','interactions'],
 ['Usage','W5 reports from: month',itemPanel,'from="plan_grid"','from="month"','item-race'],
 ['W2','refunded line not locked to Wydatki',panel,'lock={refunded ? { sides: ["przychody", "poza_planem"], reason: "Najpierw wyłącz zwrot" } : null}','lock={null}','panels'],
 ['W2','server refusal in-drobne said in generic words',grid,'return "Najpierw wyjmij z Drobnych wydatków";','return "Nie zapisano — plan zmienił się w międzyczasie.";','interactions'],
 ['W4','count sends distinct months, not cells',settings,'count += (month.edited ? 1 : 0) + (month.refundEdited ? 1 : 0);','count += month.edited || month.refundEdited ? 1 : 0;','edits'],
 ['Approval','does not wait for in-flight writes',grid,'await Promise.all([...chains.current.values()]);','','interactions'],
 ['Queue','a final refusal kept for Ponów',grid,'const RETRIABLE = new Set(["save-failed", "retry", "forbidden"]);','const RETRIABLE = new Set(["save-failed", "retry", "forbidden", "not-refunded"]);','interactions'],
 ['W5','mixed payment+refund cell does not open W5',grid,'(month.shape === "mixed" || month.shape === "several")','(month.shape === "several")','interactions'],
 ['Odrzuć','rejects without the confirmation',grid,'setDialog({ kind: "reject", itemId: item.itemId, name: item.record.name, pinCount: pins.get(item.itemId) ?? 0 });','confirmReject(item.itemId);','interactions'],
 ['Input','501 confirmed ids accepted',approve,'confirmedInput.length > MAX_CONFIRMED','confirmedInput.length > MAX_CONFIRMED + 1','approval'],
 // Round 2 (2026-10-28): the fixes of 8f7c7ea/aea742a.
 ['R2 W5','W5 does not follow the grid (follow not passed)',itemPanel,'follow\n        cancel={{ onCancel: onClose }}','cancel={{ onCancel: onClose }}','item-race'],
 ['R2 W5','a month changed in both is silently overwritten by the grid',follow,'if (same(typed, was)) next[list]','if (true) next[list]','item-race'],
 ['R2 W5','a month changed only in the grid is not taken (counted as a conflict)',follow,'if (same(typed, was)) next[list]','if (false) next[list]','item-race'],
 ['R2 W5','the conflict copy changed',follow,'"Kwoty tej pozycji zmieniły się w siatce.','"Kwoty zmieniły się w siatce.','item-race'],
 ['R2 W5','the conflicting month is not reloaded',follow,'    next[list] = replaceAt(next[list], month, saved[list], newKey);\n    stale.push(key);','    stale.push(key);','item-race'],
 ['R2 W5','the save goes through despite a conflict',form,'if (reloaded.stale.length > 0) {','if (false) {','item-race'],
 ['R2 W4','W4 reopened names the screen\'s months, not the refusal\'s',grid,'setDialog(dialogOf(refused.overwrites, refused.months ?? []));','setDialog(dialogOf(refused.overwrites, []));','interactions'],
 ['R2 W4','the refusal\'s months are dropped on the way to W4',grid,'const months = outcome.reason === "overwrites-changed" ? outcome.months : undefined;','const months = undefined;','interactions'],
 ['R2 W4','the re-read misses refund-only hand edits',edit,'m.edited || m.refundEdited ? [index + 1] : []','m.edited ? [index + 1] : []','edits'],
];
const run=(file)=>spawnSync('npx',['vitest','run',`tests/budget-e5/${file}.test.ts`],{cwd:copy,encoding:'utf8'});
const base=['interactions','panels','item-race','approval','edits'].map(f=>[f,run(f).status]);
console.log('baseline (unmutated copy):',base.map(([f,s])=>`${f}=${s===0?'pass':'FAIL'}`).join(' '));
for(const [ac,what,file,from,to,test] of cases){
 const path=join(copy,file),original=readFileSync(path,'utf8');
 if(!original.includes(from)){console.log(`${ac} | ${what} | NOT APPLIED (text not found)`);continue;}
 writeFileSync(path,original.replace(from,to));const r=run(test);writeFileSync(path,original);
 const failed=[...(r.stdout+r.stderr).matchAll(/^\s+×\s(.+?)\s\d+ms$/gm)].map(m=>m[1]).slice(0,3);
 console.log(`${ac} | ${what} | ${r.status===0?'MISSED':'caught'} | ${test}.test.ts${failed.length?' | '+failed.join(' ; '):''}`);
}

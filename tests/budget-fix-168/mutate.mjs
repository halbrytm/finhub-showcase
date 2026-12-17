/** Mutates source only in a throwaway external copy; each DB test snapshot/restores. */
import { cpSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
const root=resolve(fileURLToPath(new URL('..',import.meta.url)));
const copy=mkdtempSync('/private/tmp/finhub-168-mutation-');
const file='src/lib/budget/edit.ts';
const cases=[
  ['remove-empty-protection','src/lib/budget/data.ts','previous === undefined && rows.length === 0','false','last_year; edited=false; confirmed=0'],
  ['ignore-source-transactions','src/lib/budget/data.ts','previous === undefined && rows.length === 0','true','last_year: correct W4 count allows prefill and resets flags'],
  ['ignore-previous-plan','src/lib/budget/data.ts','previous === undefined && rows.length === 0','rows.length === 0','last_year: Y−1 plan alone (no transactions) still prefills, after W4'],
  ['zero-kept-amounts',file,'months: line.months.map((m) => ({ ...m }))','months: line.months.map((m) => ({ ...m, amountMinor: 0 }))','last_year; edited=false; confirmed=0'],
  ['zero-kept-refunds',file,'months: line.months.map((m) => ({ ...m }))','months: line.months.map((m) => ({ ...m, refundMinor: 0 }))','last_year; edited=false; confirmed=0'],
  ['erase-both-flags',file,'months: line.months.map((m) => ({ ...m }))','months: line.months.map((m) => ({ ...m, edited: false, refundEdited: false }))','last_year; edited=true; confirmed=0'],
  ['trust-client-confirmation',file,'confirmedOverwrites: overwritesOf(line.months),','confirmedOverwrites: 999,','last_year; edited=true; confirmed=999'],
  ['recompute-Y-plus-1',file,'nextYear: null,\n    confirmedOverwrites: overwritesOf(line.months),','nextYear: [{ month: 1, refundMinor: 0 }],\n    confirmedOverwrites: overwritesOf(line.months),','last_year; edited=false; confirmed=0'],
  ['require-W4-before-empty-check',file,'const loaded = await readPrefillContext(supabase, line.year, now);','if (refused !== null) return { outcome: refused };\n    const loaded = await readPrefillContext(supabase, line.year, now);','refund; edited=true; confirmed=undefined'],
  ['trust-client-empty-claim',file,'if (loaded.previousYearEmpty) {','if (field(input, "previousYearEmpty") === true || loaded.previousYearEmpty) {','refund: client cannot skip W4 with undefined'],
  ['forget-new-setting',file,'mode: setting.mode, refund: setting.refund, months:','mode: line.mode, refund: line.refund, months:','refund; edited=false; confirmed=0'],
];
const prior=process.argv.includes('--prior-regression');
const run=(pattern)=>spawnSync(join(root,'node_modules/.bin/vitest'),['run','tests/budget-fix-168.test.ts',...(pattern?['-t',pattern.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')]:['-t','^(?!.*expired HOLD).*'])],{cwd:copy,encoding:'utf8',timeout:120000});
try {
  for(const path of ['src','supabase/functions/_shared','tests/support','tests/budget-b4b1']) {
    mkdirSync(join(copy,path,'..'),{recursive:true}); cpSync(join(root,path),join(copy,path),{recursive:true});
  }
  for(const path of ['tests/rls/support.ts','tests/budget-fix-168.test.ts','supabase/config.toml','vitest.config.ts']) {
    mkdirSync(join(copy,path,'..'),{recursive:true}); cpSync(join(root,path),join(copy,path));
  }
  writeFileSync(join(copy,'package.json'),'{"type":"module"}');
  symlinkSync(join(root,'node_modules'),join(copy,'node_modules'),'dir');
  if (prior) {
    const current=run('expired HOLD');
    console.log('=== Current #168 source, retained expired-HOLD regression tests ===\n'+current.stdout+current.stderr);
    if(current.status!==1 || !(current.stdout+current.stderr).includes('AssertionError')) throw new Error('Expected current source to fail');
    for(const path of ['src/lib/budget/data.ts','src/lib/budget/edit.ts']) {
      const old=spawnSync('git',['show',`dee88aa^:${path}`],{cwd:root,encoding:'utf8'});
      if(old.status!==0) throw new Error('Could not read pre-fix source');
      writeFileSync(join(copy,path),old.stdout);
    }
    const old=run('expired HOLD');
    console.log('=== Pre-fix source, identical expired-HOLD regression tests ===\n'+old.stdout+old.stderr);
    if(old.status!==0) throw new Error('Pre-fix regression control failed');
    console.log('REGRESSION CONFIRMED: current source fails; identical tests pass on pre-fix data.ts/edit.ts.');
  } else {
  const baseline=run();
  console.log('=== Unmodified external-copy baseline ===\n'+baseline.stdout+baseline.stderr);
  if(baseline.status!==0) throw new Error('Copy baseline failed');
  for(const [name,path,from,to,test] of cases) {
    const original=readFileSync(join(copy,path),'utf8');
    if(!original.includes(from)) throw new Error('Missing mutation anchor: '+name);
    writeFileSync(join(copy,path),original.replaceAll(from,to));
    const result=run(test); writeFileSync(join(copy,path),original);
    const output=result.stdout+result.stderr;
    console.log(`=== ${name} ===\n${output}`);
    if(result.status!==1 || !output.includes('AssertionError')) throw new Error('Not killed by assertion: '+name);
    console.log(`CAUGHT ${name} -> ${test}`);
  }
  console.log(`${cases.length}/${cases.length} mutations caught by assertions; unmodified external-copy baseline passed.`);
  }
} finally { rmSync(copy,{recursive:true,force:true}); }

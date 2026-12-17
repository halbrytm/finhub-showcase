import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { category, cleanup, dbUrl, dir, file, finish, oldOwnRows, pair, root, row, serial, setup, snapshot, sql, transaction } from './integration-fixture.ts';

const headers = ['Status','Data (arkusz)','Opis (arkusz)','Rachunek (arkusz)','Kategoria (arkusz)','Kwota (arkusz)','ID transakcji','Data (bank)','Kwota (bank)','Sprzedawca','Opis (bank)','Kategoria po imporcie','Źródło kategorii','Korekta kategorii'];
const importScript = process.env.FINHUB_REVIEW_MUTANT_DIR ? join(process.env.FINHUB_REVIEW_MUTANT_DIR,'index.ts') : join(root, 'scripts/import-history/index.ts');
const correctionsScript = process.env.FINHUB_REVIEW_MUTANT_DIR ? join(process.env.FINHUB_REVIEW_MUTANT_DIR,'import-corrections.ts') : join(root, 'scripts/import-history/import-corrections.ts');
const invoke = (script:string,args:string[]) => spawnSync(process.execPath,[script,...args],{cwd:root,encoding:'utf8',timeout:30000});
const importWithReview = (input:string, review:string, apply=false) => invoke(importScript,['--file',input,'--db-url',dbUrl,'--review',review,...(apply?['--apply']:[])]);
const correct = (input:string,apply=false) => invoke(correctionsScript,['--file',input,'--db-url',dbUrl,...(apply?['--apply']:[])]);
const reviewPath = () => join(dir,crypto.randomUUID()+'.xlsx');
function readReview(path:string) {
  const wb=XLSX.read(readFileSync(path),{type:'buffer',cellDates:true});
  expect(wb.SheetNames).toHaveLength(1);
  const ws=wb.Sheets[wb.SheetNames[0]!]!;
  return {ws,rows:XLSX.utils.sheet_to_json<unknown[]>(ws,{header:1,defval:null})};
}
function correctionFile(rows:unknown[][], columns=headers, precedingSheet=false) {
  const wb=XLSX.utils.book_new();
  if(precedingSheet) XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([['not a review']]),'First');
  XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([columns,...rows]),'Review');
  const path=reviewPath(); writeFileSync(path,XLSX.write(wb,{bookType:'xlsx',type:'buffer'})); return path;
}
function correctionRow(id:unknown, correction:unknown, other:unknown='TRAP') {
  const r=Array(headers.length).fill(other); r[6]=id; r[13]=correction; return r;
}
beforeEach(setup);
afterEach(cleanup);
afterAll(finish);

describe('import-review: AC55, AC56, AC57 and D1-D3',()=>{
  it('AC55/D2: one ordered side-by-side row per kept sheet row and each unjoined bank row, exact headers, labels, values and post-import categories',async()=>{
    const existing=await category('Previously chosen');
    const matched=await transaction('match','2026-01-02',29,'DBIT','CAFE');
    const sibling=await transaction('sibling','2026-01-03',123457,'DBIT','CAFE');
    const prior=await transaction('prior','2026-01-04',100,'DBIT','OTHER','2026-01-04',existing,'manual');
    const empty=await transaction('empty','2026-01-05',100,'CRDT',null);
    const amb1=await transaction('amb1','2026-01-06',200,'DBIT','AMB');
    const amb2=await transaction('amb2','2026-01-06',200,'DBIT','AMB');
    for(const [id,merchant,description] of [[matched,'Invented cafe','Bank match'],[sibling,'Invented cafe','Bank sibling'],[prior,'Invented other','Bank prior'],[empty,'Invented empty','Bank empty']] as const)
      await sql.unsafe('update public.transactions set merchant_display=$1, description_raw=$2 where id=$3',[merchant,description,id]);
    const input=file([...oldOwnRows(),
      row(serial('2026-01-02'),-0.29,'Cafe','Invented account','Sheet match'),
      row(serial('2026-01-07'),-3,'Unmatched','Invented account','Sheet unmatched'),
      row(serial('2026-01-08'),-4,'Cash',null,'Sheet cash'),
      row(serial('2026-01-09'),-5,null,'Invented account','Sheet no category'),
      row(serial('2026-01-10'),'bad amount','Unreadable','Invented account','Sheet unreadable'),
      row(serial('2026-01-06'),-2,'Ambiguous','Invented account','Sheet ambiguous'),
      row(serial('2025-12-31'),-9,'Old')]);
    const dryPath=reviewPath(); const dry=importWithReview(input,dryPath);
    expect(dry.status,dry.stderr).toBe(0);
    const dryReview=readReview(dryPath);
    const applyPath=reviewPath(); const applied=importWithReview(input,applyPath,true);
    expect(applied.status,applied.stderr).toBe(0);
    const {ws,rows}=readReview(applyPath);
    expect(rows[0]).toEqual(headers);
    expect(rows).toEqual(dryReview.rows);
    expect(rows).toHaveLength(12); // header + 6 kept spreadsheet rows + 5 bank-only transactions
    expect(rows.slice(1).map(r=>r[0])).toEqual(['dopasowany','tylko w banku','tylko w banku','tylko w banku','niejednoznaczny (2 kandydatów)','tylko w banku','tylko w banku','bez dopasowania','gotówka / bez rachunku','pusta kategoria','nieczytelna kwota']);
    const joined=rows[1]!;
    expect(joined.slice(2,7)).toEqual(['Sheet match','Invented account','Cafe',-0.29,matched]);
    expect(joined.slice(8,14)).toEqual([-0.29,'Invented cafe','Bank match','Cafe','z arkusza',null]);
    expect(rows[2]!.slice(1,6)).toEqual([null,null,null,null,null]);
    expect(rows[2]![6]).toBe(sibling);
    expect(rows[2]!.slice(8,14)).toEqual([-1234.57,'Invented cafe','Bank sibling','Cafe','reguła sprzedawcy',null]);
    expect(rows[3]![6]).toBe(prior); expect(rows[3]!.slice(11,13)).toEqual(['Previously chosen','było wcześniej']);
    expect(rows[4]![6]).toBe(empty); expect(rows[4]!.slice(11,13)).toEqual([null,'brak']);
    expect(new Set([rows[6]![6],rows[7]![6]])).toEqual(new Set([amb1,amb2]));
    for(const r of rows.slice(1)) expect(r[13]).toBeNull();
    for(const i of [5,8,9,10,11]) expect(rows[i]!.slice(6,13)).toEqual(Array(7).fill(null));
    expect(ws['B2']?.t).toBe('d'); expect(ws['H2']?.t).toBe('d');
    expect((ws['B2']?.v as Date).toISOString().slice(0,10)).toBe('2026-01-02');
    expect((ws['H2']?.v as Date).toISOString().slice(0,10)).toBe('2026-01-02');
    expect(ws['F2']?.t).toBe('n'); expect(ws['I3']?.t).toBe('n');
    const db=await snapshot(); const names=new Map(db.categories.map(c=>[c.id,c.name]));
    const byRef=new Map(db.transactions.map(t=>[t.entry_reference,[names.get(t.category_id),t.category_source]]));
    expect(byRef.get('match')).toEqual(['Cafe','import']); expect(byRef.get('sibling')).toEqual(['Cafe','import']);
    expect(byRef.get('prior')).toEqual(['Previously chosen','manual']); expect(byRef.get('empty')).toEqual([undefined,null]);
  });

  it('AC56/D1: refuses repository, symlink, dot-dot, existing and missing-parent paths before touching a missing spreadsheet; writes 0600 only after success',async()=>{
    const absent=join(dir,'nonexistent-input.xlsx');
    const linked=join(dir,'repo-link'); symlinkSync(root,linked,'dir');
    const cases=[join(root,'tests','forbidden.xlsx'),`${root}/tests/../forbidden.xlsx`,join(linked,'forbidden.xlsx'),join(dir,'missing-parent','review.xlsx')];
    for(const path of cases){ const out=importWithReview(absent,path); expect(out.status).not.toBe(0); expect(out.stderr).toMatch(/review|resolve|directory/i); expect(out.stderr).not.toContain('Cannot read file'); expect(existsSync(path)).toBe(false); }
    const existing=reviewPath();writeFileSync(existing,'unchanged');
    const out=importWithReview(absent,existing);expect(out.status).not.toBe(0);expect(out.stderr).toMatch(/already exists/);expect(readFileSync(existing,'utf8')).toBe('unchanged');
    const good=file([...oldOwnRows(),row(serial('2026-02-01'),-1,'Invented')]);
    const target=reviewPath(); const ok=importWithReview(good,target);expect(ok.status,ok.stderr).toBe(0);expect(lstatSync(target).mode & 0o777).toBe(0o600);
    const failure=reviewPath(); const bad=file([row(serial('2026-02-01'),-1,'No required own-transfer categories')]);
    const failed=importWithReview(bad,failure,true);expect(failed.status).not.toBe(0);expect(existsSync(failure)).toBe(false);
  });

  it('AC57/D3: reordered headers, ignored other columns, whitespace folding, dry run, overwrite and unchanged merchant pair',async()=>{
    const beforeCategory=await category('Old'); const targetCategory=await category('New Choice');
    const id=await transaction('correct-me','2026-03-01',1299,'DBIT','SHOP','2026-03-01',beforeCategory,'import');
    await pair('SHOP',beforeCategory,'user');
    const reordered=['Korekta kategorii','Kategoria po imporcie','Opis (bank)','ID transakcji','Data (bank)','Kwota (bank)'];
    const sheet=correctionFile([['  nEW cHOICE  ','Old but must be ignored','DESCRIPTION_SENTINEL',id,'DATE_SENTINEL','AMOUNT_SENTINEL']],reordered);
    const before=await snapshot(); const dry=correct(sheet);
    expect(dry.status,dry.stderr).toBe(0);expect(await snapshot()).toEqual(before);
    expect(dry.stdout).toMatch(/1/);
    const applied=correct(sheet,true); expect(applied.status,applied.stderr).toBe(0);
    const after=await snapshot(); expect(after.transactions[0]?.category_id).toBe(targetCategory);expect(after.transactions[0]?.category_source).toBe('manual');
    expect(after.pairs).toEqual(before.pairs);
    for(const output of [dry.stdout+dry.stderr,applied.stdout+applied.stderr]) for(const secret of [id,'DATE_SENTINEL','AMOUNT_SENTINEL','DESCRIPTION_SENTINEL','Old but must be ignored','2026-03-01','1299']) expect(output).not.toContain(secret);
  });

  it.each([
    ['missing id',null,'New',/Wiersz 3/],
    ['unknown id','00000000-0000-4000-8000-000000000000','New',/Wiersz 3/],
    ['unknown category','known','Unknown category',/Wiersz 3/],
  ])('AC57: %s refuses row 3 and rolls back a good row under --apply',async(_label,badId,badCategory,pattern)=>{
    const old=await category('Old');await category('New');
    const id=await transaction('known','2026-03-01',100,'DBIT',null,'2026-03-01',old,'import');
    const sheet=correctionFile([correctionRow(id,'New'),correctionRow(badId==='known'?id:badId,badCategory)]);
    const before=await snapshot();const result=correct(sheet,true);
    expect(result.status).not.toBe(0);expect(result.stdout+result.stderr).toMatch(pattern);expect(await snapshot()).toEqual(before);
    expect(result.stdout+result.stderr).not.toContain(id);
  });

  it('AC57: whitespace-only correction is empty; one transaction updates without changing a pair',async()=>{
    const old=await category('Old');const newer=await category('New');const id=await transaction('single','2026-04-01',100,'DBIT','SHOP','2026-04-01',old,'manual');await pair('SHOP',old,'import');
    const sheet=correctionFile([correctionRow(null,'   '),correctionRow(id,' New ')]);
    const before=await snapshot();const result=correct(sheet,true);expect(result.status,result.stderr).toBe(0);
    const after=await snapshot();expect(after.transactions[0]?.category_id).toBe(newer);expect(after.transactions[0]?.category_source).toBe('manual');expect(after.pairs).toEqual(before.pairs);
  });

  it('D3: an extra sheet placed before the review is treated as the first sheet and refused',async()=>{
    const id=await transaction('first-sheet','2026-04-01',100);await category('New');
    const sheet=correctionFile([correctionRow(id,'New')],headers,true);const before=await snapshot();const result=correct(sheet,true);
    expect(result.status).not.toBe(0);expect(result.stderr).toMatch(/ID transakcji/);expect(await snapshot()).toEqual(before);
  });
});

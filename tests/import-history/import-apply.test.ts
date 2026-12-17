import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as XLSX from 'xlsx';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { category, cleanup, dbUrl, dir, file, finish, oldOwnRows, pair, root, row, run, serial, setup, snapshot, sql, transaction } from './integration-fixture.ts';

beforeEach(setup);
afterEach(cleanup);
afterAll(finish);

describe('import-apply: AC23, AC24, AC25, AC38 and D1, D3-D7', () => {
  it('AC58: Bez kategorii still joins and is created, but alone teaches no pair, leaves the transaction empty, and appears joined in review', async () => {
    const id=await transaction('unknown','2026-02-10',321,'DBIT','UNCLASSIFIED');
    const input=file([...oldOwnRows(),row(serial('2026-02-10'),-3.21,'Bez kategorii'),row(serial('2026-02-11'),-9,' bez kategorii ')]);
    const review=join(dir,crypto.randomUUID()+'.xlsx');
    const script=join(process.env.FINHUB_IMPORT_MUTANT_DIR ?? join(root,'scripts/import-history'),'index.ts');
    const output=spawnSync(process.execPath,[script,'--file',input,'--db-url',dbUrl,'--apply','--review',review],{cwd:root,encoding:'utf8',timeout:30000});
    expect(output.status,output.stderr).toBe(0);
    const s=await snapshot();
    expect(s.categories.filter(c=>c.name.toLowerCase()==='bez kategorii')).toHaveLength(1);
    expect(s.pairs).toHaveLength(0);
    expect(s.transactions).toEqual([{entry_reference:'unknown',category_id:null,category_source:null}]);
    expect(output.stdout).toContain("Joined rows labelled 'Bez kategorii' (left uncategorised by their own row): 1");
    expect(output.stdout).toContain('Joined to a stored transaction: 1');
    const wb=XLSX.read(readFileSync(review),{type:'buffer'});
    const rows=XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[wb.SheetNames[0]!]!,{header:1,defval:null});
    const joined=rows.find(r=>r[6]===id);
    expect(joined?.[0]).toBe('dopasowany');
    expect(joined?.slice(11,13)).toEqual([null,'brak']);
  });

  it('AC58: unknown-category rows consume duplicate keys, so neither joins or teaches a pair', async () => {
    await transaction('duplicate','2026-02-20',500,'DBIT','DUPLICATE-UNKNOWN');
    const input=file([...oldOwnRows(),row(serial('2026-02-20'),-5,'Bez kategorii'),row(serial('2026-02-20'),-5,'Other')]);
    const output=run(input,true);expect(output.status,output.stderr).toBe(0);
    const s=await snapshot();
    expect(s.pairs).toHaveLength(0);
    expect(s.transactions[0]?.category_id).toBeNull();
    expect(output.stdout).toContain('Ambiguous rows, left unjoined: 2');
    expect(output.stdout).toContain("Joined rows labelled 'Bez kategorii' (left uncategorised by their own row): 0");
  });

  it('AC58: two unknown-category rows cannot outvote one real category; they receive its merchant pair, including a spelling variant', async () => {
    const unknownId=await transaction('unknown-a','2026-03-01',100,'DBIT','ONE-MERCHANT');
    await transaction('unknown-b','2026-03-02',200,'DBIT','ONE-MERCHANT');
    await transaction('known','2026-03-03',300,'DBIT','ONE-MERCHANT');
    const input=file([...oldOwnRows(),row(serial('2026-03-01'),-1,'Bez kategorii'),row(serial('2026-03-02'),-2,' bez kategorii '),row(serial('2026-03-03'),-3,'X')]);
    const review=join(dir,crypto.randomUUID()+'.xlsx');
    const script=join(process.env.FINHUB_IMPORT_MUTANT_DIR ?? join(root,'scripts/import-history'),'index.ts');
    const output=spawnSync(process.execPath,[script,'--file',input,'--db-url',dbUrl,'--apply','--review',review],{cwd:root,encoding:'utf8',timeout:30000});
    expect(output.status,output.stderr).toBe(0);
    const s=await snapshot();const names=new Map(s.categories.map(c=>[c.id,c.name]));
    expect(s.pairs.map(p=>[p.merchant_key,names.get(p.category_id),p.origin])).toEqual([['ONE-MERCHANT','X','import']]);
    expect(s.transactions.map(t=>[t.entry_reference,names.get(t.category_id),t.category_source])).toEqual([
      ['known','X','import'],['unknown-a','X','import'],['unknown-b','X','import'],
    ]);
    expect(output.stdout).toContain("Joined rows labelled 'Bez kategorii' (left uncategorised by their own row): 2");
    expect(output.stdout).toContain('Transactions categorised from their own row: 1');
    expect(output.stdout).toContain('Transactions categorised from a merchant pair: 2');
    const wb=XLSX.read(readFileSync(review),{type:'buffer'});
    const rows=XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[wb.SheetNames[0]!]!,{header:1,defval:null});
    const joinedUnknown=rows.find(r=>r[6]===unknownId);
    expect(joinedUnknown?.[0]).toBe('dopasowany');
    expect(joinedUnknown?.slice(11,13)).toEqual(['X','reguła sprzedawcy']);
  });
  it('dry run writes nothing; apply writes the pair, each joined row category, and unjoined merchant siblings; rerun is stable', async () => {
    await transaction('own-row','2026-05-01',5000,'DBIT','SHOP','2026-05-02');
    await transaction('sibling','2026-06-01',7000,'DBIT','SHOP');
    await transaction('booking-only','2026-05-02',5000,'DBIT','OTHER','2026-05-01');
    const path=file([...oldOwnRows(),row(serial('2026-05-01'),-50,'Fuel'),row(serial('2026-05-01'),-51,'Booking trap')]);
    const before=await snapshot();
    const dry=run(path);expect(dry.status,dry.stderr).toBe(0);
    expect(await snapshot()).toEqual(before);
    expect(dry.stdout).toContain('Mode: dry run');
    const applied=run(path,true);expect(applied.status,applied.stderr).toBe(0);
    const s=await snapshot();const names=new Map(s.categories.map(c=>[c.id,c.name]));
    expect(s.transactions.map(t=>[t.entry_reference,names.get(t.category_id),t.category_source])).toEqual([
      ['booking-only',undefined,null],['own-row','Fuel','import'],['sibling','Fuel','import'],
    ]);
    expect(s.pairs.map(p=>[p.merchant_key,names.get(p.category_id),p.origin])).toEqual([['SHOP','Fuel','import']]);
    expect(applied.stdout).toContain('Rows read: 6');
    expect(applied.stdout).toContain('Rows kept (dated 2026-01-01 or later): 2');
    expect(applied.stdout).toContain('Joined to a stored transaction: 1');
    expect(applied.stdout).toContain('Did not match any stored transaction: 1');
    expect(applied.stdout).toContain('Ambiguous rows, left unjoined: 0');
    expect(applied.stdout).toContain('Merchant-category pairs inserted: 1');
    expect(applied.stdout).toContain('Transactions categorised from their own row: 1');
    expect(applied.stdout).toContain('Transactions categorised from a merchant pair: 1');
    const second=run(path,true);expect(second.status,second.stderr).toBe(0);
    expect(await snapshot()).toEqual(s);
    expect(second.stdout).toContain('Transactions categorised from their own row: 0');
    expect(second.stdout).toContain('Transactions categorised from a merchant pair: 0');
  });

  it('uses each joined row category even when pair majority differs; preserves existing categories and user pair', async () => {
    const locked=await category('Manual choice');
    await pair('HUMAN',locked,'user');
    await transaction('minority','2026-07-01',100,'DBIT','SHOP');
    await transaction('majority-1','2026-07-02',200,'DBIT','SHOP');
    await transaction('majority-2','2026-07-03',300,'DBIT','SHOP');
    await transaction('unjoined','2026-07-04',400,'DBIT','SHOP');
    await transaction('protected','2026-07-05',500,'DBIT','SHOP','2026-07-05',locked,'manual');
    await transaction('human-joined','2026-07-06',600,'DBIT','HUMAN');
    await transaction('human-unjoined','2026-07-07',700,'DBIT','HUMAN');
    const path=file([...oldOwnRows(),row(serial('2026-07-01'),-1,'Minority'),row(serial('2026-07-02'),-2,'Majority'),row(serial('2026-07-03'),-3,'Majority'),row(serial('2026-07-06'),-6,'Own human')]);
    const result=run(path,true);expect(result.status,result.stderr).toBe(0);
    const s=await snapshot();const names=new Map(s.categories.map(c=>[c.id,c.name]));
    expect(s.transactions.map(t=>[t.entry_reference,names.get(t.category_id),t.category_source])).toEqual([
      ['human-joined','Own human','import'],['human-unjoined',undefined,null],['majority-1','Majority','import'],['majority-2','Majority','import'],['minority','Minority','import'],['protected','Manual choice','manual'],['unjoined','Majority','import'],
    ]);
    expect(s.pairs.map(p=>[p.merchant_key,names.get(p.category_id),p.origin])).toEqual([['HUMAN','Manual choice','user'],['SHOP','Majority','import']]);
    expect(result.stdout).toContain('Merchant-category pairs left unchanged (user-owned): 1');
  });
  it('AC38 gives a joined transaction its own row category before applying the merchant pair to an unjoined sibling', async () => {
    await transaction('minority','2026-07-11',100,'DBIT','SAME-MERCHANT');
    await transaction('majority-a','2026-07-12',200,'DBIT','SAME-MERCHANT');
    await transaction('majority-b','2026-07-13',300,'DBIT','SAME-MERCHANT');
    await transaction('unjoined','2026-07-14',400,'DBIT','SAME-MERCHANT');
    const preexisting=await category('Preexisting');
    await transaction('already-categorised','2026-07-15',500,'DBIT','SAME-MERCHANT','2026-07-15',preexisting,'manual');
    const path=file([...oldOwnRows(),row(serial('2026-07-11'),-1,'Minority'),row(serial('2026-07-12'),-2,'Majority'),row(serial('2026-07-13'),-3,'Majority')]);
    const output=run(path,true);expect(output.status,output.stderr).toBe(0);
    const s=await snapshot();const names=new Map(s.categories.map(c=>[c.id,c.name]));
    expect(s.pairs.map(p=>[p.merchant_key,names.get(p.category_id)])).toEqual([['SAME-MERCHANT','Majority']]);
    expect(s.transactions.map(t=>[t.entry_reference,names.get(t.category_id),t.category_source])).toEqual([
      ['already-categorised','Preexisting','manual'],['majority-a','Majority','import'],['majority-b','Majority','import'],['minority','Minority','import'],['unjoined','Majority','import'],
    ]);
  });

  it('counts a text date, cash, empty category and unreadable amount independently; prints no row data', async () => {
    await transaction('matching-cash','2026-08-01',2999,'DBIT','SENTINEL_MERCHANT');
    const path=file([...oldOwnRows(),
      row('2026-08-01',-29.99,'Text date','ACCOUNT_SENTINEL','DESCRIPTION_SENTINEL'),
      row(serial('2026-08-01'),-29.99,'CATEGORY_SENTINEL',null),
      row(serial('2026-08-02'),-10,null),
      row(serial('2026-08-03'),'AMOUNT_SENTINEL','Bad amount'),
      row(serial('2025-12-31'),-10,'Old'),
    ]);
    const output=run(path);expect(output.status,output.stderr).toBe(0);
    expect(output.stdout).toContain('Rows read: 9');
    expect(output.stdout).toContain('Rows with an unreadable date (not kept, not joined): 1');
    expect(output.stdout).toContain('Rows kept (dated 2026-01-01 or later): 3');
    expect(output.stdout).toContain('Of kept, manual entries with no linked account: 1');
    expect(output.stdout).toContain('Of kept, empty category: 1');
    expect(output.stdout).toContain('Of kept, unreadable amount: 1');
    expect(output.stdout).toContain('Joined to a stored transaction: 0');
    expect(output.stdout).toContain('Did not match any stored transaction: 0');
    expect(output.stdout).toContain('Ambiguous rows, left unjoined: 0');
    expect(output.stdout).toContain('Merchant-category pairs that would be inserted: 0');
    expect(output.stdout).toContain('Transactions that would be categorised from their own row: 0');
    expect(output.stdout).toContain('Transactions that would be categorised from a merchant pair: 0');
    for(const secret of ['29.99','2026-08-01','DESCRIPTION_SENTINEL','ACCOUNT_SENTINEL','SENTINEL_MERCHANT','AMOUNT_SENTINEL']) expect(output.stdout+output.stderr).not.toContain(secret);
    expect(output.stdout).toContain('CATEGORY_SENTINEL');
    expect((await snapshot()).transactions[0]?.category_id).toBeNull();
  });
  it('ambiguous joins learn no pairs and do not assign a row category', async () => {
    await transaction('one','2026-09-01',100,'DBIT','DUPLICATE');
    await transaction('two','2026-09-01',100,'DBIT','DUPLICATE');
    await transaction('three','2026-09-02',200,'DBIT','SINGLE');
    const path=file([...oldOwnRows(),row(serial('2026-09-01'),-1,'Alpha'),row(serial('2026-09-02'),-2,'Beta'),row(serial('2026-09-02'),-2,'Gamma')]);
    const output=run(path,true);expect(output.status,output.stderr).toBe(0);
    const s=await snapshot();expect(s.pairs).toHaveLength(0);
    expect(s.transactions.every(t=>t.category_id===null)).toBe(true);
    expect(output.stdout).toContain('Ambiguous rows, left unjoined: 3');
  });
  it('a later-date tie beats spreadsheet row order and updates an import-owned pair', async () => {
    const prior=await category('Prior');
    await pair('TIE',prior,'import');
    await transaction('later','2026-10-10',100,'DBIT','TIE');
    await transaction('earlier','2026-10-01',200,'DBIT','TIE');
    const path=file([...oldOwnRows(),row(serial('2026-10-10'),-1,'Later'),row(serial('2026-10-01'),-2,'Earlier')]);
    const output=run(path,true);expect(output.status,output.stderr).toBe(0);
    const s=await snapshot();const names=new Map(s.categories.map(c=>[c.id,c.name]));
    expect(s.pairs.map(p=>[p.merchant_key,names.get(p.category_id),p.origin])).toEqual([['TIE','Later','import']]);
    expect(output.stdout).toContain('Merchant-category pairs updated: 1');
  });
  it('resolves a spreadsheet category against an existing category despite case and surrounding whitespace', async () => {
    const existing=await category('Groceries');
    await transaction('case-folded','2026-10-20',101,'DBIT','CASE-FOLD');
    const path=file([...oldOwnRows(),row(serial('2026-10-20'),-1.01,'  groceries  ')]);
    const output=run(path,true);expect(output.status,output.stderr).toBe(0);
    const s=await snapshot();
    expect(s.categories.filter(c=>c.name.toLowerCase()==='groceries')).toHaveLength(1);
    expect(s.transactions.map(t=>[t.entry_reference,t.category_id,t.category_source])).toEqual([['case-folded',existing,'import']]);
    expect(s.pairs.map(p=>[p.merchant_key,p.category_id,p.origin])).toEqual([['CASE-FOLD',existing,'import']]);
  });
  it('rolls back categories and pairs if a transaction update fails mid-apply', async () => {
    await transaction('joined','2026-11-01',100,'DBIT','ROLLBACK');
    const path=file([...oldOwnRows(),row(serial('2026-11-01'),-1,'New category')]);
    const before=await snapshot();
    await sql.unsafe("create function public.verifier_reject_import() returns trigger language plpgsql as $$ begin raise exception 'invented failure'; end $$");
    await sql.unsafe('create trigger verifier_reject_import before update on public.transactions for each row execute function public.verifier_reject_import()');
    try {
      const output=run(path,true);expect(output.status).not.toBe(0);
      expect(await snapshot()).toEqual(before);
    } finally {
      await sql.unsafe('drop trigger verifier_reject_import on public.transactions');
      await sql.unsafe('drop function public.verifier_reject_import()');
    }
  });
});

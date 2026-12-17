import { describe, expect, it } from 'vitest';
const { classifyImportRows, joinRowsToTransactions } = await import(process.env.FINHUB_JOIN_MODULE ?? '../../scripts/import-history/join.ts');
import { readSheetCategoryRows } from '../../scripts/import-history/workbook.ts';
import * as XLSX from 'xlsx';

const headers = ['#Data operacji','#Opis operacji','#Rachunek','#Kategoria','#Kwota','Miesiąc'];
const serial = (date: string, fraction = 0) => (Date.parse(date + 'T00:00:00Z') - Date.UTC(1899,11,30)) / 86400000 + fraction;
function rows(data: unknown[][]) {
  return readSheetCategoryRows(XLSX.utils.aoa_to_sheet([headers,...data]), 'Lista transakcji 2026').importRows;
}
function bank(id: string, date: string, amount: number, direction: 'DBIT'|'CRDT', merchant = id) {
  return {id, transactionDateResolved:date, amountMinor:amount, direction, merchantKey:merchant, categoryId:null};
}

describe('import-join: AC22, AC37 and D2-D4', () => {
  it('uses resolved date and signed amount, never booking date; fractional serial is floored', () => {
    const input = classifyImportRows(rows([
      [serial('2026-01-01',0.75),'invented','account','Fuel',-50,null],
      [serial('2026-01-02'),'invented','account','Credit trap',-50,null],
      [serial('2026-02-01'),'invented','account','Small',-0.29,null],
      [serial('2026-02-02'),'invented','account','Floating boundary',0.1+0.2,null],
      [serial('2025-12-31'),'invented','account','Old',-1,null],
    ]));
    expect(input.keptCount).toBe(4);
    expect(input.candidates.map((r: {transactionDateResolved:string;signedAmountMinor:number}) => [r.transactionDateResolved,r.signedAmountMinor])).toEqual([
      ['2026-01-01',-5000],['2026-01-02',-5000],['2026-02-01',-29],['2026-02-02',30],
    ]);
    // First transaction's booking date would be Jan 1, resolved date Jan 3;
    // second would book Jan 3, resolve Jan 1. Only the latter can join.
    const result = joinRowsToTransactions(input.candidates,[
      bank('booking-only','2026-01-03',5000,'DBIT'),
      bank('resolved','2026-01-01',5000,'DBIT'),
      bank('wrong-sign','2026-01-02',5000,'CRDT'),
      bank('decimal','2026-02-01',29,'DBIT'),
      bank('floating','2026-02-02',30,'CRDT'),
    ]);
    expect(result.joined.map((j: {transaction:{id:string}})=>j.transaction.id)).toEqual(['resolved','decimal','floating']);
    expect(result.unmatchedRowCount).toBe(1);
  });
  it('rejects one row to two transactions and two rows to one transaction', () => {
    const candidates = classifyImportRows(rows([
      [serial('2026-03-01'),'invented','account','Alpha',-19.99,null],
      [serial('2026-03-02'),'invented','account','Beta',-1234.57,null],
      [serial('2026-03-02'),'invented','account','Gamma',-1234.57,null],
    ])).candidates;
    const result = joinRowsToTransactions(candidates,[
      bank('a','2026-03-01',1999,'DBIT','SAME'),
      bank('b','2026-03-01',1999,'DBIT','SAME'),
      bank('c','2026-03-02',123457,'DBIT','OTHER'),
    ]);
    expect(result.joined).toEqual([]);
    expect(result.ambiguousRowCount).toBe(3);
    expect(result.ambiguousKeysSharingOneMerchantCount).toBe(2);
  });
  it('sets aside cash, empty category, unreadable amount and text date without losing counts', () => {
    const input = classifyImportRows(rows([
      [serial('2026-04-01'),'invented',null,'Cash',-10,null],
      [serial('2026-04-01'),'invented','account',null,-10,null],
      [serial('2026-04-01'),'invented','account','Unreadable','not a number',null],
      ['2026-04-01','invented','account','Text date',-10,null],
      [serial('2025-12-31'),'invented','account','Old',-10,null],
      [serial('2026-01-01'),'invented','account','Boundary',-10,null],
    ]));
    expect(input).toMatchObject({undatedCount:1,keptCount:4,manualCount:1,emptyCategoryCount:1,unreadableCount:1});
    expect(input.candidates).toHaveLength(1);
    expect(input.candidates[0]?.transactionDateResolved).toBe('2026-01-01');
  });
});

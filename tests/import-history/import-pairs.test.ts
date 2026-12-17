import { describe, expect, it } from 'vitest';
const { computeMerchantCategoryPairs, planMerchantCategoryUpserts } = await import(process.env.FINHUB_PAIRS_MODULE ?? '../../scripts/import-history/pairs.ts');

describe('import-pairs: AC23, AC24 and D5', () => {
  it('uses frequency before recency, and recency before row order', () => {
    const result = computeMerchantCategoryPairs([
      {merchantKey:'FREQUENT',categoryFoldKey:'majority',transactionDateResolved:'2026-01-01'},
      {merchantKey:'FREQUENT',categoryFoldKey:'majority',transactionDateResolved:'2026-01-02'},
      {merchantKey:'FREQUENT',categoryFoldKey:'minority',transactionDateResolved:'2026-12-31'},
      {merchantKey:'TIE',categoryFoldKey:'recent',transactionDateResolved:'2026-11-01'},
      {merchantKey:'TIE',categoryFoldKey:'old',transactionDateResolved:'2026-02-01'},
      {merchantKey:'NO_KEY',categoryFoldKey:'different',transactionDateResolved:'2026-04-01'},
      {merchantKey:null,categoryFoldKey:'ignored',transactionDateResolved:'2026-04-01'},
    ]);
    expect(result.pairs).toEqual([
      {merchantKey:'FREQUENT',categoryFoldKey:'majority'},
      {merchantKey:'NO_KEY',categoryFoldKey:'different'},
      {merchantKey:'TIE',categoryFoldKey:'recent'},
    ]);
    expect(result.joinedWithoutMerchantCount).toBe(1);
  });
  it('uses smallest category fold key on equal frequency and date', () => {
    const result=computeMerchantCategoryPairs([
      {merchantKey:'TIE',categoryFoldKey:'zeta',transactionDateResolved:'2026-06-01'},
      {merchantKey:'TIE',categoryFoldKey:'alpha',transactionDateResolved:'2026-06-01'},
    ]);
    expect(result.pairs).toEqual([{merchantKey:'TIE',categoryFoldKey:'alpha'}]);
  });
  it('never touches a user-owned pair; updates import-owned and inserts missing', () => {
    const plan=planMerchantCategoryUpserts([
      {merchantKey:'HUMAN',categoryFoldKey:'new'},
      {merchantKey:'IMPORTED',categoryFoldKey:'new'},
      {merchantKey:'FRESH',categoryFoldKey:'new'},
    ],[
      {merchantKey:'HUMAN',origin:'user'},
      {merchantKey:'IMPORTED',origin:'import'},
    ]);
    expect(plan.items).toEqual([
      {merchantKey:'IMPORTED',categoryFoldKey:'new',action:'update'},
      {merchantKey:'FRESH',categoryFoldKey:'new',action:'insert'},
    ]);
    expect(plan).toMatchObject({insertedCount:1,updatedCount:1,leftUserOwnedCount:1});
  });
});

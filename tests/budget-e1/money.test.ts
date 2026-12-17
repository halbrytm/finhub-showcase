import { expect,it } from 'vitest';
const {formatNet,formatMagnitude,formatTransactionAmount}:typeof import('../../supabase/functions/_shared/money.ts')=await import(process.env.FINHUB_E1_MONEY_COPY??'../../supabase/functions/_shared/money.ts');
it.each([[0,'0'],[49,'0'],[50,'+1'],[149,'+1'],[150,'+2'],[-49,'0'],[-50,'−1'],[-149,'−1'],[-150,'−2'],[123449,'+1\u00a0234'],[123450,'+1\u00a0235'],[-123450,'−1\u00a0235']])('budget-e1 R2 whole złoty half up %i => %s',(value,expected)=>{
 expect(formatNet(value as number,'PLN',{wholeUnits:true})).toBe(`${expected} zł`);
 expect(formatMagnitude(value as number,{wholeUnits:true})).toBe((expected as string).replace(/^[+−]/,''));
});
it('budget-e1 R2 existing callers retain grosze and transaction direction, even below 50 grosze',()=>{
 expect(formatNet(123449,'PLN')).toBe('+1\u00a0234,49 zł');expect(formatNet(-50,'PLN')).toBe('−0,50 zł');expect(formatNet(-49,'PLN')).toBe('−0,49 zł');expect(formatTransactionAmount('DBIT',49,'PLN')).toBe('−0,49 zł');expect(formatTransactionAmount('CRDT',50,'EUR')).toBe('+0,50 EUR');
});

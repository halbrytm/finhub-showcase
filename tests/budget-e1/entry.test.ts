import {afterEach,expect,it,vi} from 'vitest';
const {rememberView,isBudgetView}:typeof import('../../src/lib/budget/entry.ts')=await import(process.env.FINHUB_E1_ENTRY_COPY??'../../src/lib/budget/entry.ts');
afterEach(()=>vi.unstubAllGlobals());
it('budget-e1 R1 per-device preference cookie, both choices, only budget recognized',()=>{
 const doc={cookie:''};vi.stubGlobal('document',doc);rememberView('budzet');expect(doc.cookie).toBe('finhub-miesiac-widok=budzet; Path=/; Max-Age=31536000; SameSite=Lax');expect(isBudgetView('budzet')).toBe(true);
 rememberView('przeplyw');expect(doc.cookie).toContain('=przeplyw;');for(const v of [undefined,'przeplyw','BUDZET','true',''])expect(isBudgetView(v)).toBe(false);
});

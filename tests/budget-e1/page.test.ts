import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {createElement} from 'react';import {renderToStaticMarkup} from 'react-dom/server';
import {data,input,row} from './fixtures.ts';
const h=vi.hoisted(()=>({load:vi.fn()}));
vi.mock('@/lib/auth/session',()=>({requireMember:vi.fn()}));
vi.mock('@/lib/supabase/server',()=>({createClient:vi.fn()}));
vi.mock('@/lib/budget/month',()=>({loadBudgetMonth:h.load}));
vi.mock('@/lib/budget/plans',()=>({readPlanSummaries:async()=>[{year:2027,status:'approved'}]}));
vi.mock('@/lib/budget/year-totals',()=>({readLineYearTotals:async()=>new Map()}));
// #186 (audit F4): the page reads closed_months for the padlock and banner; no month closed here (tests/audit-f4-f5).
vi.mock('@/lib/month-lock/closed',()=>({readClosures:async()=>[]}));
// …and wraps itself in the category drawer provider (for the banner's „Odblokuj”), which asks for the app router.
vi.mock('@/components/navigation-provider',()=>({useNavigate:()=>({push:vi.fn(),replace:vi.fn()})}));
vi.mock('next/navigation',()=>({useRouter:()=>({refresh:vi.fn(),push:vi.fn()}),usePathname:()=>'/miesiac/budzet',useSearchParams:()=>new URLSearchParams()}));
vi.mock('@/components/nav-link',()=>({default:'a'}));
vi.mock('@/app/(app)/miesiac/budzet/header',()=>({BudgetHeader:()=>null,BudgetMonthViewed:()=>null}));
vi.mock('@/app/(app)/miesiac/budzet/create-plan',()=>({CreatePlanButton:()=>null,NextYearCard:()=>null}));
beforeEach(()=>vi.stubGlobal('React',{createElement}));afterEach(()=>vi.unstubAllGlobals());
it('budget-e1 AC40/49/51/52/54 render the values and links, not just the view model',async()=>{
 const i=input();i.plan!.status='approved';i.baseline=[{source:'line',side:'wydatki',amount_minor:500050}];i.monthData.rows=[row('flag',120050,'DBIT',{categoryId:'c0',merchantDisplay:'Invented Media Expert'}),row('u',10,'DBIT',{categoryId:null})];i.flags=[{transaction_id:'flag',part:null}];h.load.mockResolvedValue(data(i));
 const Page=(await import('../../src/app/(app)/miesiac/budzet/page.tsx')).default;const html=renderToStaticMarkup(await Page({searchParams:Promise.resolve({miesiac:'2027-06'})}));
 for(const text of ['jednorazowe','Invented Media Expert','Razem nieplanowane'/* #216: renamed */,'1 transakcja','bazowy −5\u00a0001 zł','aria-label="Podsumowanie"'])expect(html).toContain(text);
 expect(html.match(/−1\u00a0201 zł/g)!.length).toBeGreaterThanOrEqual(2);expect(html).toContain('/transakcje/flag?');expect(html).toContain('bez=1');
});

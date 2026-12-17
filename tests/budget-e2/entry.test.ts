import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {createElement} from 'react';import {renderToStaticMarkup} from 'react-dom/server';
import {data,input} from '../budget-e1/fixtures.ts';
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
const Page=(await import(process.env.FINHUB_E2_ENTRY_COPY??'../../src/app/(app)/miesiac/budzet/page.tsx')).default;
beforeEach(()=>vi.stubGlobal('React',{createElement}));afterEach(()=>vi.unstubAllGlobals());
it('E2-a every current and overdue row is a B3 link carrying month and a chevron',async()=>{
 const i=input();i.items=[{id:'current-item',plan_id:'p',name:'Invented current',kind:'wydatek',category_id:'c0',suggestion:false,budget_plans:{year:2027}},{id:'late-item',plan_id:'p',name:'Invented late',kind:'wydatek',category_id:'c0',suggestion:false,budget_plans:{year:2027}}];i.payments=[{item_id:'current-item',month:6,amount_minor:100},{item_id:'late-item',month:5,amount_minor:100}];h.load.mockResolvedValue(data(i));
 const html=renderToStaticMarkup(await Page({searchParams:Promise.resolve({miesiac:'2027-06'})}));
 for(const id of ['current-item','late-item'])expect(html).toMatch(new RegExp(`href="/miesiac/budzet/pozycja/${id}\\?miesiac=2027-06"[^>]*>[\\s\\S]*?<path d="m9 18 6-6-6-6"`));
});
it('E2-b add exists with a plan and zero items, absent in B2 and mixed-currency B1c',async()=>{
 for(const mode of ['empty','no-plan','mixed']){const i=input();i.items=[];i.payments=[];if(mode==='no-plan')i.plan=null;if(mode==='mixed')i.monthData.rows=[{id:'invented-usd',amountMinor:100,currency:'USD',direction:'DBIT',resolvedDate:'2027-06-15',categoryId:'c0',categoryIsOwnTransfer:false,excludedFromTotals:false,accountId:'invented',merchantDisplay:null,descriptionRaw:null}];h.load.mockResolvedValue(data(i));const html=renderToStaticMarkup(await Page({searchParams:Promise.resolve({miesiac:'2027-06'})}));expect(html.includes('href="/miesiac/budzet/pozycja/nowa?miesiac=2027-06"')).toBe(mode==='empty');}
});

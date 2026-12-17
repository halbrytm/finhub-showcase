import { beforeEach,afterEach,expect,it,vi } from 'vitest';
import { createElement, type ReactElement, type ReactNode } from 'react';
import { input,data,plans,row } from './fixtures.ts';
import {buildBudgetScreen} from '../../src/lib/budget/screen.ts';
const h=vi.hoisted(()=>({slots:[] as unknown[],cursor:0,refresh:vi.fn(),create:vi.fn(),track:vi.fn(),guard:vi.fn(),load:vi.fn(),read:vi.fn()}));
vi.mock('react',async original=>({...await original<typeof import('react')>(),startTransition:(f:()=>void)=>f(),useEffect:(f:()=>void)=>f(),useSyncExternalStore:(_s:unknown,get:()=>unknown)=>get(),useRef:(value:unknown)=>{const n=h.cursor++;return h.slots[n]??=( {current:value} );},useState:(v:unknown)=>{const n=h.cursor++;if(!(n in h.slots))h.slots[n]=v;return [h.slots[n],(v:unknown)=>{h.slots[n]=typeof v==='function'?v(h.slots[n]):v;}];}}));
vi.mock('next/navigation',()=>({useRouter:()=>({refresh:h.refresh})}));
vi.mock('@/app/(app)/budzet/actions',()=>({createPlan:h.create}));
vi.mock('@/lib/usage/client',()=>({track:h.track}));
vi.mock('@/lib/usage/actions',()=>({actionContext:()=>({}),trackAction:h.track,useUsageError:()=>{}}));
vi.mock('@/components/navigation-provider',()=>({useNavigate:()=>({push:vi.fn()})}));
vi.mock('@/components/nav-link',()=>({default:'a'}));
vi.mock('@/lib/auth/session',()=>({requireMember:h.guard}));
vi.mock('@/lib/budget/month',()=>({loadBudgetMonth:h.load}));
vi.mock('@/lib/budget/plans',()=>({readPlanSummaries:h.read}));
vi.mock('@/lib/supabase/server',()=>({createClient:vi.fn()}));
vi.mock('@/lib/budget/year-totals',()=>({readLineYearTotals:vi.fn(async()=>new Map())}));
// #186 (audit F4): the page reads closed_months; the gate test below also holds it to „before any read”.
const closures=vi.hoisted(()=>vi.fn(async()=>[]));
vi.mock('@/lib/month-lock/closed',()=>({readClosures:closures}));
const {CreatePlanButton}=await import(process.env.FINHUB_E1_CREATE_COPY??'../../src/app/(app)/miesiac/budzet/create-plan.tsx');
const {LinesCard}=await import(process.env.FINHUB_E1_LINES_COPY??'../../src/app/(app)/miesiac/budzet/lines-card.tsx');
type N=ReactElement<Record<string,unknown>>;
function nodes(t:ReactNode):N[]{if(Array.isArray(t))return t.flatMap(nodes);if(!t||typeof t!=='object'||!('props'in t))return [];const n=t as N;return[n,...nodes(n.props.children as ReactNode)];}
function render<T>(f:()=>T){h.cursor=0;return f();}
// Standard wave B (AC50, B3): „Utwórz plan” is the Button primitive, so the tree walk sees a `Button` element, not a
// native `button`; it is found by its usage name, and its `onClick` is the same handler the primitive puts on its button.
const createButton=(t:ReactNode)=>{const b=nodes(t).find(n=>n.type==='button'||n.props['data-track']==='budget-create-plan');expect(b,'„Utwórz plan” button').toBeDefined();return b!;};
// addEventListener: since #186 the page imports the category drawer provider, whose place memory listens for popstate at import.
beforeEach(()=>{vi.clearAllMocks();h.slots=[];h.cursor=0;vi.stubGlobal('React',{createElement});vi.stubGlobal('window',{matchMedia:()=>({matches:false}),addEventListener:()=>{}});});
afterEach(()=>vi.unstubAllGlobals());
it.each(['plan-exists','no-complete-months','mixed-currencies','retry'] as const)('budget-e1 R5/R9 create refusal %s retains copy and plan-exists refreshes',async reason=>{
 h.create.mockResolvedValue({ok:false,reason});const f=()=>CreatePlanButton({year:2028,prefill:'from_plan'});const t=render(f);(createButton(t).props.onClick as ()=>void)();await vi.waitFor(()=>expect(h.create).toHaveBeenCalled());await Promise.resolve();
 const alert=nodes(render(f)).find(n=>n.props.role==='alert');
 const expected={'plan-exists':'Plan na 2028 już istnieje.','no-complete-months':'Plan wypełnia się z pełnych miesięcy 2027, a żaden się jeszcze nie skończył.','mixed-currencies':'Nie da się wypełnić planu: w 2027 są transakcje w różnych walutach.','retry':'Nie udało się — spróbuj jeszcze raz.'}[reason];
 expect(alert!.props.children).toBe(expected);expect(h.refresh).toHaveBeenCalledTimes(reason==='plan-exists'?1:0);expect(h.track).not.toHaveBeenCalledWith('budget_plan_created',expect.anything(),expect.anything());
});
it.each([false,true])('budget-e1 §4.10 create success requests same year and reports from empty_month; wide=%s',async wide=>{
 vi.stubGlobal('window',{matchMedia:()=>({matches:wide})});
 h.create.mockResolvedValue({ok:true});const t=render(()=>CreatePlanButton({year:2028,prefill:'from_plan'}));(createButton(t).props.onClick as ()=>void)();await vi.waitFor(()=>expect(h.track).toHaveBeenCalledWith('budget_plan_created',{prefill:'from_plan',device:wide?'wide':'phone',from:'empty_month'},{}));expect(h.create).toHaveBeenCalledWith({year:2028});
});
// Package 6 AC3 replaced the year order on the phone (the month's actual, then the month's plan, then the name) and
// AC4 removed `remainingLabel` („Bilans” on both cards). Rewritten by the package-6 verifier: a revealed still line still
// takes its own place in the section's order, not a place after the shown ones (verifier R3, round 3).
it('budget-e1 R3→package-6 AC3 expanded hidden lines occupy their slots in the month order, not appended after the shown ones',()=>{
 const i=input();
 // c6 „Bez planu” (plan 0, no movement) is the hidden line; a refund on Żywność puts that line's actual below 0, so
 // in the month order the still line (actual 0) sits between Drobne (spent) and Żywność (net refund).
 i.monthData.rows=[row('d',5000,'DBIT',{categoryId:'c2'}),row('r',7000,'CRDT',{categoryId:'c0'})];
 const section=buildBudgetScreen(data(i),plans).expenseLines!;
 expect(section.hidden.map(l=>l.name)).toEqual(['Bez planu']);
 // click the actual reveal control, then rerun the component with its updated state
 const f=()=>LinesCard({title:'WYDATKI · LINIE',section,month:'2027-06'});const t=render(f);(nodes(t).find(n=>n.props['data-track']==='budget-hidden-lines')!.props.onClick as ()=>void)();
 const lines=nodes(render(f)).filter(n=>n.props.line).map(n=>(n.props.line as {name:string}).name);
 expect(lines).toEqual(['Drobne wydatki','Bez planu','Żywność i chemia']);
});
it.each(['aal1','non-member'])('budget-e1 route refuses %s before any budget read',async kind=>{
 h.guard.mockRejectedValue(new Error(`refused ${kind}`));const Page=(await import('../../src/app/(app)/miesiac/budzet/page.tsx')).default;
 await expect(Page({searchParams:Promise.resolve({})})).rejects.toThrow(`refused ${kind}`);expect(h.load).not.toHaveBeenCalled();expect(h.read).not.toHaveBeenCalled();expect(closures).not.toHaveBeenCalled();
});

it('budget-e1 usage month event fires once per displayed month and consumes segment/arrows/link, no date content',async()=>{
 const {BudgetMonthViewed}=await import('../../src/app/(app)/miesiac/budzet/header.tsx');const {noteBudgetVia,takeBudgetVia}=await import('../../src/lib/budget/entry.ts');takeBudgetVia();
 noteBudgetVia('segment');render(()=>BudgetMonthViewed({month:'2027-06',relative:'current',planState:'draft'}));render(()=>BudgetMonthViewed({month:'2027-06',relative:'current',planState:'draft'}));
 noteBudgetVia('arrows');render(()=>BudgetMonthViewed({month:'2027-07',relative:'future',planState:'none'}));render(()=>BudgetMonthViewed({month:'2027-05',relative:'past',planState:'approved'}));
 expect(h.track.mock.calls).toEqual([['budget_month_viewed',{plan_state:'draft',month:'current',via:'segment'}],['budget_month_viewed',{plan_state:'none',month:'future',via:'arrows'}],['budget_month_viewed',{plan_state:'approved',month:'past',via:'link'}]]);
});

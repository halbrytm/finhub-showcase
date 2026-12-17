import {beforeEach,expect,it,vi} from 'vitest';
import {createElement,type ReactElement,type ReactNode} from 'react';
const h=vi.hoisted(()=>({slots:[] as unknown[],i:0,create:vi.fn(),push:vi.fn(),refresh:vi.fn()}));
vi.mock('react',async original=>({...await original<typeof import('react')>(),startTransition:(f:()=>void)=>f(),useTransition:()=>[false,(f:()=>void)=>f()],useState:(initial:unknown)=>{const n=h.i++;if(!(n in h.slots))h.slots[n]=initial;return[h.slots[n],(v:unknown)=>h.slots[n]=typeof v==='function'?v(h.slots[n]):v];}}));
vi.mock('next/navigation',()=>({useRouter:()=>({refresh:h.refresh})}));
vi.mock('@/app/(app)/budzet/actions',()=>({createPlan:h.create}));
vi.mock('@/components/nav-link',()=>({default:'a'}));
vi.mock('@/lib/budget/entry-via',()=>({noteBudgetVia:()=>{},takeBudgetVia:()=>{}}));
vi.mock('@/components/navigation-provider',()=>({useNavigate:()=>({push:h.push})}));
vi.mock('@/lib/usage/actions',()=>({useUsageError:()=>{},actionContext:()=>({}),trackAction:()=>{}}));
vi.mock('@/components/month-lock/confirm-sheet',()=>({ConfirmSheet:(p:Record<string,unknown>)=>createElement('button',{'data-confirm':true,onClick:p.onConfirm},'Utwórz')}));
const {NextYearCard,MoreCreatePlanRow}=await import(process.env.FINHUB_E4_ENTRY??'../../src/app/(app)/miesiac/budzet/create-plan.tsx');
type N=ReactElement<Record<string,unknown>>;
function nodes(t:ReactNode):N[]{if(Array.isArray(t))return t.flatMap(nodes);if(!t||typeof t!=='object'||!('props'in t))return[];const n=t as N;if(typeof n.type==='function')return nodes((n.type as (p:Record<string,unknown>)=>ReactNode)(n.props));return[n,...nodes(n.props.children as ReactNode)];}
beforeEach(()=>{h.slots=[];h.i=0;vi.clearAllMocks();vi.stubGlobal('React',{createElement});vi.stubGlobal('window',{matchMedia:()=>({matches:true})});h.create.mockResolvedValue({ok:true});});
it.each(['more','november_card'] as const)('E4-b %s asks once, creates correct year then opens grid',async source=>{
 const year=new Date().getFullYear()+1;
 const render=()=>{h.i=0;return nodes(source==='more'?MoreCreatePlanRow({year,prefill:'from_plan',className:'',children:'Invented'}):NextYearCard({year,prefill:'from_plan'}));};
 let t=render();expect(h.create).not.toHaveBeenCalled();(t.find(n=>n.type==='button')!.props.onClick as ()=>void)();t=render();expect(h.create).not.toHaveBeenCalled();(t.find(n=>n.props['data-confirm'])!.props.onClick as ()=>void)();await vi.waitFor(()=>expect(h.push).toHaveBeenCalledExactlyOnceWith(`/plan/${year}`));expect(h.create).toHaveBeenCalledExactlyOnceWith({year});
});

it('E4-a B1/B2 draft and approved headers draw Plan roku beside chip for the selected year',async()=>{const {BudgetHeader}=await import('../../src/app/(app)/miesiac/budzet/header');for(const tone of ['draft','approved'] as const){h.i=0;h.slots=[];const tree=BudgetHeader({month:'2027-08',title:'Sierpień',chip:{text:'Invented',tone},previous:null,next:null,sheet:[]});const link=nodes(tree).find(n=>n.props['data-track']==='budget-plan-year')!;expect(link.props.href).toBe('/plan/2027');expect(link.props.children).toBe('Plan roku ›');}});

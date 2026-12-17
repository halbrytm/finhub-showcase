/** Frame note eSQOl explicitly says negative net is ink; older brief reading is not the criterion. */
import {expect,it,vi} from 'vitest';
import {createElement,type ReactElement,type ReactNode} from 'react';
import {data} from './fixtures';
vi.mock('react',async original=>({...await original<typeof import('react')>(),useState:(v:unknown)=>[typeof v==='function'?v():v,()=>{}],useRef:(v:unknown)=>({current:v}),useMemo:(f:()=>unknown)=>f(),useCallback:(f:unknown)=>f,useEffect:()=>{},useSyncExternalStore:()=>false}));
vi.mock('@/components/navigation-provider',()=>({useNavigate:()=>({push:()=>{}})}));
vi.mock('@/components/nav-link',()=>({default:'a'}));
vi.mock('@/app/(app)/oszczednosci/motion',()=>({useReorderSlide:()=>{}}));
vi.mock('@/lib/usage/actions',()=>({useUsageError:()=>{},trackAction:()=>{},notePointerAction:()=>{}}));
vi.mock('@/app/(app)/budzet/actions',()=>({saveItem:()=>{},saveLineAmount:()=>{},saveLineRefund:()=>{}}));
vi.mock('../../src/app/(plan)/plan/[rok]/actions',()=>({saveLineMonths:()=>{}}));
const {PlanGridScreen}=await import(process.env.FINHUB_E4_COMPONENT??'../../src/app/(plan)/plan/[rok]/plan-grid.tsx');
type N=ReactElement<Record<string,unknown>>;
function expand(t:ReactNode):N[]{if(Array.isArray(t))return t.flatMap(expand);if(!t||typeof t!=='object'||!('props'in t))return [];const n=t as N;return typeof n.type==='function'?[n,...expand((n.type as (p:Record<string,unknown>)=>ReactNode)(n.props))]:[n,...expand(n.props.children as ReactNode)];}
function text(t:ReactNode):string{if(Array.isArray(t))return t.map(text).join('');if(typeof t==='string'||typeof t==='number')return String(t);return t&&typeof t==='object'&&'props'in t?text((t as N).props.children as ReactNode):'';}
// Standard wave B (AC63 „a loss is alarm”; /cto ruling 2026-11-09, as /pm-cpo ruled for a negative ZOSTAJE): the frame's
// ink gives way to `alarm`. The point of the regression stays: never the inflow green.
it('W1d eSQOl: a negative monthly net is drawn in alarm (AC63), not inflow green',()=>{vi.stubGlobal('React',{createElement});const d=data();d.lines[2]!.months.forEach(m=>m.amountMinor=0);const nodes=expand(PlanGridScreen({data:d}));const row=nodes.find(n=>n.props['data-plan-row']===''&&text(n).startsWith('Netto miesiąca'))!;const figure=expand(row).find(n=>n.type==='span'&&text(n).startsWith('−'))!;const k=String(figure.props.className).split(/\s+/);expect(k).toContain('text-alarm');expect(k).not.toContain('text-accent');vi.unstubAllGlobals();});
it('W1d eSQOl: an inflow item uses the incoming southwest arrow, as B1',()=>{vi.stubGlobal('React',{createElement});const d=data();d.items=[{id:'bonus',name:'Premia roczna',categoryId:'salary',kind:'wplyw',suggestion:false,payments:[{month:4,amountMinor:500000}],refunds:[]}];const nodes=expand(PlanGridScreen({data:d}));const row=nodes.find(n=>n.props.id==='plan-row-bonus')!;const icon=expand(row).find(n=>typeof n.type==='function'&&(n.type as {name?:string}).name==='Icon')!;expect(icon.props.name).toBe('arrow-down-left');vi.unstubAllGlobals();});
it('W1d eSQOl singular outside-plan label says nie liczy się',()=>{vi.stubGlobal('React',{createElement});const nodes=expand(PlanGridScreen({data:data()}));expect(nodes.some(n=>n.type==='span'&&text(n)==='POZA PLANEM · 1 kategoria · nie liczy się w budżecie')).toBe(true);vi.unstubAllGlobals();});

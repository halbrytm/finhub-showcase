/** Real W2 handlers. No layout assertions: actual bounds/full-screen measured in plan-grid.spec.ts. */
import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import {createElement,type ReactNode,type ReactElement} from 'react';
import {data} from '../budget-e4/fixtures';
import {gridView} from '@/lib/budget/grid-screen';
import type {LinePanelProps} from '../../src/app/(plan)/plan/[rok]/line-panel';
const h=vi.hoisted(()=>({slots:[] as unknown[],cursor:0}));
// Standard wave B (AC50, B4): the panel now draws the standard primitives (Field and others), whose own hooks run in this
// walk outside React: ids are fixed (`useId`), refs keep a slot, effects do not run (layout is the browser's), and memo
// and callback values are plain. The handlers under test are unchanged.
vi.mock('react',async original=>({...await original<typeof import('react')>(),useId:()=>'test-id',useRef:(v:unknown)=>{const i=h.cursor++;return (h.slots[i]??={current:v});},useEffect:()=>{},useLayoutEffect:()=>{},useCallback:(f:unknown)=>f,useMemo:(f:()=>unknown)=>f(),useContext:(c:{_currentValue?:unknown})=>c._currentValue,useState:(v:unknown)=>{const i=h.cursor++;if(!(i in h.slots))h.slots[i]=typeof v==='function'?v():v;return[h.slots[i],(v:unknown)=>{h.slots[i]=typeof v==='function'?v(h.slots[i]):v;}];}}));
vi.mock('../../src/app/(plan)/plan/[rok]/side-panel',()=>({SidePanel:'aside'}));
const {LinePanel}=await import(process.env.FINHUB_E5_PANEL??'../../src/app/(plan)/plan/[rok]/line-panel.tsx');
type N=ReactElement<Record<string,unknown>>;
function nodes(t:ReactNode):N[]{if(Array.isArray(t))return t.flatMap(nodes);if(!t||typeof t!=='object'||!('props'in t))return[];const n=t as N;if(typeof n.type==='function')return nodes((n.type as (p:Record<string,unknown>)=>ReactNode)(n.props));return[n,...nodes(n.props.children as ReactNode)];}
let p:LinePanelProps,ns:N[];
function render(){h.cursor=0;ns=nodes(LinePanel(p));}
function n(key:string,value:unknown){return ns.find(n=>n.props[key]===value)!;}
function field(id:string,value:string){(n('id',id).props.onChange as (e:unknown)=>void)({target:{value}});render();(n('id',id).props.onBlur as (e:unknown)=>void)({target:{value}});render();}
beforeEach(()=>{vi.stubGlobal('React',{createElement});h.slots=[];h.cursor=0;const d=data(),v=gridView(d,{lines:d.lines,items:d.items});p={year:d.year,categoryId:'health',lines:[...v.expenseLines,...v.inflowLines],records:d.lines,sides:new Map(d.sides),members:[],nameOf:id=>d.categories.find(c=>c.id===id)!.name,busy:()=>false,refusal:null,onClose:vi.fn(),onSide:vi.fn(),onMode:vi.fn(),onRefundedOn:vi.fn(),onRefundedOff:vi.fn(),onRefundSettings:vi.fn(),onDrobne:vi.fn()};render();});
afterEach(()=>vi.unstubAllGlobals());
it('AC20 W2 invalid p/n mark field with associated error below it and do not send',()=>{
 field('refund-percent','101');expect(n('id','refund-percent').props['aria-invalid']).toBe(true);expect(n('id','refund-percent').props['aria-describedby']).toBe('refund-percent-error');expect(n('id','refund-percent-error').props.children).toBe('Wpisz liczbę od 0 do 100');expect(p.onRefundSettings).not.toHaveBeenCalled();
 field('refund-percent','80');field('refund-delay','7');expect(n('id','refund-delay-error').props.children).toBe('Wpisz liczbę od 0 do 6');expect(p.onRefundSettings).not.toHaveBeenCalled();
});
it('AC17–19 W2 changed p and n send exact values, preserving hand edits is the write path responsibility',()=>{field('refund-percent','50');expect(p.onRefundSettings).toHaveBeenLastCalledWith(expect.objectContaining({lineId:'health-line'}),50,1);field('refund-delay','6');expect(p.onRefundSettings).toHaveBeenLastCalledWith(expect.objectContaining({lineId:'health-line'}),50,6);});
it('W2 refunded and Drobne members disable side changes; outside category can move back',()=>{
 expect(n('role','radiogroup')).toBeDefined();expect(ns.filter(n=>n.props.role==='radio'&&n.props.disabled).map(n=>n.props.children)).toEqual(['Wpływy','Poza planem']);
 p.categoryId='food';p.members=['food'];render();expect(ns.some(n=>n.props.children==='Najpierw wyjmij z Drobnych wydatków')).toBe(true);
 p.categoryId='outside';p.members=[];render();const radio=ns.find(n=>n.props.role==='radio'&&n.props.children==='Wydatki')!;expect(radio.props.disabled).toBe(false);(radio.props.onClick as ()=>void)();expect(p.onSide).toHaveBeenCalledWith('outside','wydatki');
});
// Round 1b: the W2 note („Linia przychodów: panel tylko ze STRONĄ i TRYBEM”; „Linia ze zwrotem: Przychody
// wyłączone z dopiskiem Najpierw wyłącz zwrot”).
it('W2 note: refunded line says „Najpierw wyłącz zwrot”; Przychody line has only side and mode sections',()=>{
 expect(ns.some(n=>n.props.children==='Najpierw wyłącz zwrot')).toBe(true);
 p.categoryId='salary';render();const sections=ns.filter(n=>n.type==='section').map(n=>n.props['aria-label']);
 expect(sections).toEqual(['Strona kategorii','Jak wypełnić miesiące']);
});
it('AC23/24 W2 in/out controls call the requested member action exactly',()=>{
 p.categoryId='food';render();(n('data-track','plan-drobne-in').props.onClick as ()=>void)();expect(p.onDrobne).toHaveBeenCalledWith('food','in');p.members=['food'];render();(n('data-track','plan-drobne-out').props.onClick as ()=>void)();expect(p.onDrobne).toHaveBeenLastCalledWith('food','out');
});

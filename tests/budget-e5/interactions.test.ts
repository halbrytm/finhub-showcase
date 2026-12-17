/** Event-handler tests: real component, hook state driver; no DOM/layout claims (those are Playwright). */
import {beforeEach,afterEach,expect,it,vi} from 'vitest';
import {createElement,type ReactElement,type ReactNode} from 'react';
import {data,item} from '../budget-e4/fixtures';
import type {PlanGridData} from '../../src/lib/budget/plan-grid';
const h=vi.hoisted(()=>({approve:vi.fn(),side:vi.fn(),mode:vi.fn(),on:vi.fn(),off:vi.fn(),settings:vi.fn(),drobne:vi.fn(),keep:vi.fn(),del:vi.fn(),slots:[] as unknown[],cursor:0,effects:[] as (()=>void)[],save:vi.fn(),amount:vi.fn(),refund:vi.fn(),item:vi.fn(),track:vi.fn()}));
vi.mock('react',async original=>({...await original<typeof import('react')>(),
 useMemo:(f:()=>unknown)=>f(),useCallback:(f:unknown)=>f,
 useState:(initial:unknown)=>{const n=h.cursor++;if(!(n in h.slots))h.slots[n]=typeof initial==='function'?initial():initial;return[h.slots[n],(v:unknown)=>{h.slots[n]=typeof v==='function'?v(h.slots[n]):v;}];},
 useRef:(initial:unknown)=>{const n=h.cursor++;return h.slots[n]??=({current:initial});},
 useEffect:(effect:()=>void|(()=>void),deps:unknown[])=>{const n=h.cursor++;const old=h.slots[n] as {deps:unknown[];clean?:()=>void}|undefined;if(!old||deps.some((d,i)=>d!==old.deps[i])){h.effects.push(()=>{old?.clean?.();h.slots[n]={deps,clean:effect()};});}},
 useSyncExternalStore:(_subscribe:unknown,read:()=>unknown)=>read(),
}));
vi.mock('../../src/app/(plan)/plan/[rok]/line-panel',()=>({LinePanel:'LinePanel',lineKey:(id:string)=>`line:${id}`,sideKey:(id:string)=>`side:${id}`,drobneKey:(id:string)=>`drobne:${id}`}));
vi.mock('../../src/app/(plan)/plan/[rok]/item-panel',()=>({ItemPanel:'ItemPanel'}));
vi.mock('../../src/app/(plan)/plan/[rok]/plan-dialog',()=>({PlanDialog:'PlanDialog',DialogText:'p'}));
vi.mock('@/components/budget-item/item-form',()=>({DeleteConfirm:'DeleteConfirm'}));
vi.mock('@/lib/supabase/server',()=>({createClient:()=>{throw Error('not used');}}));
vi.mock('@/components/navigation-provider',()=>({useNavigate:()=>({push:vi.fn()})}));
vi.mock('@/components/nav-link',()=>({default:'a'}));
vi.mock('@/app/(app)/oszczednosci/motion',()=>({useReorderSlide:()=>{}}));
vi.mock('@/app/(app)/budzet/actions',()=>({saveLineAmount:h.amount,saveLineRefund:h.refund,saveItem:h.item,setCategorySide:h.side,switchLineMode:h.mode,setLineRefunded:h.on,setLineRefundSettings:h.settings,moveDrobne:h.drobne,keepSuggestion:h.keep,deleteItem:h.del}));
vi.mock('@/lib/usage/actions',()=>({actionContext:()=>({}),notePointerAction:()=>{},trackAction:h.track,useUsageError:()=>{}}));
vi.mock('../../src/app/(plan)/plan/[rok]/actions',()=>({saveLineMonths:h.save,approvePlan:h.approve}));
const {PlanGridScreen}=await import(process.env.FINHUB_E5_GRID??'../../src/app/(plan)/plan/[rok]/plan-grid.tsx');
type N=ReactElement<Record<string,unknown>>;
let d:PlanGridData,nodes:N[],win:EventTarget&{localStorage:Storage;setTimeout:typeof setTimeout;clearTimeout:typeof clearTimeout};
function expand(tree:ReactNode):N[]{if(Array.isArray(tree))return tree.flatMap(expand);if(!tree||typeof tree!=='object'||!('props'in tree))return[];const n=tree as N;if(typeof n.type==='function')return expand((n.type as (p:Record<string,unknown>)=>ReactNode)(n.props));return[n,...expand(n.props.children as ReactNode)];}
function render(){h.cursor=0;const t=PlanGridScreen({data:d});nodes=expand(t);h.effects.splice(0).forEach(f=>f());return nodes;}
function find(predicate:(n:N)=>boolean){const n=nodes.find(predicate);expect(n,'required rendered node').toBeDefined();return n!;}
const cell=(row='line:food',month=1)=>find(n=>n.props['data-row']===row&&n.props['data-month']===month);
function call(n:N,key:string,event:unknown={}){(n.props[key] as (e:unknown)=>void)(event);render();}
function textOf(n:ReactNode):string {if(Array.isArray(n))return n.map(textOf).join('');if(typeof n==='string'||typeof n==='number')return String(n);return n&&typeof n==='object'&&'props'in n?textOf((n as N).props.children as ReactNode):'';}
async function settle(){for(let i=0;i<30;i++)await Promise.resolve();render();}
function type(row:string,month:number,value:string){call(cell(row,month),'onDoubleClick');let input=find(n=>n.type==='input');call(input,'onChange',{target:{value}});input=find(n=>n.type==='input');call(input,'onKeyDown',{key:'Enter',nativeEvent:{isComposing:false},preventDefault(){}});}
/** Standard wave B, B3 ruling (toasts stand 10 px above the topmost bottom bar): the Toast primitive now measures
 * `[data-toast-floor]` and the tab bar through `document` when a toast shows. This driver has no DOM, so the page
 * it stands on has neither: the toast keeps its default place. Nothing the tests below assert depends on it. */
const noFloor={querySelectorAll:()=>[],querySelector:()=>null};
beforeEach(()=>{vi.useFakeTimers();vi.clearAllMocks();h.slots=[];h.cursor=0;h.effects=[];d=data();const storage=new Map<string,string>();win=Object.assign(new EventTarget(),{localStorage:{getItem:(k:string)=>storage.get(k)??null,setItem:(k:string,v:string)=>{storage.set(k,v);},length:0,clear:()=>storage.clear(),key:()=>null,removeItem:(k:string)=>{storage.delete(k);}} as Storage,setTimeout,clearTimeout,matchMedia:()=>({matches:true})});vi.stubGlobal('React',{createElement});vi.stubGlobal('window',win);vi.stubGlobal('document',noFloor);vi.stubGlobal('navigator',{onLine:true});h.save.mockResolvedValue({ok:true});h.amount.mockResolvedValue({ok:true});h.refund.mockResolvedValue({ok:true});h.item.mockResolvedValue({ok:true});for(const fn of [h.side,h.mode,h.on,h.off,h.settings,h.drobne,h.keep,h.del])fn.mockResolvedValue({ok:true});h.approve.mockResolvedValue({ok:true,discarded:0});render();});
afterEach(()=>{for(const s of h.slots)(s as {clean?:()=>void}|null)?.clean?.();vi.useRealTimers();vi.unstubAllGlobals();});
const tagged=(key:string)=>find(n=>n.props['data-track']===key);
const component=(name:string)=>find(n=>n.type===name);
function settings(category='health'){call(find(n=>n.props['aria-label']===`Ustawienia: ${category==='health'?'Zdrowie':'Żywność'}`),'onClick');return component('LinePanel');}
function panelCall(key:string,...args:unknown[]){(component('LinePanel').props[key] as (...a:unknown[])=>void)(...args);render();}
const row=()=>({lineId:'health-line',name:'Zdrowie'});
function approve(){call(tagged('plan-approve'),'onClick');return component('PlanDialog');}
function confirm(){return (component('PlanDialog').props.onConfirm as ()=>unknown)();}
it('AC6 approved plans have no approval offer; draft opens W3 with no list if no suggestions',()=>{
 d.status='approved';render();expect(nodes.some(n=>n.props['data-track']==='plan-approve')).toBe(false);d.status='draft';render();approve();expect(component('PlanDialog').props.confirmLabel).toBe('Zatwierdź plan');expect(textOf(component('PlanDialog'))).not.toContain('Niezachowane propozycje');
});
it.each([true,false])('AC7 W3 states count; BU023 shows W3b new count, only second click succeeds, exact usage wide=%s',async wide=>{
 Object.assign(win,{matchMedia:()=>({matches:wide})});d.items=[item('a',{suggestion:true,name:'Wakacje Chorwacja',payments:[{month:4,amountMinor:600000}]}),item('b',{suggestion:true,name:'Obóz Zosi',payments:[{month:7,amountMinor:320000}]})];render();approve();expect(textOf(component('PlanDialog'))).toContain('Niezachowane propozycje zostaną usunięte (2): Wakacje Chorwacja, Obóz Zosi.');
 h.approve.mockResolvedValueOnce({ok:false,reason:'changed',suggestions:[{id:'b',name:'Obóz Zosi'}],kept:[{id:'a',name:'Wakacje Chorwacja'}],deleted:[]});await confirm();await settle();expect(h.track).not.toHaveBeenCalled();expect(component('PlanDialog').props.title).toBe('Plan się zmienił — sprawdź jeszcze raz');expect(component('PlanDialog').props.confirmLabel).toBe('Zatwierdź i usuń 1 propozycję');expect(component('PlanDialog').props.warning).toContain('Wakacje Chorwacja została zachowana');
 h.approve.mockResolvedValueOnce({ok:true,discarded:1});await confirm();await settle();expect(h.approve.mock.lastCall![0]).toEqual({planId:'p',expectedDiscarded:1,confirmed:[{id:'b',name:'Obóz Zosi'}]});expect(h.track).toHaveBeenCalledExactlyOnceWith('budget_plan_approved',{suggestions_dropped:'1',device:wide?'wide':'phone'},{});
});
it('approval waits for in-flight grid amount before freezing baseline',async()=>{
 let release!:()=>void;h.amount.mockImplementationOnce(()=>new Promise(resolve=>{release=()=>resolve({ok:true});}));type('line:food',1,'17');await settle();approve();const pending=confirm();await settle();expect(h.approve).not.toHaveBeenCalled();release();await pending;await settle();expect(h.approve).toHaveBeenCalledTimes(1);
});
// Round 1b: the draft's „approval must not freeze stale saved values while a typed grid write has failed” is
// dropped — spec §8 says the baseline stores what is saved at that moment, and no criterion asks approval to
// wait for a failed (not in-flight) write. Reported in VERDICT.md as an observation for /pm-cpo.
it('approval also waits for an in-flight panel write (a Drobne move) before calling approvePlan',async()=>{
 let release!:()=>void;h.drobne.mockImplementationOnce(()=>new Promise(resolve=>{release=()=>resolve({ok:true});}));
 settings('food');panelCall('onDrobne','food','in');await settle();approve();const pending=confirm();await settle();expect(h.approve).not.toHaveBeenCalled();
 release();await pending;await settle();expect(h.approve).toHaveBeenCalledTimes(1);
});
it('a second click on Zatwierdź while the first is on its way sends approval once',async()=>{
 let release!:()=>void;h.approve.mockImplementationOnce(()=>new Promise(resolve=>{release=()=>resolve({ok:true,discarded:0});}));
 approve();const first=confirm();render();expect(component('PlanDialog').props.busy).toBe(true);const second=confirm();await settle();release();await first;await second;await settle();
 expect(h.approve).toHaveBeenCalledTimes(1);expect(h.track).toHaveBeenCalledTimes(1);
});
it('AC6 refused as already approved (the other member was first): window closes, no usage event, no retry offered',async()=>{
 h.approve.mockResolvedValueOnce({ok:false,reason:'already-approved'});approve();await confirm();await settle();
 expect(nodes.some(n=>n.type==='PlanDialog')).toBe(false);expect(h.track).not.toHaveBeenCalled();
});
it.each([['in-drobne','Najpierw wyjmij z Drobnych wydatków'],['refunded','Najpierw wyłącz zwrot']])('W2 refusal %s is said in the panel in the frame words and not kept for Ponów',async(reason,words)=>{
 settings('food');h.side.mockResolvedValueOnce({ok:false,reason});panelCall('onSide','food','przychody');await settle();
 expect(component('LinePanel').props.refusal).toBe(words);expect(nodes.some(n=>n.props['data-track']==='plan-retry')).toBe(false);
});
it('W4 names distinct months but sends cell count when amount and refund edited together',async()=>{
 d.lines[1]!.months[2]!.edited=true;d.lines[1]!.months[2]!.refundEdited=true;settings();panelCall('onMode',row(),d.lines[1],'last_year');expect(component('PlanDialog').props.confirmLabel).toBe('Wypełnij i nadpisz 1');expect(textOf(component('PlanDialog'))).toContain('Nadpisze 1 miesiąc wpisany ręcznie: marzec.');await confirm();await settle();expect(h.mode).toHaveBeenCalledExactlyOnceWith({lineId:'health-line',mode:'last_year',confirmedOverwrites:2});
});
// Round 2 (note `ingvZ`: „ile miesięcy wpisanych ręcznie nadpisze i które”): W4 shown again names the months the
// refusal carries (the server's), not the screen's rows, which the refusal does not refresh; it sends the server's count.
it('round 2 W4 reopened on overwrites-changed names the server\'s months and carries their number',async()=>{
 d.lines[1]!.months[2]!.edited=true;settings();h.mode.mockResolvedValueOnce({ok:false,reason:'overwrites-changed',overwrites:3,months:[3,5]});panelCall('onMode',row(),d.lines[1],'last_year');
 expect(textOf(component('PlanDialog'))).toContain('Nadpisze 1 miesiąc wpisany ręcznie: marzec.');await confirm();await settle();
 expect(textOf(component('PlanDialog'))).toContain('Nadpisze 2 miesiące wpisane ręcznie: marzec, maj.');expect(component('PlanDialog').props.confirmLabel).toBe('Wypełnij i nadpisz 2');
 await confirm();await settle();expect(h.mode.mock.lastCall![0]).toEqual({lineId:'health-line',mode:'last_year',confirmedOverwrites:3});
});
it('W4 reopens on overwrites-changed and second click sends server count',async()=>{
 d.lines[1]!.months[2]!.edited=true;settings();h.mode.mockResolvedValueOnce({ok:false,reason:'overwrites-changed',overwrites:3});panelCall('onMode',row(),d.lines[1],'last_year');await confirm();await settle();expect(component('PlanDialog')).toBeDefined();await confirm();await settle();expect(h.mode.mock.lastCall![0].confirmedOverwrites).toBe(3);
});
it('panel final refusals drop overlay and retriable failures keep values with Ponów; offline reconnect sends exactly once',async()=>{
 settings();h.settings.mockResolvedValueOnce({ok:false,reason:'not-refunded'});panelCall('onRefundSettings',row(),50,2);await settle();expect(component('LinePanel').props.refusal).toContain('Nie zapisano');expect(nodes.some(n=>textOf(n)==='Ponów')).toBe(false);
 h.settings.mockResolvedValueOnce({ok:false,reason:'save-failed'});panelCall('onRefundSettings',row(),60,2);await settle();expect((component('LinePanel').props.records as typeof d.lines)[1]!.refund).toEqual({percent:60,delay:2});expect(tagged('plan-retry')).toBeDefined();call(tagged('plan-retry'),'onClick');await settle();
 vi.stubGlobal('navigator',{onLine:false});panelCall('onRefundSettings',row(),70,3);await settle();const n=h.settings.mock.calls.length;vi.stubGlobal('navigator',{onLine:true});win.dispatchEvent(new Event('online'));win.dispatchEvent(new Event('online'));await settle();expect(h.settings).toHaveBeenCalledTimes(n+1);
});
it('opening W5 from add, item name, mixed and two-payment month; income block always rendered',()=>{
 d.items=[item('mixed',{payments:[{month:1,amountMinor:100}],refunds:[{month:1,amountMinor:50}]}),item('multi',{payments:[{month:2,amountMinor:100},{month:2,amountMinor:200}]})];render();expect(nodes.some(n=>textOf(n)==='WPŁYWY · POZYCJE')).toBe(true);
 call(nodes.find(n=>n.props['data-track']==='plan-new-item')!,'onClick');expect(component('ItemPanel').props.target).toEqual({kind:'new',itemKind:'wydatek'});
 call(component('ItemPanel'),'onClose');call(find(n=>n.props['data-track']==='plan-item-name'&&textOf(n)==='mixed'),'onClick');expect(component('ItemPanel').props.target).toEqual({kind:'edit',itemId:'mixed'});
 for(const [id,m] of [['mixed',1],['multi',2]] as const){call(component('ItemPanel'),'onClose');call(cell(`item:${id}`,m),'onClick');expect(component('ItemPanel').props.target).toEqual({kind:'edit',itemId:id});}
});
it('suggestions keep and reject with named pins; rejection removes row only after confirmation',async()=>{
 d.items=[item('proposal',{suggestion:true})];d.panel={categories:[],frequent:[],pinCounts:[['proposal',3]]};render();call(find(n=>n.props['aria-label']==='Odrzuć: proposal'),'onClick');expect(component('DeleteConfirm').props.pinCount).toBe(3);expect(component('DeleteConfirm').props.name).toBe('proposal');expect(h.del).not.toHaveBeenCalled();call(component('DeleteConfirm'),'onConfirm');await settle();expect(h.del).toHaveBeenCalledExactlyOnceWith({itemId:'proposal'});
 d={...d,items:[item('other',{suggestion:true})]};render();call(find(n=>n.props['aria-label']==='Zachowaj: other'),'onClick');await settle();expect(h.keep).toHaveBeenCalledExactlyOnceWith({itemId:'other'});
});

/** Deterministic React state harness: exercise handlers; browser tests own actual focus/layout/navigation. */
import {beforeEach,afterEach,expect,it,vi} from 'vitest';
import {createElement,type ReactElement,type ReactNode} from 'react';
import type {ItemFormProps} from '@/components/budget-item/item-form';
const h=vi.hoisted(()=>({slots:[] as unknown[],cursor:0,save:vi.fn(),pin:vi.fn(),track:vi.fn()}));
vi.mock('react',async original=>({...await original<typeof import('react')>(),useEffect:()=>{},useId:()=> 'test-id',useRef:(v:unknown)=>{const n=h.cursor++;return h.slots[n]??={current:v};},useState:(v:unknown)=>{const n=h.cursor++;if(!(n in h.slots))h.slots[n]=typeof v==='function'?(v as ()=>unknown)():v;return[h.slots[n],(v:unknown)=>{h.slots[n]=typeof v==='function'?v(h.slots[n]):v;}];}}));
vi.mock('@/app/(app)/budzet/actions',()=>({saveItem:h.save,deleteItem:vi.fn()}));
vi.mock('@/app/(app)/budzet/item-actions',()=>({saveItemAndPin:h.pin}));
vi.mock('@/lib/usage/actions',()=>({actionContext:()=>({}),trackAction:h.track,useUsageError:()=>{}}));
vi.mock('@/components/nav-link',()=>({default:'a'}));
vi.mock('@/components/navigation-provider',()=>({useNavigate:()=>({replace:vi.fn()})}));
const {ItemForm}=await import(process.env.FINHUB_E5_FORM??'../../src/components/budget-item/item-form.tsx');
type N=ReactElement<Record<string,unknown>>;
function nodes(t:ReactNode):N[]{if(Array.isArray(t))return t.flatMap(nodes);if(!t||typeof t!=='object'||!('props'in t))return [];const n=t as N;return[n,...nodes(n.props.children as ReactNode)];}
const render=(p:ItemFormProps)=>{h.cursor=0;return nodes(ItemForm(p));};
const click=(ns:N[],key:string,value:unknown)=>{(ns.find(n=>n.props[key]===value)!.props.onClick as ()=>void)();};
async function save(ns:N[]){click(ns,'data-item-save',true);await vi.waitFor(()=>expect(h.save.mock.calls.length+h.pin.mock.calls.length).toBeGreaterThan(0));await Promise.resolve();}
const props=():ItemFormProps=>({plan:{id:'plan',year:2027},categories:{list:[],frequent:[],retired:null},item:{id:'item',name:'Invented',kind:'wydatek',categoryId:'cat',suggestion:false,payments:[{month:11,amountMinor:320001}],refunds:[{month:1,yearOffset:1,amountMinor:100002}],pinCount:0},from:'month',cancel:{href:'/back'},onSaved:vi.fn(),onDeleted:vi.fn()});
beforeEach(()=>{vi.clearAllMocks();h.slots=[];h.cursor=0;vi.stubGlobal('React',{createElement});vi.stubGlobal('window',{matchMedia:()=>({matches:true})});vi.stubGlobal('requestAnimationFrame',(f:()=>void)=>{f();return 0;});});
afterEach(()=>{vi.unstubAllGlobals();});
// Round 1b: the draft's first test here asserted one particular remedy (the open form adopting new props).
// The criterion is the outcome — neither the W5 save nor the grid write is lost — which the browser tests in
// tests/e2e/plan-grid.spec.ts („E5 W5 save and a grid write on the same item …”) check as the member sees it.

// Round 1b: the host itself, not only the form handed plan_grid by a test — W5 must give E2's form
// `from: plan_grid` (usage) and the panel layout, as a new wpływ from PRZYCHODY · POZYCJE and as an edit.
it('W5 (ItemPanel) hosts E2 form with from=plan_grid, layout=panel; „+ Pozycja” under PRZYCHODY starts a wpływ',async()=>{
 const {ItemPanel}=await import(process.env.FINHUB_E5_ITEM_PANEL??'../../src/app/(plan)/plan/[rok]/item-panel.tsx');
 const {data,item}=await import('../budget-e4/fixtures');const d=data();d.items=[item('one')];
 const form=(target:unknown)=>(ItemPanel({data:d,items:d.items,target,onClose:()=>{}}) as N).props.children as N;
 const created=form({kind:'new',itemKind:'wplyw'});expect(created.props).toMatchObject({from:'plan_grid',layout:'panel',item:null});expect((created.props.start as {kind:string}).kind).toBe('wplyw');
 const edited=form({kind:'edit',itemId:'one'});expect(edited.props).toMatchObject({from:'plan_grid',layout:'panel',follow:true});expect((edited.props.item as {id:string}).id).toBe('one');
});
it('§4.10 editing a suggestion in W5 keeps it: the save sends suggestion=false with the edited name',async()=>{
 const p=props();p.layout='panel';p.from='plan_grid';p.item!.suggestion=true;h.save.mockResolvedValue({ok:true,itemId:'item'});
 const ns=render(p);(ns.find(n=>n.props.id==='item-name')!.props.onChange as (e:unknown)=>void)({target:{value:'Invented renamed'}});
 await save(render(p));expect(h.save.mock.lastCall![0]).toMatchObject({id:'item',name:'Invented renamed',suggestion:false});
});
// Round 2 (/pm-cpo): „when only the grid changed a month, W5 takes the new amount silently; when both W5 and the
// grid changed the same month, the save is refused with the copy and that month reloads.” The form is rendered
// with the item as the grid has it, then again with the grid's change (a new `item` prop), as the host does.
const STALE='Kwoty tej pozycji zmieniły się w siatce. Wczytano zapisane — sprawdź i zapisz jeszcze raz.';
const two=(feb=80000,jan=80000):ItemFormProps=>({...props(),layout:'panel',from:'plan_grid',follow:true,item:{...props().item!,payments:[{month:1,amountMinor:jan},{month:2,amountMinor:feb}],refunds:[]}});
// The payment rows are a child component's (`amountLabel="Kwota płatności"`): read its rows, type through its onText.
type Row={key:string;month:number;yearOffset:number;text:string};
const card=(ns:N[])=>ns.find(n=>n.props.amountLabel==='Kwota płatności')!.props as {rows:Row[];onText:(key:string,text:string)=>void};
const MONTH:Record<string,number>={Sty:1,Lut:2};
const rowAt=(ns:N[],label:RegExp)=>card(ns).rows.find(r=>r.month===MONTH[/: (\w{3})/.exec(label.source)![1]!])!;
const typeInto=(ns:N[],label:RegExp,value:string)=>{card(ns).onText(rowAt(ns,label).key,value);};
const valueOf=(ns:N[],label:RegExp)=>rowAt(ns,label).text;
// Standard wave B (AC50, B3 ruling „SaveToast was removed for the Toast primitive”): the refusal is the Toast primitive's
// `toast` prop (`null` when nothing is shown); its message is what the member reads.
const toastOf=(ns:N[])=>(ns.find(n=>n.props.toast!==undefined&&'onDone'in n.props)?.props.toast as {message?:string}|null|undefined)?.message;
const paymentsSent=()=>(h.save.mock.lastCall![0] as {payments:{month:number;amountMinor:number}[]}).payments.map(p=>[p.month,p.amountMinor]).sort((a,b)=>a[0]!-b[0]!);
it('round 2: a month changed only in the grid is taken silently, a month changed only in W5 is kept; both are saved',async()=>{
 h.save.mockResolvedValue({ok:true,itemId:'item'});
 typeInto(render(two()),/^Kwota płatności: Sty/,'700');render(two());
 render(two(90000));const ns=render(two(90000));
 expect(valueOf(ns,/^Kwota płatności: Lut/)).toMatch(/^900/);expect(valueOf(ns,/^Kwota płatności: Sty/)).toMatch(/^700/);expect(toastOf(ns)).toBeUndefined();
 await save(ns);expect(paymentsSent()).toEqual([[1,70000],[2,90000]]);expect(toastOf(render(two(90000)))).toBeUndefined();
});
it('round 2: the same month changed in W5 and in the grid: the save is refused with the copy, that month reloads, the next save sends it',async()=>{
 h.save.mockResolvedValue({ok:true,itemId:'item'});
 typeInto(render(two()),/^Kwota płatności: Lut/,'1000');render(two());
 render(two(90000));let ns=render(two(90000));
 click(ns,'data-item-save',true);await Promise.resolve();ns=render(two(90000));
 expect(h.save).not.toHaveBeenCalled();expect(h.pin).not.toHaveBeenCalled();expect(toastOf(ns)).toBe(STALE);
 expect(valueOf(ns,/^Kwota płatności: Lut/)).toMatch(/^900/);expect(valueOf(ns,/^Kwota płatności: Sty/)).toMatch(/^800/);
 await save(ns);expect(paymentsSent()).toEqual([[1,80000],[2,90000]]);
});
it('round 2: the grid changing a month to what W5 already typed there is no conflict',async()=>{
 h.save.mockResolvedValue({ok:true,itemId:'item'});
 typeInto(render(two()),/^Kwota płatności: Lut/,'900');render(two());render(two(90000));
 await save(render(two(90000)));expect(paymentsSent()).toEqual([[1,80000],[2,90000]]);
});
it('round 2: without follow (Pozycja\'s own form) a new item prop does not change the rows, as before',async()=>{
 h.save.mockResolvedValue({ok:true,itemId:'item'});const plain=(feb:number)=>({...two(feb),follow:undefined,layout:'screen' as const,from:'month' as const});
 render(plain(80000));render(plain(90000));const ns=render(plain(90000));expect(valueOf(ns,/^Kwota płatności: Lut/)).toMatch(/^800/);
 await save(ns);expect(paymentsSent()).toEqual([[1,80000],[2,80000]]);
});
it('W5 panel successful save carries plan_grid and invokes host once',async()=>{const p=props();p.layout='panel';p.from='plan_grid';h.save.mockResolvedValue({ok:true,itemId:'item'});await save(render(p));expect(h.track.mock.calls).toEqual([['budget_item_saved',{kind:'wydatek',is_new:false,payments:'1',refunds:'1',from:'plan_grid',refund_next_year:true},{}]]);expect(p.onSaved).toHaveBeenCalledExactlyOnceWith('item',null);});

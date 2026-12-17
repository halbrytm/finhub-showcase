/** Deterministic React state harness: exercise handlers; browser tests own actual focus/layout/navigation. */
import {beforeEach,afterEach,expect,it,vi} from 'vitest';
import {createElement,type ReactElement,type ReactNode} from 'react';
import type {ItemFormProps} from '@/components/budget-item/item-form';
const h=vi.hoisted(()=>({slots:[] as unknown[],cursor:0,save:vi.fn(),pin:vi.fn(),track:vi.fn(),close:vi.fn()}));
vi.mock('react',async original=>({...await original<typeof import('react')>(),useEffect:()=>{},useId:()=> 'test-id',useRef:(v:unknown)=>{const n=h.cursor++;return h.slots[n]??={current:v};},useState:(v:unknown)=>{const n=h.cursor++;if(!(n in h.slots))h.slots[n]=typeof v==='function'?(v as ()=>unknown)():v;return[h.slots[n],(v:unknown)=>{h.slots[n]=typeof v==='function'?v(h.slots[n]):v;}];}}));
vi.mock('@/app/(app)/budzet/actions',()=>({saveItem:h.save,deleteItem:vi.fn()}));
vi.mock('@/app/(app)/budzet/item-actions',()=>({saveItemAndPin:h.pin}));
vi.mock('@/lib/usage/actions',()=>({actionContext:()=>({}),trackAction:h.track,useUsageError:()=>{}}));
vi.mock('@/components/nav-link',()=>({default:'a'}));
// Standard wave B (AC50, B3): the month sheet is the Sheet primitive; a pick closes it through `useSheetClose`, observed here.
vi.mock('@/components/standard/sheet',async original=>({...await original<typeof import('@/components/standard/sheet')>(),useSheetClose:()=>h.close}));
vi.mock('@/components/navigation-provider',()=>({useNavigate:()=>({replace:vi.fn()})}));
const {ItemForm}=await import(process.env.FINHUB_E2_COMPONENT_COPY??'../../src/components/budget-item/item-form.tsx');
const {MonthSheet}=await import(process.env.FINHUB_E2_MONTH_COPY??'../../src/components/budget-item/month-sheet.tsx');
type N=ReactElement<Record<string,unknown>>;
function nodes(t:ReactNode):N[]{if(Array.isArray(t))return t.flatMap(nodes);if(!t||typeof t!=='object'||!('props'in t))return [];const n=t as N;return[n,...nodes(n.props.children as ReactNode)];}
/** The month sheet's content: the Sheet primitive's child (its grids) drawn, the sheet's own chrome not (Playwright owns it). */
const monthGrid=(sheet:N)=>{expect(sheet.props.title).toBe('Month');const inner=sheet.props.children as N;expect(typeof inner.type).toBe('function');return nodes((inner.type as (p:unknown)=>ReactNode)(inner.props));};
const render=(p:ItemFormProps)=>{h.cursor=0;return nodes(ItemForm(p));};
const section=(ns:N[],label:string)=>ns.find(n=>n.props.addLabel===label)!.props;
const click=(ns:N[],key:string,value:unknown)=>{(ns.find(n=>n.props[key]===value)!.props.onClick as ()=>void)();};
// Standard wave B (AC50, B3): Wydatek | Wpływ is the Segmented primitive (`aria-label` „Rodzaj”), which has no
// `data-item-kind` buttons of its own in this tree walk; picking a kind is its `onChange`, which its radio calls for an unchosen segment.
const kindRadios=(ns:N[])=>{const seg=ns.find(n=>n.props['aria-label']==='Rodzaj'&&Array.isArray(n.props.options));expect(seg,'the Rodzaj control').toBeDefined();return nodes((seg!.type as (p:unknown)=>ReactNode)(seg!.props)).filter(n=>n.props.role==='radio');};
const kind=(ns:N[],value:'wydatek'|'wplyw')=>{const label=value==='wydatek'?'Wydatek':'Wpływ';const radio=kindRadios(ns).find(n=>n.props.children===label);expect(radio,label).toBeDefined();(radio!.props.onClick as ()=>void)();};
async function save(ns:N[]){click(ns,'data-item-save',true);await vi.waitFor(()=>expect(h.save.mock.calls.length+h.pin.mock.calls.length).toBeGreaterThan(0));await Promise.resolve();}
const props=():ItemFormProps=>({plan:{id:'plan',year:2027},categories:{list:[],frequent:[],retired:null},item:{id:'item',name:'Invented',kind:'wydatek',categoryId:'cat',suggestion:false,payments:[{month:11,amountMinor:320001}],refunds:[{month:1,yearOffset:1,amountMinor:100002}],pinCount:0},from:'month',cancel:{href:'/back'},onSaved:vi.fn(),onDeleted:vi.fn()});
beforeEach(()=>{vi.clearAllMocks();h.slots=[];h.cursor=0;vi.stubGlobal('React',{createElement});vi.stubGlobal('window',{matchMedia:()=>({matches:true})});vi.stubGlobal('requestAnimationFrame',(f:()=>void)=>{f();return 0;});});
afterEach(()=>{vi.unstubAllGlobals();});
it('AC29 real form blocks save, passes the exact refusal to the payments card and emits no event',()=>{
 const p=props();let ns=render(p);const sec=section(ns,'Dodaj płatność');(sec.onRemove as (k:string)=>void)((sec.rows as {key:string}[])[0]!.key);ns=render(p);click(ns,'data-item-save',true);ns=render(p);
 expect(section(ns,'Dodaj płatność').error).toBe('Dodaj co najmniej jedną płatność');expect(h.save).not.toHaveBeenCalled();expect(h.track).not.toHaveBeenCalled();
});
it.each(['Dodaj płatność','Dodaj zwrot'])('AC30 form %s zero amount blocks save and marks the row',label=>{
 const p=props();let ns=render(p);const sec=section(ns,label),key=(sec.rows as {key:string}[])[0]!.key;(sec.onText as (k:string,t:string)=>void)(key,'0,00');ns=render(p);click(ns,'data-item-save',true);expect(section(render(p),label).rowErrors).toMatchObject({[key]:'Kwota: musi być większa od zera'});expect(h.save).not.toHaveBeenCalled();expect(h.track).not.toHaveBeenCalled();
});
it('AC30 payment month sheet offers only Y; refund sheet offers Y and Y+1; picking returns exact offset',()=>{
 for(const withNextYear of [false,true]){
 const onPick=vi.fn();h.cursor=0;const ns=monthGrid(MonthSheet({title:'Month',planYear:2027,withNextYear,selected:null,onPick,onClose:()=>{}}));const buttons=ns.filter(n=>n.type==='button');expect(buttons).toHaveLength(withNextYear?24:12);
 expect(buttons.map(n=>n.props['aria-label'])).toEqual((withNextYear?[2028,2027]:[2027]).flatMap(y=>['Sty','Lut','Mar','Kwi','Maj','Cze','Lip','Sie','Wrz','Paź','Lis','Gru'].map(m=>`${m} ${y}`)));
 h.close.mockClear();(buttons[0]!.props.onClick as ()=>void)();expect(onPick).toHaveBeenCalledWith(1,withNextYear?1:0);expect(onPick).toHaveBeenCalledTimes(1);expect(h.close,'a pick closes the sheet by its own exit (AC13)').toHaveBeenCalledTimes(1);
 }
});
it('B4d switch away and back retains typed refund; income save omits it and reports zero refunds',async()=>{
 const p=props();h.save.mockResolvedValue({ok:true,itemId:'item'});let ns=render(p);const sec=section(ns,'Dodaj zwrot'),key=(sec.rows as {key:string}[])[0]!.key;(sec.onText as (k:string,t:string)=>void)(key,'123,45');ns=render(p);kind(ns,'wplyw');ns=render(p);kind(ns,'wydatek');expect((section(render(p),'Dodaj zwrot').rows as {text:string}[])[0]!.text).toBe('123,45');kind(render(p),'wplyw');await save(render(p));expect(h.save.mock.calls[0]![0].refunds).toEqual([]);expect(h.track.mock.calls[0]![1]).toMatchObject({kind:'wplyw',refunds:'0',refund_next_year:false});
});
it.each(['month','plan_grid','pin_picker'] as const)('Usage success %s emits once, exact properties, disables repeat saving',async from=>{
 const p=props();p.from=from;p.item=null;p.start={categoryId:'cat',paymentMonth:11};h.save.mockResolvedValue({ok:true,itemId:'new'});
 let ns=render(p);(ns.find(n=>n.props.id==='item-name')!.props.onChange as (e:unknown)=>void)({target:{value:'Invented new'}});ns=render(p);const sec=section(ns,'Dodaj płatność');(sec.onText as (k:string,t:string)=>void)((sec.rows as {key:string}[])[0]!.key,'3200,01');await save(render(p));
 expect(h.track.mock.calls).toEqual([['budget_item_saved',{kind:'wydatek',is_new:true,payments:'1',refunds:'0',from,refund_next_year:false},{}]]);expect(p.onSaved).toHaveBeenCalledWith('new',null);click(render(p),'data-item-save',true);expect(h.save).toHaveBeenCalledTimes(1);
});
it.each(['invalid','save-failed','retry','no-payment'] as const)('Usage refusal %s emits nothing; form keeps typed contents',async reason=>{
 const p=props();h.save.mockResolvedValue({ok:false,reason,message:'Dodaj co najmniej jedną płatność'});await save(render(p));expect(h.track).not.toHaveBeenCalled();expect(p.onSaved).not.toHaveBeenCalled();expect((section(render(p),'Dodaj płatność').rows as {text:string}[])[0]!.text).toBe('3200,01');
});
it('refused pin does not resave item; event fires for successful save and host receives refusal',async()=>{
 const p=props();p.item=null;p.pin={transactionId:'tx',part:null};p.start={categoryId:'cat',paymentMonth:11};h.pin.mockResolvedValue({ok:true,itemId:'new',pinError:'Refused pin'});let ns=render(p);(ns.find(n=>n.props.id==='item-name')!.props.onChange as (e:unknown)=>void)({target:{value:'Invented'}});ns=render(p);const sec=section(ns,'Dodaj płatność');(sec.onText as (k:string,t:string)=>void)((sec.rows as {key:string}[])[0]!.key,'1');await save(render(p));expect(p.onSaved).toHaveBeenCalledWith('new','Refused pin');click(render(p),'data-item-save',true);expect(h.pin).toHaveBeenCalledTimes(1);expect(h.save).not.toHaveBeenCalled();expect(h.track).toHaveBeenCalledTimes(1);
});

it('AC36 AC37 AC38 actual screen renders each status text, including the independent refund chip',async()=>{
 const {ItemScreenView}=await import('@/components/budget-item/item-screen');
 for(const [text,tone] of [['zrealizowana','zrealizowana'],['zaległa','zalegla'],['zwrot zaległy','zalegla']] as const){
 h.slots=[];h.cursor=0;
 const ns=nodes(ItemScreenView({itemId:'item',pinCount:0,backHref:'/back',editHref:'/edit',screen:{name:'Invented',kind:'wydatek',kindLabel:'wydatek · plan 2027',category:'Invented category',categoryGroup:'dom',chips:[{text,tone}],progress:null,payments:[],refunds:[],pieces:[]}}));
 expect(ns.filter(n=>n.props['data-item-status']).map(n=>n.props.children)).toEqual([text]);
 }
});

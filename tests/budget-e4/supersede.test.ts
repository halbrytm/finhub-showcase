/** #197 (Codex A4-2): „Ponów” and reconnect never replay a write a later one superseded (Q1–Q4 of
 * `.ai/review/codex-a4-2-impl.md`). Real component, the same hook-state driver as `interactions.test.ts`;
 * every send is a mock that fails, succeeds or is held on demand. Invented values only. */
import {beforeEach,afterEach,expect,it,vi} from 'vitest';
import {createElement,type ReactElement,type ReactNode} from 'react';
import {data,item} from './fixtures';
import type {PlanGridData} from '../../src/lib/budget/plan-grid';
const h=vi.hoisted(()=>({slots:[] as unknown[],cursor:0,effects:[] as (()=>void)[],save:vi.fn(),amount:vi.fn(),refund:vi.fn(),item:vi.fn(),mode:vi.fn(),refunded:vi.fn(),settings:vi.fn(),track:vi.fn()}));
vi.mock('react',async original=>({...await original<typeof import('react')>(),
 useMemo:(f:()=>unknown)=>f(),useCallback:(f:unknown)=>f,
 useState:(initial:unknown)=>{const n=h.cursor++;if(!(n in h.slots))h.slots[n]=typeof initial==='function'?initial():initial;return[h.slots[n],(v:unknown)=>{h.slots[n]=typeof v==='function'?v(h.slots[n]):v;}];},
 useRef:(initial:unknown)=>{const n=h.cursor++;return h.slots[n]??=({current:initial});},
 useEffect:(effect:()=>void|(()=>void),deps:unknown[])=>{const n=h.cursor++;const old=h.slots[n] as {deps:unknown[];clean?:()=>void}|undefined;if(!old||deps.some((d,i)=>d!==old.deps[i])){h.effects.push(()=>{old?.clean?.();h.slots[n]={deps,clean:effect()};});}},
 useSyncExternalStore:(_subscribe:unknown,read:()=>unknown)=>read(),
}));
vi.mock('@/lib/supabase/server',()=>({createClient:()=>{throw Error('not used');}}));
vi.mock('@/components/navigation-provider',()=>({useNavigate:()=>({push:vi.fn()})}));
vi.mock('@/components/nav-link',()=>({default:'a'}));
vi.mock('@/app/(app)/oszczednosci/motion',()=>({useReorderSlide:()=>{}}));
vi.mock('@/app/(app)/budzet/actions',()=>({saveLineAmount:h.amount,saveLineRefund:h.refund,saveItem:h.item,switchLineMode:h.mode,setLineRefunded:h.refunded,setLineRefundSettings:h.settings}));
vi.mock('@/lib/usage/actions',()=>({notePointerAction:()=>{},trackAction:h.track,useUsageError:()=>{}}));
vi.mock('../../src/app/(plan)/plan/[rok]/actions',()=>({saveLineMonths:h.save}));
const {PlanGridScreen}=await import(process.env.FINHUB_E4_COMPONENT??'../../src/app/(plan)/plan/[rok]/plan-grid.tsx');
type N=ReactElement<Record<string,unknown>>;
type Fn={name:string;props:Record<string,unknown>};
let d:PlanGridData,nodes:N[],fns:Fn[],win:EventTarget&{localStorage:Storage;setTimeout:typeof setTimeout;clearTimeout:typeof clearTimeout};
// The panels are recorded, not drawn: their handlers are what is under test, not their markup.
const STOP=new Set(['LinePanel','ItemPanel','RefillDialog']);
function expand(tree:ReactNode):N[]{if(Array.isArray(tree))return tree.flatMap(expand);if(!tree||typeof tree!=='object'||!('props'in tree))return[];const n=tree as N;if(typeof n.type==='function'){const name=(n.type as {name:string}).name;fns.push({name,props:n.props});if(STOP.has(name))return[];return expand((n.type as (p:Record<string,unknown>)=>ReactNode)(n.props));}return[n,...expand(n.props.children as ReactNode)];}
function render(){h.cursor=0;fns=[];const t=PlanGridScreen({data:d});nodes=expand(t);h.effects.splice(0).forEach(f=>f());return nodes;}
function find(predicate:(n:N)=>boolean){const n=nodes.find(predicate);expect(n,'required rendered node').toBeDefined();return n!;}
const fn=(name:string)=>{const f=fns.find(x=>x.name===name);expect(f,`rendered ${name}`).toBeDefined();return f!.props;};
const cell=(row='line:food',month=1)=>find(n=>n.props['data-row']===row&&n.props['data-month']===month);
function call(n:N,key:string,event:unknown={}){(n.props[key] as (e:unknown)=>void)(event);render();}
function textOf(n:ReactNode):string {if(Array.isArray(n))return n.map(textOf).join('');if(typeof n==='string'||typeof n==='number')return String(n);return n&&typeof n==='object'&&'props'in n?textOf((n as N).props.children as ReactNode):'';}
async function settle(){for(let i=0;i<40;i++)await Promise.resolve();render();}
function select(row='line:food',month=1){call(cell(row,month),'onPointerDown',{pointerType:'mouse'});}
function type(row:string,month:number,value:string){call(cell(row,month),'onDoubleClick');let input=find(n=>n.type==='input');call(input,'onChange',{target:{value}});input=find(n=>n.type==='input');call(input,'onKeyDown',{key:'Enter',nativeEvent:{isComposing:false},preventDefault(){}});}
function drag(row:string,from:number,to:number){select(row,from);const handle=()=>expand(cell(row,from).props.children as ReactNode).find(n=>typeof n.props.onPointerMove==='function')!;call(handle(),'onPointerDown',{button:0,pointerId:1,preventDefault(){},stopPropagation(){},currentTarget:{setPointerCapture(){}}});vi.stubGlobal('document',{...noFloor,elementFromPoint:()=>({closest:()=>({dataset:{row,month:String(to)}})})});call(handle(),'onPointerMove',{clientX:1,clientY:1});call(handle(),'onPointerUp',{});}
function undoKey(){const e=new Event('keydown');Object.assign(e,{key:'z',ctrlKey:true,metaKey:false,shiftKey:false});win.dispatchEvent(e);render();}
const alert=()=>nodes.find(n=>n.props.role==='alert');
const ponow=()=>find(n=>n.type==='button'&&textOf(n)==='Ponów');
const marked=(row:string,month:number)=>expand(cell(row,month).props.children as ReactNode).some(n=>String(n.props.className).includes('bg-alarm'));
const online=async()=>{win.dispatchEvent(new Event('online'));await settle();};
/** A held send: resolves with `result` when released. */
function hold(mock:ReturnType<typeof vi.fn>,result:unknown={ok:true}){let release!:()=>void;mock.mockImplementationOnce(()=>new Promise(r=>{release=()=>r(result);}));return ()=>release();}
const fail={ok:false,reason:'save-failed'};
/** Standard wave B, B3 ruling (toasts stand 10 px above the topmost bottom bar): the Toast primitive now measures
 * `[data-toast-floor]` and the tab bar through `document` when a toast shows. This driver has no DOM, so the page
 * it stands on has neither: the toast keeps its default place. Nothing the tests below assert depends on it. */
const noFloor={querySelectorAll:()=>[],querySelector:()=>null};
beforeEach(()=>{vi.useFakeTimers();vi.clearAllMocks();for(const m of [h.save,h.amount,h.refund,h.item,h.mode,h.refunded,h.settings])m.mockReset();h.slots=[];h.cursor=0;h.effects=[];d=data();const storage=new Map<string,string>();win=Object.assign(new EventTarget(),{localStorage:{getItem:(k:string)=>storage.get(k)??null,setItem:(k:string,v:string)=>{storage.set(k,v);},length:0,clear:()=>storage.clear(),key:()=>null,removeItem:(k:string)=>{storage.delete(k);}} as Storage,setTimeout,clearTimeout});vi.stubGlobal('React',{createElement});vi.stubGlobal('window',win);vi.stubGlobal('document',noFloor);vi.stubGlobal('navigator',{onLine:true});for(const m of [h.save,h.amount,h.refund,h.item,h.mode,h.refunded,h.settings])m.mockResolvedValue({ok:true});render();});
afterEach(()=>{for(const s of h.slots)(s as {clean?:()=>void}|null)?.clean?.();vi.useRealTimers();vi.unstubAllGlobals();});

// ---- Q1/Q2: a superseded cell write is never sent again ----
it('Q1 failed cell edit, newer edit of the same cell succeeds: no toast, no mark, „Ponów” gone, online sends nothing old',async()=>{
 h.amount.mockResolvedValueOnce(fail);type('line:food',3,'111');await settle();
 expect(alert(),'first edit failed: toast').toBeDefined();expect(marked('line:food',3)).toBe(true);
 type('line:food',3,'222');await settle();
 expect(h.amount).toHaveBeenCalledTimes(2);expect(h.amount.mock.lastCall![0]).toEqual({lineId:'food-line',month:3,amountMinor:22200});
 expect(alert(),'nothing left to retry: no failed toast').toBeUndefined();expect(marked('line:food',3)).toBe(false);
 expect(textOf(cell('line:food',3))).toContain('222');
 await online();await online();expect(h.amount).toHaveBeenCalledTimes(2);
});
it('Q1 newer edit of the same cell made while the older is in flight: the older fails afterwards and is dropped, not kept',async()=>{
 let release!:(v:unknown)=>void;h.amount.mockImplementationOnce(()=>new Promise(r=>{release=r;}));
 type('line:food',3,'111');await settle();type('line:food',3,'222');await settle();
 expect(h.amount,'second waits behind the first (one entity)').toHaveBeenCalledTimes(1);
 release(fail);await settle();
 expect(h.amount).toHaveBeenCalledTimes(2);expect(h.amount.mock.lastCall![0].amountMinor).toBe(22200);
 expect(alert()).toBeUndefined();expect(marked('line:food',3)).toBe(false);
 await online();expect(h.amount).toHaveBeenCalledTimes(2);
});
it('Q1 newer edit of the same cell that also fails: „Ponów” sends only the newer value',async()=>{
 h.amount.mockResolvedValueOnce(fail).mockResolvedValueOnce(fail);
 type('line:food',3,'111');await settle();type('line:food',3,'222');await settle();
 expect(alert()).toBeDefined();call(ponow(),'onClick');await settle();
 expect(h.amount).toHaveBeenCalledTimes(3);expect(h.amount.mock.lastCall![0].amountMinor).toBe(22200);
 expect(h.amount.mock.calls.filter(c=>c[0].amountMinor===11100)).toHaveLength(1);
});
it('Q1 offline: two waiting edits of one cell, reconnect sends only the newer',async()=>{
 vi.stubGlobal('navigator',{onLine:false});type('line:food',3,'111');await settle();type('line:food',3,'222');await settle();
 expect(h.amount).not.toHaveBeenCalled();vi.stubGlobal('navigator',{onLine:true});await online();await online();
 expect(h.amount).toHaveBeenCalledExactlyOnceWith({lineId:'food-line',month:3,amountMinor:22200});
});

it('Q1/Q2 a „Ponów” handler drawn before the newer edit (same tick, stale closure) still sends nothing old',async()=>{
 h.amount.mockResolvedValueOnce(fail);type('line:food',3,'111');await settle();
 const stale=ponow().props.onClick as ()=>void;
 type('line:food',3,'222');stale();await settle();
 expect(h.amount.mock.calls.map(c=>c[0].amountMinor)).toEqual([11100,22200]);
});
it('Q1 a failed cell edit, then a mode switch whose W4 the member confirms overwrites that month: the old edit is not replayed',async()=>{
 h.amount.mockResolvedValueOnce(fail);type('line:food',3,'111');await settle();
 const actions=fns.find(f=>f.props.actions)!.props.actions as {openLine:(id:string)=>void};actions.openLine('food');render();
 const panel=fn('LinePanel') as {onMode:(l:unknown,r:unknown,m:string)=>void;lines:{lineId:string}[];records:{id:string}[]};
 panel.onMode(panel.lines.find(l=>l.lineId==='food-line'),panel.records.find(r=>r.id==='food-line'),'last_year');render();
 // W4 names the failed month (the screen's rows carry it hand-edited): the member confirms overwriting it.
 const dialog=fn('RefillDialog') as {dialog:{count:number;months:number[]};onConfirm:(d:unknown)=>void};
 expect(dialog.dialog.months).toEqual([3]);
 // The database never had month 3 hand-edited: it counts 0, the screen sends again with 0 by itself.
 h.mode.mockResolvedValueOnce({ok:false,reason:'overwrites-changed',overwrites:0,months:[]}).mockResolvedValueOnce({ok:true});
 dialog.onConfirm(dialog.dialog);render();await settle();
 expect(h.mode.mock.calls.map(c=>c[0].confirmedOverwrites)).toEqual([1,0]);
 await online();if(alert()!==undefined){call(ponow(),'onClick');await settle();}
 expect(h.amount.mock.calls.map(c=>c[0].amountMinor),'the confirmed re-prefill of all 12 months replaced month 3').toEqual([11100]);
});

// ---- Q3: an untouched target is retried as before ----
it('Q3 failed month 3, successful month 5 of the same line: „Ponów” sends month 3; the mark stays on 3 only',async()=>{
 h.amount.mockResolvedValueOnce(fail);type('line:food',3,'111');await settle();type('line:food',5,'555');await settle();
 expect(alert()).toBeDefined();expect(marked('line:food',3)).toBe(true);expect(marked('line:food',5)).toBe(false);
 call(ponow(),'onClick');await settle();
 expect(h.amount).toHaveBeenCalledTimes(3);expect(h.amount.mock.lastCall![0]).toEqual({lineId:'food-line',month:3,amountMinor:11100});
 expect(alert()).toBeUndefined();
});
it('Q3 a failed amount is not superseded by a refund of the same month (another field), nor by another line',async()=>{
 h.amount.mockResolvedValueOnce(fail);type('line:health',3,'111');await settle();
 type('refund:health',3,'77');await settle();type('line:food',3,'999');await settle();
 expect(alert()).toBeDefined();call(ponow(),'onClick');await settle();
 expect(h.amount.mock.lastCall![0]).toEqual({lineId:'health-line',month:3,amountMinor:11100});
});

// ---- Multi-month writes: only the uncovered months go again ----
it('Q1 a failed drag partly superseded by a typed cell: retry sends only the uncovered months, marks only those',async()=>{
 h.save.mockResolvedValueOnce(fail);drag('line:food',3,6);await settle();
 expect(h.save.mock.calls[0]![0].amounts.map((m:{month:number})=>m.month)).toEqual([4,5,6]);
 type('line:food',5,'17');await settle();
 expect([4,5,6].map(m=>marked('line:food',m))).toEqual([true,false,true]);
 call(ponow(),'onClick');await settle();
 expect(h.save).toHaveBeenCalledTimes(2);const retried=h.save.mock.lastCall![0];
 expect(retried.amounts.map((m:{month:number})=>m.month)).toEqual([4,6]);expect(retried.refunds).toEqual([]);
 expect(textOf(cell('line:food',5))).toContain('17');
});
it('Q1 a failed drag fully covered by a later drag: nothing old sent',async()=>{
 h.save.mockResolvedValueOnce(fail);drag('line:food',3,5);await settle();drag('line:food',2,6);await settle();
 expect(alert()).toBeUndefined();await online();expect(h.save).toHaveBeenCalledTimes(2);
});
it('Q1 a failed undo of a drag, partly superseded: retry sends only the uncovered months with the restored flags',async()=>{
 drag('line:food',3,6);await settle();expect(h.save).toHaveBeenCalledTimes(1);
 h.save.mockResolvedValueOnce(fail);undoKey();await settle();
 expect(h.save.mock.calls[1]![0].amounts.map((m:{month:number;edited:boolean})=>[m.month,m.edited])).toEqual([[4,false],[5,false],[6,false]]);
 type('line:food',4,'9');await settle();
 call(ponow(),'onClick');await settle();
 const retried=h.save.mock.lastCall![0];expect(retried.amounts.map((m:{month:number;edited:boolean;amountMinor:number})=>[m.month,m.edited,m.amountMinor])).toEqual([[5,false,300000],[6,false,300000]]);
});
it('Q1 a failed undo of a typed cell is superseded by typing the cell again',async()=>{
 type('line:food',3,'50');await settle();h.save.mockResolvedValueOnce(fail);undoKey();await settle();expect(alert()).toBeDefined();
 type('line:food',3,'60');await settle();expect(alert()).toBeUndefined();await online();
 expect(h.save).toHaveBeenCalledTimes(1);expect(h.amount.mock.lastCall![0].amountMinor).toBe(6000);
});

// ---- Refunds ----
it('Q1 refunds: failed refund cell, newer refund of the same cell succeeds: nothing old sent',async()=>{
 h.refund.mockResolvedValueOnce(fail);type('refund:health',3,'11');await settle();expect(marked('refund:health',3)).toBe(true);
 type('refund:health',3,'22');await settle();expect(alert()).toBeUndefined();await online();
 expect(h.refund).toHaveBeenCalledTimes(2);expect(h.refund.mock.lastCall![0]).toEqual({lineId:'health-line',month:3,refundMinor:2200});
});
it('Q1 refunds: failed refund drag partly superseded by a typed refund: retry sends only the uncovered refund months',async()=>{
 h.save.mockResolvedValueOnce(fail);drag('refund:health',3,6);await settle();type('refund:health',6,'5');await settle();
 call(ponow(),'onClick');await settle();const retried=h.save.mock.lastCall![0];
 expect(retried.refunds.map((m:{month:number})=>m.month)).toEqual([4,5]);expect(retried.amounts).toEqual([]);
});
it('Q1 refunds: a failed refund cell is superseded when the refund is then turned off (the off write zeroes every refund)',async()=>{
 h.refund.mockResolvedValueOnce(fail);type('refund:health',3,'11');await settle();
 const actions=fns.find(f=>f.props.actions)!.props.actions as {openLine:(id:string)=>void};actions.openLine('health');render();
 const panel=fn('LinePanel') as {onRefundedOff:(l:unknown)=>void;lines:{lineId:string}[]};
 panel.onRefundedOff(panel.lines.find(l=>l.lineId==='health-line'));render();await settle();
 expect(h.refunded).toHaveBeenCalledExactlyOnceWith({lineId:'health-line',refunded:false});
 // The off write set refund 3 (to 0) after the failed one: replaying 11 zł would write a refund on a line without one.
 await online();
 expect(h.refund.mock.calls.map(c=>c[0].refundMinor),'the 11 zł refund must not be sent again after refund off').toEqual([1100]);
 expect(alert(),'nothing left that will be sent').toBeUndefined();
});

// ---- Item payments ----
it('Q1 items: failed payment cell, newer value of the same month succeeds: nothing old sent',async()=>{
 d.items=[item('Item',{payments:[{month:1,amountMinor:80000}]})];render();
 h.item.mockResolvedValueOnce(fail);type('item:Item',4,'111');await settle();expect(marked('item:Item',4)).toBe(true);
 type('item:Item',4,'222');await settle();expect(alert()).toBeUndefined();await online();
 expect(h.item).toHaveBeenCalledTimes(2);expect(h.item.mock.lastCall![0].payments).toEqual([{month:1,amountMinor:80000},{month:4,amountMinor:22200}]);
});
it('Q3 items: failed month 2, successful month 4: retry sends month 2 on top of month 4, not over it',async()=>{
 d.items=[item('Item',{payments:[{month:1,amountMinor:80000}]})];render();
 h.item.mockResolvedValueOnce(fail);type('item:Item',2,'222');await settle();type('item:Item',4,'444');await settle();
 expect(h.item.mock.calls[1]![0].payments).toEqual([{month:1,amountMinor:80000},{month:4,amountMinor:44400}]);
 call(ponow(),'onClick');await settle();
 expect(h.item.mock.lastCall![0].payments).toEqual([{month:1,amountMinor:80000},{month:2,amountMinor:22200},{month:4,amountMinor:44400}]);
});
it('Q1 items: a failed payment drag partly superseded by a typed month: retry keeps the typed month',async()=>{
 d.items=[item('Item',{payments:[{month:1,amountMinor:80000}]})];render();
 h.item.mockResolvedValueOnce(fail);drag('item:Item',1,4);await settle();type('item:Item',3,'5');await settle();
 call(ponow(),'onClick');await settle();
 expect(h.item.mock.lastCall![0].payments).toEqual([{month:1,amountMinor:80000},{month:2,amountMinor:80000},{month:3,amountMinor:500},{month:4,amountMinor:80000}]);
});
it('Q1 items: a failed grid payment is superseded by a later W5 save of the same item',async()=>{
 d.items=[item('Item',{payments:[{month:1,amountMinor:80000}]})];render();
 h.item.mockResolvedValueOnce(fail);type('item:Item',4,'111');await settle();
 const actions=fns.find(f=>f.props.actions)!.props.actions as {openItem:(t:unknown)=>void};actions.openItem({kind:'edit',itemId:'Item'});render();
 const save=fn('ItemPanel').save as (i:unknown)=>Promise<unknown>;
 await save({id:'Item',name:'Item',kind:'wydatek',categoryId:'food',payments:[{month:1,amountMinor:80000},{month:4,amountMinor:99900}],refunds:[]});await settle();
 expect(h.item.mock.lastCall![0].payments).toContainEqual({month:4,amountMinor:99900});
 if(alert()!==undefined){call(ponow(),'onClick');await settle();}
 await online();
 expect(h.item.mock.lastCall![0].payments,'W5 saved month 4 = 999 after the grid edit: it must stay').toContainEqual({month:4,amountMinor:99900});
});

// ---- Q2: order and one write per entity in flight ----
it('Q2 retry sends failed writes in the order made and never two for one line at once',async()=>{
 let inflight=0,max=0;const tracked=(result:unknown)=>async()=>{inflight++;max=Math.max(max,inflight);await Promise.resolve();await Promise.resolve();inflight--;return result;};
 h.amount.mockImplementationOnce(tracked(fail)).mockImplementationOnce(tracked(fail)).mockImplementation(tracked({ok:true}));
 type('line:food',3,'333');type('line:food',5,'555');await settle();expect(alert()).toBeDefined();
 const retry=ponow();(retry.props.onClick as ()=>void)();(retry.props.onClick as ()=>void)();render();await online();await settle();
 expect(h.amount.mock.calls.slice(2).map(c=>c[0].month)).toEqual([3,5]);expect(max).toBe(1);
});
it('Q2 „Ponów” while a newer write of the same line is in flight: the failed one waits behind it',async()=>{
 h.amount.mockResolvedValueOnce(fail);type('line:food',3,'333');await settle();
 const release=hold(h.amount);type('line:food',5,'555');await settle();expect(h.amount).toHaveBeenCalledTimes(2);
 call(ponow(),'onClick');await settle();expect(h.amount,'month 3 must wait for month 5 in flight').toHaveBeenCalledTimes(2);
 release();await settle();expect(h.amount).toHaveBeenCalledTimes(3);expect(h.amount.mock.lastCall![0].month).toBe(3);
});

// ---- Stored: what the database holds after „Ponów” and reconnect (local Postgres; snapshot restored) ----
it('stored: failed edit then newer edit of the cell, reconnect and „Ponów”: the database holds the newer; a partly superseded drag stores only its uncovered months',async()=>{
 vi.useRealTimers();
 const {connect,realUser,snapshotPublic,dropUsers}=await import('../support/real-household');
 const {fixture,lineState}=await import('../budget-b4b2/support');const {wipe,CUR}=await import('../budget-b4b1/support');
 const {loadPlanGrid}=await import('../../src/lib/budget/plan-grid');const {performSaveLineMonths,performSaveLineAmount}=await import('../../src/lib/budget/edit');
 const sql=connect(),restore=await snapshotPublic(sql);let uid:string|undefined;
 try{await wipe(sql);const f=await fixture(sql);const user=await realUser(sql,{member:true,totp:true});uid=user.id;d=(await loadPlanGrid(user.client,CUR))!;render();
  const row=`line:${f.c}`;
  let amountFails=1,saveFails=1;
  h.amount.mockImplementation(async input=>amountFails-->0?{ok:false,reason:'save-failed'}:performSaveLineAmount(user.client,input));
  h.save.mockImplementation(async input=>saveFails-->0?{ok:false,reason:'save-failed'}:performSaveLineMonths(user.client,input));
  const flush=async()=>{for(let i=0;i<20;i++){await new Promise(r=>setTimeout(r,5));await settle();}};
  type(row,3,'111');await flush();type(row,3,'222');await flush();
  win.dispatchEvent(new Event('online'));await flush();if(alert()!==undefined){call(ponow(),'onClick');await flush();}
  expect((await lineState(sql,f.line))!.months[2]).toMatchObject({amountMinor:22200,edited:true});
  drag(row,9,12);await flush();type(row,11,'17');await flush();
  expect(alert(),'drag months 10 and 12 still to send').toBeDefined();call(ponow(),'onClick');await flush();
  expect((await lineState(sql,f.line))!.months.slice(8,12).map(m=>m.amountMinor)).toEqual([909,909,1700,909]);
  expect(h.save.mock.lastCall![0].amounts.map((m:{month:number})=>m.month)).toEqual([10,12]);
 }finally{await restore();if(uid)await dropUsers(sql,[uid]);await sql.end();}
},30000);

// ---- Refusals (E5) unchanged; the accepted choices ----
it('refusal unchanged: a refused mode switch is dropped, said in the panel, never retried',async()=>{
 h.mode.mockResolvedValueOnce({ok:false,reason:'no-complete-months'});
 const actions=fns.find(f=>f.props.actions)!.props.actions as {openLine:(id:string)=>void};actions.openLine('food');render();
 const panel=fn('LinePanel') as {onMode:(l:unknown,r:unknown,m:string)=>void;lines:{lineId:string}[];records:{id:string}[]};
 panel.onMode(panel.lines.find(l=>l.lineId==='food-line'),panel.records.find(r=>r.id==='food-line'),'last_year');await settle();
 expect(h.mode).toHaveBeenCalledTimes(1);expect(alert()).toBeUndefined();expect(fn('LinePanel').refusal).toEqual(expect.any(String));
 await online();expect(h.mode).toHaveBeenCalledTimes(1);
});
it('accepted: a failed mode switch is not superseded by a later cell edit of that line; retry sends it',async()=>{
 h.mode.mockResolvedValueOnce(fail);
 const actions=fns.find(f=>f.props.actions)!.props.actions as {openLine:(id:string)=>void};actions.openLine('food');render();
 const panel=fn('LinePanel') as {onMode:(l:unknown,r:unknown,m:string)=>void;lines:{lineId:string}[];records:{id:string}[]};
 panel.onMode(panel.lines.find(l=>l.lineId==='food-line'),panel.records.find(r=>r.id==='food-line'),'last_year');await settle();
 expect(alert()).toBeDefined();type('line:food',3,'5');await settle();
 call(ponow(),'onClick');await settle();expect(h.mode).toHaveBeenCalledTimes(2);
});
it('accepted: a failed refund setting is superseded by a later one even when the later one is refused',async()=>{
 h.settings.mockResolvedValueOnce(fail).mockResolvedValueOnce({ok:false,reason:'invalid'});
 const actions=fns.find(f=>f.props.actions)!.props.actions as {openLine:(id:string)=>void};actions.openLine('health');render();
 let panel=fn('LinePanel') as {onRefundSettings:(l:unknown,p:number,n:number)=>void;lines:{lineId:string}[]};
 panel.onRefundSettings(panel.lines.find(l=>l.lineId==='health-line'),50,1);await settle();expect(alert()).toBeDefined();
 panel=fn('LinePanel') as typeof panel;panel.onRefundSettings(panel.lines.find(l=>l.lineId==='health-line'),60,1);await settle();
 expect(alert()).toBeUndefined();await online();expect(h.settings).toHaveBeenCalledTimes(2);
});

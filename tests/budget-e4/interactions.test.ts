/** Event-handler tests: real component, hook state driver; no DOM/layout claims (those are Playwright). */
import {beforeEach,afterEach,expect,it,vi} from 'vitest';
import {createElement,type ReactElement,type ReactNode} from 'react';
import {data,item} from './fixtures';
import type {PlanGridData} from '../../src/lib/budget/plan-grid';
const h=vi.hoisted(()=>({slots:[] as unknown[],cursor:0,effects:[] as (()=>void)[],save:vi.fn(),amount:vi.fn(),refund:vi.fn(),item:vi.fn(),track:vi.fn()}));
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
vi.mock('@/app/(app)/budzet/actions',()=>({saveLineAmount:h.amount,saveLineRefund:h.refund,saveItem:h.item}));
vi.mock('@/lib/usage/actions',()=>({notePointerAction:()=>{},trackAction:h.track,useUsageError:()=>{}}));
vi.mock('../../src/app/(plan)/plan/[rok]/actions',()=>({saveLineMonths:h.save}));
const {PlanGridScreen}=await import(process.env.FINHUB_E4_COMPONENT??'../../src/app/(plan)/plan/[rok]/plan-grid.tsx');
type N=ReactElement<Record<string,unknown>>;
let d:PlanGridData,nodes:N[],win:EventTarget&{localStorage:Storage;setTimeout:typeof setTimeout;clearTimeout:typeof clearTimeout};
function expand(tree:ReactNode):N[]{if(Array.isArray(tree))return tree.flatMap(expand);if(!tree||typeof tree!=='object'||!('props'in tree))return[];const n=tree as N;if(typeof n.type==='function')return expand((n.type as (p:Record<string,unknown>)=>ReactNode)(n.props));return[n,...expand(n.props.children as ReactNode)];}
function render(){h.cursor=0;const t=PlanGridScreen({data:d});nodes=expand(t);h.effects.splice(0).forEach(f=>f());return nodes;}
function find(predicate:(n:N)=>boolean){const n=nodes.find(predicate);expect(n,'required rendered node').toBeDefined();return n!;}
const cell=(row='line:food',month=1)=>find(n=>n.props['data-row']===row&&n.props['data-month']===month);
function call(n:N,key:string,event:unknown={}){(n.props[key] as (e:unknown)=>void)(event);render();}
function textOf(n:ReactNode):string {if(Array.isArray(n))return n.map(textOf).join('');if(typeof n==='string'||typeof n==='number')return String(n);return n&&typeof n==='object'&&'props'in n?textOf((n as N).props.children as ReactNode):'';}
async function settle(){for(let i=0;i<30;i++)await Promise.resolve();render();}
function select(row='line:food',month=1){call(cell(row,month),'onPointerDown',{pointerType:'mouse'});}
function type(row:string,month:number,value:string){call(cell(row,month),'onDoubleClick');let input=find(n=>n.type==='input');call(input,'onChange',{target:{value}});input=find(n=>n.type==='input');call(input,'onKeyDown',{key:'Enter',nativeEvent:{isComposing:false},preventDefault(){}});}
function drag(row:string,from:number,to:number){select(row,from);const handle=()=>expand(cell(row,from).props.children as ReactNode).find(n=>typeof n.props.onPointerMove==='function')!;call(handle(),'onPointerDown',{button:0,pointerId:1,preventDefault(){},stopPropagation(){},currentTarget:{setPointerCapture(){}}});vi.stubGlobal('document',{...noFloor,elementFromPoint:()=>({closest:()=>({dataset:{row,month:String(to)}})})});call(handle(),'onPointerMove',{clientX:1,clientY:1});call(handle(),'onPointerUp',{});}
function key(redo=false,meta=false){const e=new Event('keydown');Object.assign(e,{key:'z',ctrlKey:!meta,metaKey:meta,shiftKey:redo});win.dispatchEvent(e);render();}
/** Standard wave B, B3 ruling (toasts stand 10 px above the topmost bottom bar): the Toast primitive now measures
 * `[data-toast-floor]` and the tab bar through `document` when a toast shows. This driver has no DOM, so the page
 * it stands on has neither: the toast keeps its default place. Nothing the tests below assert depends on it. */
const noFloor={querySelectorAll:()=>[],querySelector:()=>null};
beforeEach(()=>{vi.useFakeTimers();vi.clearAllMocks();h.slots=[];h.cursor=0;h.effects=[];d=data();const storage=new Map<string,string>();win=Object.assign(new EventTarget(),{localStorage:{getItem:(k:string)=>storage.get(k)??null,setItem:(k:string,v:string)=>{storage.set(k,v);},length:0,clear:()=>storage.clear(),key:()=>null,removeItem:(k:string)=>{storage.delete(k);}} as Storage,setTimeout,clearTimeout});vi.stubGlobal('React',{createElement});vi.stubGlobal('window',win);vi.stubGlobal('document',noFloor);vi.stubGlobal('navigator',{onLine:true});h.save.mockResolvedValue({ok:true});h.amount.mockResolvedValue({ok:true});h.refund.mockResolvedValue({ok:true});h.item.mockResolvedValue({ok:true});render();});
afterEach(()=>{for(const s of h.slots)(s as {clean?:()=>void}|null)?.clean?.();vi.useRealTimers();vi.unstubAllGlobals();});
it.each([false,true])('AC57a committed row reorders by year total and selected cell follows; one typed cell undo/redo; meta=%s',async meta=>{
 type('line:health',3,'50000');await settle();expect(h.amount).toHaveBeenCalledWith({lineId:'health-line',month:3,amountMinor:5000000});
 const positions=nodes.filter(n=>n.props['data-position']).map(n=>n.props['data-position']);expect(positions.slice(0,2)).toEqual(['health','food']);expect(cell('line:health',3).props['data-selected']).toBe('');
 key(false,meta);await settle();expect(h.save).toHaveBeenLastCalledWith({lineId:'health-line',amounts:[{month:3,amountMinor:40000,edited:false}],refunds:[]});key(true,meta);await settle();expect(h.amount).toHaveBeenCalledTimes(2);
});
it.each(['line:food','refund:health'])('AC57b %s drag covers each month, one step restores all flags; toast 5s, redo, exact usage bucket',async row=>{
 drag(row,3,6);await settle();expect(h.save).toHaveBeenCalledTimes(1);expect(h.save.mock.calls[0]![0][row.startsWith('refund')?'refunds':'amounts']).toHaveLength(3);
 expect(h.track).toHaveBeenCalledExactlyOnceWith('budget_grid_filled',{months:'2-5'});
 expect(find(n=>n.props.role==='status')).toBeDefined();expect(textOf(find(n=>n.props.role==='status'))).toContain('3 miesięcy (kwi–cze)');
 call(find(n=>n.type==='button'&&textOf(n)==='Cofnij'),'onClick');await settle();const payload=h.save.mock.lastCall![0];expect((row.startsWith('refund')?payload.refunds:payload.amounts).every((m:Record<string,unknown>)=>(m.edited??m.refundEdited)===false)).toBe(true);
 key(true);await settle();expect(h.save).toHaveBeenCalledTimes(3);
 drag(row,3,6);await settle();await vi.advanceTimersByTimeAsync(5001);render();expect(nodes.some(n=>n.props.role==='status')).toBe(false);
});
it('AC57b no moved handle fills nothing and emits no event; leftward drag supported',async()=>{drag('line:food',3,3);await settle();expect(h.save).not.toHaveBeenCalled();expect(h.track).not.toHaveBeenCalled();drag('line:food',4,1);await settle();expect(h.save.mock.lastCall![0].amounts.map((m:{month:number})=>m.month)).toEqual([1,2,3]);});
it('item payment drag and undo are a single item write each; mixed/suggestions/totals cannot edit',async()=>{
 d.items=[item('Item',{payments:[{month:1,amountMinor:80000}],refunds:[{month:3,amountMinor:10000}]}),item('Mixed',{payments:[{month:1,amountMinor:320000}],refunds:[{month:1,amountMinor:100000}]}),item('Suggestion',{suggestion:true})];render();
 for(const row of ['item:Mixed','item:Suggestion'])expect(cell(row).props.onPointerDown).toBeUndefined();expect(textOf(cell('item:Mixed'))).toBe('−2 200');expect(cell('item:Mixed').props.title).toBe('płatność −3 200 · zwrot +1 000');
 drag('item:Item',1,4);await settle();expect(h.item.mock.lastCall![0].payments).toEqual([{month:1,amountMinor:80000},{month:2,amountMinor:80000},{month:4,amountMinor:80000}]);key();await settle();expect(h.item.mock.lastCall![0].payments).toEqual([{month:1,amountMinor:80000}]);
 expect(nodes.filter(n=>n.props['data-row']===undefined&&n.props['data-col']).every(n=>n.props.onPointerDown===undefined)).toBe(true);
});
it('writes to one line serialize two quick drags plus a typed edit, last state is 17 zł',async()=>{
 let release!:()=>void;h.save.mockImplementationOnce(()=>new Promise(resolve=>{release=()=>resolve({ok:true});}));drag('line:food',1,3);await settle();drag('line:food',1,4);type('line:food',4,'17');await settle();expect(h.save).toHaveBeenCalledTimes(1);expect(h.amount).not.toHaveBeenCalled();release();await settle();expect(h.save).toHaveBeenCalledTimes(2);expect(h.amount).toHaveBeenCalledExactlyOnceWith({lineId:'food-line',month:4,amountMinor:1700});expect(textOf(cell('line:food',4))).toContain('17');
});
it('failed save retains typed amount, marks cell, Ponów retries; offline writes wait and reconnect once',async()=>{
 h.amount.mockResolvedValueOnce({ok:false});type('line:food',1,'123');await settle();expect(textOf(cell())).toContain('123');expect(textOf(find(n=>n.props.role==='alert'))).toContain('Ponów');expect(expand(cell().props.children as ReactNode).some(n=>String(n.props.className).includes('bg-alarm'))).toBe(true);
 call(find(n=>n.type==='button'&&textOf(n)==='Ponów'),'onClick');await settle();expect(h.amount).toHaveBeenCalledTimes(2);expect(nodes.some(n=>n.props.role==='alert')).toBe(false);
 vi.stubGlobal('navigator',{onLine:false});type('line:food',2,'456');await settle();expect(h.amount).toHaveBeenCalledTimes(2);vi.stubGlobal('navigator',{onLine:true});win.dispatchEvent(new Event('online'));await settle();win.dispatchEvent(new Event('online'));await settle();expect(h.amount).toHaveBeenCalledTimes(3);expect(h.amount.mock.lastCall![0].amountMinor).toBe(45600);
});
it('AC58 rendered cumulative year is dash; W1d outside names collapsed initially and income own block',()=>{
 d.items=[item('Premia',{kind:'wplyw',payments:[{month:4,amountMinor:500000}]})];render();expect(nodes.some(n=>textOf(n)==='WPŁYWY · POZYCJE')).toBe(true);const group=find(n=>n.type==='button'&&textOf(n).startsWith('POZA PLANEM'));expect(group.props['aria-expanded']).toBe(false);call(group,'onClick');const outside=find(n=>n.props.role==='row'&&textOf(n)==='Firmowe');expect(expand(outside.props.children as ReactNode).filter(n=>n.props['data-col']).every(n=>textOf(n)==='')).toBe(true);const cumulative=find(n=>String(n.props.className).includes('h-[38px]')&&textOf(n).startsWith('Narastająco'));expect(textOf(expand(cumulative.props.children as ReactNode).find(n=>n.props['data-col']==='rok'))).toBe('—');
});
it('toast backward compatibility: failed without retry still no button, success uses status/Cofnij',async()=>{/* A.2: UndoToast became the standard Toast's card (2026-11-09). */const {ToastCard}=await import('../../src/components/standard/toast');const props={id:1,message:'Invented',onUndo:()=>{}};const card=(phase:string)=>ToastCard({toast:{...props,phase} as never,on:true});expect(expand(card('failed')).some(n=>n.type==='button')).toBe(false);const success=expand(card('idle'));expect(success.some(n=>n.props.role==='status')).toBe(true);expect(success.some(n=>textOf(n)==='Cofnij')).toBe(true);});
it('W1c remembers Drobne expansion in device storage, renders all members with reference totals only',()=>{
 d.categories.push({id:'small',name:'Prezenty',active:true,colorGroup:'neutral'});d.sides.push(['small','wydatki']);d.members=['small'];d.memberTotals=[['small',124000]];d.lines.push({id:'d',kind:'drobne',categoryId:null,mode:'average',refund:null,months:Array.from({length:12},()=>({amountMinor:60000,refundMinor:0,edited:false,refundEdited:false}))});render();
 call(find(n=>n.props['data-track']==='plan-drobne'),'onClick');expect(win.localStorage.getItem('finhub-plan-drobne-rozwiniete')).toBe('1');expect(find(n=>n.props['aria-label']==='Zwiń Drobne wydatki')).toBeDefined();render();expect(nodes.some(n=>n.props.role==='row'&&textOf(n)==='Prezenty2026: −1 240')).toBe(true);
});
it('phone tap starts decimal numeric editor immediately, not selection-only',()=>{call(cell(),'onPointerDown',{pointerType:'touch'});expect(find(n=>n.type==='input').props.inputMode).toBe('decimal');});
it('real persisted concurrency: two quick drags and typed edit during pending drag store 17 zł last, without lost months',async()=>{
 vi.useRealTimers();
 const {connect,realUser,snapshotPublic,dropUsers}=await import('../support/real-household');
 const {fixture,lineState}=await import('../budget-b4b2/support');const {wipe,CUR}=await import('../budget-b4b1/support');
 const {loadPlanGrid}=await import('../../src/lib/budget/plan-grid');const {performSaveLineMonths,performSaveLineAmount}=await import('../../src/lib/budget/edit');
 const sql=connect(),restore=await snapshotPublic(sql);let uid:string|undefined;
 try{await wipe(sql);const f=await fixture(sql);const user=await realUser(sql,{member:true,totp:true});uid=user.id;d=(await loadPlanGrid(user.client,CUR))!;render();
  let release!:()=>void;let done=false;
  const pending=new Promise<void>(r=>{release=r;});let first=true;
  h.save.mockImplementation(async input=>{if(first){first=false;await pending;}return performSaveLineMonths(user.client,input);});
  h.amount.mockImplementation(async input=>{const result=await performSaveLineAmount(user.client,input);done=true;return result;});
  const row=`line:${f.c}`;drag(row,1,3);await settle();drag(row,1,4);type(row,4,'17');await settle();expect(h.save).toHaveBeenCalledTimes(1);expect(h.amount).not.toHaveBeenCalled();release();await vi.waitFor(()=>expect(done).toBe(true),{timeout:10000});
  expect((await lineState(sql,f.line))!.months.slice(0,4).map(m=>m.amountMinor)).toEqual([101,101,101,1700]);
 }finally{await restore();if(uid)await dropUsers(sql,[uid]);await sql.end();}
},30000);
it('offline reconnect sends each queued edit once even if online fires again while the send is pending',async()=>{
 vi.stubGlobal('navigator',{onLine:false});type('line:food',2,'456');await settle();expect(h.amount).not.toHaveBeenCalled();
 let release!:()=>void;h.amount.mockImplementationOnce(()=>new Promise(resolve=>{release=()=>resolve({ok:true});}));vi.stubGlobal('navigator',{onLine:true});win.dispatchEvent(new Event('online'));win.dispatchEvent(new Event('online'));await settle();expect(h.amount).toHaveBeenCalledTimes(1);release();await settle();expect(h.amount).toHaveBeenCalledTimes(1);
});

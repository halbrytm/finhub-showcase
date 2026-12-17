/** Re-derive the implementer's read-cost claim by invoking the server page with each public URL mode. */
import { beforeEach,expect,it,vi } from 'vitest';
const m=vi.hoisted(()=>({editor:vi.fn(),require:vi.fn()}));
vi.mock('@/lib/auth/session',()=>({requireMember:m.require}));
vi.mock('@/lib/supabase/server',()=>({createClient:async()=>({})}));
vi.mock('@/components/category-drawer/provider',()=>({CategoryDrawerProvider:()=>null}));
vi.mock('@/lib/transakcje/category-choices',()=>({readPickerChoices:async()=>({})}));
vi.mock('@/lib/seen/clear-on-open',()=>({clearOnOpen:async()=>{}}));
vi.mock('@/lib/budget/pin-picker',()=>({loadBudgetSection:async()=>null}));
vi.mock('@/lib/transakcje/czesci',()=>({loadCzesciEditor:m.editor}));
vi.mock('@/app/(app)/transakcje/[id]/details-screen',()=>({DetailsScreen:()=>null}));
vi.mock('@/lib/transakcje/details',()=>({openDetails:async()=>({id:'invented',details:Promise.resolve({month:'2026-11',canSplit:true,split:null,excluded:false,pair:{kind:'none'}}),choices:Promise.resolve({categories:[]}),record:Promise.resolve({})}),loadPairedHoldTarget:async()=>null}));
import Page from '../../src/app/(app)/transakcje/[id]/page';
beforeEach(()=>{vi.clearAllMocks();m.editor.mockResolvedValue({categories:[],frequent:[],budget:{}});});
it.each([{}, {edycja:'other'},{edycja:'CZESCI'}])('read mode %j does not load editor-only data',async search=>{await Page({params:Promise.resolve({id:'invented'}),searchParams:Promise.resolve(search)});expect(m.editor).not.toHaveBeenCalled();});
it('edit URL loads editor data under the member session',async()=>{await Page({params:Promise.resolve({id:'invented'}),searchParams:Promise.resolve({edycja:'czesci'})});expect(m.require).toHaveBeenCalledOnce();expect(m.editor).toHaveBeenCalledOnce();expect(m.editor.mock.calls[0]?.[3]).toEqual({year:2026,outsideTotals:false});});

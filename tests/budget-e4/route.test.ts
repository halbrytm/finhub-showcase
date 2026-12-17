import {beforeEach,expect,it,vi} from 'vitest';
import {createElement,type ReactElement,type ReactNode} from 'react';
const h=vi.hoisted(()=>({guard:vi.fn(),load:vi.fn(),client:vi.fn()}));
vi.mock('@/lib/auth/session',()=>({requireMember:h.guard}));
vi.mock('@/lib/supabase/server',()=>({createClient:h.client}));
vi.mock('@/lib/budget/plan-grid',()=>({loadPlanGrid:h.load}));
vi.mock('@/lib/usage/mount',()=>({UsageMount:'UsageMount'}));
vi.mock('@/lib/usage/person',()=>({usagePerson:()=>null}));
vi.mock('@/components/navigation-provider',()=>({NavigationProvider:'NavigationProvider'}));
vi.mock('@/components/loading-glint',()=>({LoadingGlint:'LoadingGlint'}));
vi.mock('@/components/touch-active',()=>({TouchActive:'TouchActive'}));
vi.mock('../../src/app/(plan)/plan/[rok]/plan-grid',()=>({PlanGridScreen:'PlanGridScreen'}));
vi.mock('next/navigation',()=>({notFound:()=>{throw Error('notFound');}}));
const {default:Layout}=await import('../../src/app/(plan)/layout');
const {default:Page}=await import('../../src/app/(plan)/plan/[rok]/page');
type N=ReactElement<Record<string,unknown>>;
function nodes(t:ReactNode):N[]{if(Array.isArray(t))return t.flatMap(nodes);if(!t||typeof t!=='object'||!('props'in t))return[];const n=t as N;return[n,...nodes(n.props.children as ReactNode)];}
beforeEach(()=>{vi.clearAllMocks();vi.stubGlobal('React',{createElement});h.guard.mockResolvedValue(undefined);h.load.mockResolvedValue({year:2027});});
it('plan layout mounts UsageMount and page/layout both guard before data read',async()=>{
 expect(nodes(await Layout({children:'Invented'})).some(n=>n.type==='UsageMount')).toBe(true);await Page({params:Promise.resolve({rok:'2027'})});expect(h.guard).toHaveBeenCalledTimes(2);
 h.guard.mockRejectedValue(Error('refused'));h.load.mockClear();h.client.mockClear();await expect(Layout({children:'Invented'})).rejects.toThrow('refused');await expect(Page({params:Promise.resolve({rok:'2027'})})).rejects.toThrow('refused');expect(h.load).not.toHaveBeenCalled();expect(h.client).not.toHaveBeenCalled();
});
it.each(['nope','2027x','-001','99999'])('invalid year %s never reads budget',async rok=>{await expect(Page({params:Promise.resolve({rok})})).rejects.toThrow('notFound');expect(h.load).not.toHaveBeenCalled();});
it('missing plan returns notFound rather than an empty editable grid',async()=>{h.load.mockResolvedValue(null);await expect(Page({params:Promise.resolve({rok:'2027'})})).rejects.toThrow('notFound');});

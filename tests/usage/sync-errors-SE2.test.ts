/** usage-events §2 (2026-11-06): actual Home component + actual useUsageError;
 * only React scheduling and the final transport are stand-ins. No network or database. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { OrderedBanner, SyncBanner } from '../../supabase/functions/_shared/health/syncBanner.ts';
const h = vi.hoisted(() => ({ cursor:0, slots:[] as unknown[], pending:[] as (()=>void)[], track:vi.fn() }));
vi.mock('react', async original => ({
  ...await original<typeof import('react')>(),
  useRef: (value:unknown) => h.slots[h.cursor++] ??= {current:value},
  useEffect: (effect:()=>void, deps:readonly unknown[]) => {
    const i=h.cursor++, previous=h.slots[i] as readonly unknown[] | undefined;
    if (previous && deps.length===previous.length && deps.every((d,n)=>Object.is(d,previous[n]))) return;
    h.slots[i]=deps; h.pending.push(effect);
  },
}));
vi.mock('../../src/lib/usage/client', () => ({track:h.track}));
vi.mock('../../src/components/nav-link', () => ({default:'a'}));
vi.mock('../../src/components/banner/actions', () => ({dismissBanner:vi.fn()}));
import { HomeBanners } from '../../src/components/banner/home-banners';
import { sanitize } from '../../supabase/functions/_shared/usage/sanitize.ts';
beforeEach(()=>{
  h.slots=[];h.pending=[];h.track.mockReset();
  vi.stubGlobal('window',{location:{pathname:'/'}});
  vi.stubGlobal('fetch',vi.fn(()=>{throw new Error('Network forbidden');}));
});
afterEach(()=>vi.unstubAllGlobals());
function render(banners:OrderedBanner[]) {
  h.cursor=0; HomeBanners({banners});
  // React commits after render, not during it.
  h.pending.splice(0).forEach(effect=>effect());
}
function sync(kind:'failure'|'limit',act=false,id='invented'):SyncBanner {
  // Only kind and act decide instrumentation; wording must never reach telemetry.
  return {kind,act,connectionId:id,title:'Invented private title',detail:'Invented private detail'} as SyncBanner;
}
const sent=()=>h.track.mock.calls;
it.each([false,true])('failure banner, including act=%s, sends exactly one sync_failed while shown',act=>{
  render([sync('failure',act)]);
  render([sync('failure',act)]); // fresh props, same visible error
  expect(sent()).toEqual([['error_shown',{screen:'/',kind:'sync_failed'}]]);
  expect(sanitize('error_shown',sent()[0]![1])).toEqual({screen:'/',kind:'sync_failed'});
});
it('limit sends exactly one sync_limit, not sync_stale; failure and limit can coexist',()=>{
  render([sync('limit')]); render([sync('limit')]);
  expect(sent()).toEqual([['error_shown',{screen:'/',kind:'sync_limit'}]]);
  render([sync('limit'),sync('failure',false,'other')]);
  expect(sent()).toEqual([
    ['error_shown',{screen:'/',kind:'sync_limit'}],['error_shown',{screen:'/',kind:'sync_failed'}],
  ]);
});
it.each(['stale','schedule'] as const)('%s retains sync_stale once and never emits the new kinds',kind=>{
  const b={kind,connectionId:'invented',text:'Invented private stale text'} as OrderedBanner;
  render([b]); render([{...b}]);
  expect(sent()).toEqual([['error_shown',{screen:'/',kind:'sync_stale'}]]);
});
it('empty and consent-only banners send no sync error; clearing then displaying again is a new occurrence',()=>{
  render([]);render([{kind:'consent'} as OrderedBanner]);expect(sent()).toEqual([]);
  render([sync('failure')]);render([]);render([sync('failure')]);
  expect(sent()).toEqual(Array.from({length:2},()=>['error_shown',{screen:'/',kind:'sync_failed'}]));
});
it('the catalogue accepts exactly the six approved error kinds, with no new payload fields',()=>{
  for (const kind of ['load','save','sync_stale','offline','sync_failed','sync_limit']) {
    expect(sanitize('error_shown',{screen:'/',kind,title:'Private',connection_id:'private'})).toEqual({screen:'/',kind});
  }
  for (const kind of ['failure','limit','sync_act','sync_recovered','SYNC_FAILED','']) expect(sanitize('error_shown',{kind})).toEqual({});
});

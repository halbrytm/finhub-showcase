/** #114 AC3: use the real gate, with controlled GoTrue / membership completions.
 * No database or bank is contacted; a forbidden household operation fails the test.
 */
import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const state = vi.hoisted(() => ({
  session: true, level: 'aal2', next: 'aal2', member: true,
  authError: null as null | { name: string; status: number },
  memberError: null as null | Error,
  authWait: null as null | Promise<void>, memberWait: null as null | Promise<void>,
  calls: [] as string[],
}));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({
  auth: {
    getSession: async () => ({ data: { session: state.session ? { access_token: 'invented-token' } : null } }),
    mfa: { getAuthenticatorAssuranceLevel: async () => {
      state.calls.push('auth-start'); await state.authWait; state.calls.push('auth-end');
      return { data: state.authError ? null : { currentLevel: state.level, nextLevel: state.next }, error: state.authError };
    } },
    signOut: async () => { state.calls.push('signOut'); return { error: null }; },
  },
  rpc: async (name: string) => {
    state.calls.push(name);
    if (name !== 'is_household_member') throw Error(`Forbidden write/read ${name}`);
    await state.memberWait;
    state.calls.push('member-end'); return { data: state.member, error: state.memberError };
  },
  from: (name: string) => { state.calls.push(`from:${name}`); throw Error(`Forbidden household read ${name}`); },
}) }));
vi.mock('next/navigation', () => ({
  redirect: (path: string) => { throw Error(`redirect:${path}`); },
  notFound: () => { throw Error('notFound'); },
  useRouter: vi.fn(), usePathname: vi.fn(), useSearchParams: vi.fn(),
}));
vi.mock('next/cache', () => ({ refresh: vi.fn(), revalidatePath: vi.fn() }));
const { requireMember } = await import(process.env.FINHUB_114_GATE_COPY ?? '../../src/lib/auth/session.ts');

beforeEach(() => {
  Object.assign(state, { session: true, level: 'aal2', next: 'aal2', member: true,
    authError: null, memberError: null, authWait: null, memberWait: null, calls: [] });
});
const cases = [
  ['anonymous', { session: false }, '/login'],
  ['needs code', { level: 'aal1' }, '/login/kod'],
  ['needs enrolment', { level: 'aal1', next: 'aal1' }, '/login/wlacz-kod'],
  ['aal2 outsider', { member: false }, '/brak-dostepu/wyloguj'],
  ['revoked but membership token accepted', { authError: { name: 'AuthApiError', status: 401 } }, '/login'],
] as const;
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
function deferred() { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r; }); return { promise, resolve }; }
function safeCalls() { expect(state.calls.every(c => ['is_household_member', 'member-end', 'auth-start', 'auth-end'].includes(c))).toBe(true); }

it('AC2 starts both gate questions before either completes', async () => {
  const auth = deferred(), member = deferred();
  state.authWait = auth.promise; state.memberWait = member.promise;
  const result = requireMember();
  await tick();
  expect(state.calls).toEqual(['is_household_member', 'auth-start']);
  auth.resolve(); member.resolve(); await result;
});
it('a fast membership failure cannot outrank an aal1 redirect', async () => {
  state.level = 'aal1'; state.memberError = Error('invented PostgREST failure');
  const auth = deferred(); state.authWait = auth.promise;
  const result = requireMember(); result.catch(() => {}); const checked = expect(result).rejects.toThrow('redirect:/login/kod');
  checked.catch(() => {}); await tick(); auth.resolve(); await checked;
});
it('a GoTrue 5xx throws the outage even when membership succeeds', async () => {
  state.authError = { name: 'AuthRetryableFetchError', status: 503 };
  await expect(requireMember()).rejects.toBe(state.authError);
});
it('membership outage after aal2 throws instead of signing out', async () => {
  state.memberError = Error('invented membership outage');
  await expect(requireMember()).rejects.toBe(state.memberError);
});

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]);
}
const pages = files('src/app/(app)').filter(p => p.endsWith('/page.tsx'));
const actions = [...files('src/app/(app)').filter(p => p.endsWith('/actions.ts')), 'src/components/banner/actions.ts'];
const input = { children: 'INVENTED HOUSEHOLD CONTENT', params: Promise.resolve({ id: '11111111-1111-4111-8111-111111111111' }), searchParams: Promise.resolve({}) };

for (const file of [...pages, 'src/app/(app)/layout.tsx', ...actions]) {
  describe(`AC3 ${relative('src', file)}`, () => {
    for (const [label, scenario, target] of cases) {
      it(`${label}: refuses before any household read or write`, async () => {
        Object.assign(state, scenario);
        const loaded = await import(/* @vite-ignore */ `../../${file}`);
        const functions = file.endsWith('actions.ts') ? Object.values(loaded).filter(value => typeof value === 'function') : [loaded.default];
        expect(functions.length).toBeGreaterThan(0);
        for (const fn of functions) {
          await expect((fn as (x: unknown, y: unknown) => Promise<unknown>)(input, new FormData())).rejects.toThrow(`redirect:${target}`);
          safeCalls();
        }
      });
    }
    it('GoTrue 503: throws without household work', async () => {
      state.authError = { name: 'AuthRetryableFetchError', status: 503 };
      const loaded = await import(/* @vite-ignore */ `../../${file}`);
      const functions = file.endsWith('actions.ts') ? Object.values(loaded).filter(value => typeof value === 'function') : [loaded.default];
      for (const fn of functions) {
        await expect((fn as (x: unknown, y: unknown) => Promise<unknown>)(input, new FormData())).rejects.toBe(state.authError);
        safeCalls();
      }
    });
    it('does not start household reads while the gate is still pending', async () => {
      const auth = deferred(); state.authWait = auth.promise; state.member = false;
      const loaded = await import(/* @vite-ignore */ `../../${file}`);
      const fn = file.endsWith('actions.ts') ? Object.values(loaded).find(value => typeof value === 'function') : loaded.default;
      const result = (fn as (x: unknown, y: unknown) => Promise<unknown>)(input, new FormData());
      const checked = expect(result).rejects.toThrow('redirect:/brak-dostepu/wyloguj');
      await tick(); safeCalls(); auth.resolve(); await checked;
    });
  });
}
for (const path of ['kategorie', 'bez-kategorii', 'wiersze', 'gotowka/kategorie', 'zbiorcza']) {
  describe(`AC3 route ${path} (established HTTP refusal, not a page redirect)`, () => {
    for (const [label, scenario] of cases) {
      it(`${label}: no household response or work`, async () => {
        Object.assign(state, scenario);
        const loaded = await import(/* @vite-ignore */ `../../src/app/(app)/transakcje/${path}/route.ts`);
        const response = await (loaded.GET ?? loaded.POST)(new NextRequest(`http://localhost/transakcje/${path}`));
        expect(response.status).toBe(label === 'aal2 outsider' ? 403 : 401);
        expect(await response.json()).toEqual({ error: label === 'aal2 outsider' ? 'no access' : 'not signed in' });
        safeCalls();
      });
    }
    it('GoTrue 503 throws, never signs out or returns data', async () => {
      state.authError = { name: 'AuthRetryableFetchError', status: 503 };
      const loaded = await import(/* @vite-ignore */ `../../src/app/(app)/transakcje/${path}/route.ts`);
      await expect((loaded.GET ?? loaded.POST)(new NextRequest(`http://localhost/transakcje/${path}`))).rejects.toBe(state.authError);
      safeCalls();
    });
  });
}

for (const [label, scenario, target] of cases) it(`gate itself refuses ${label}`, async () => {
  Object.assign(state, scenario);
  await expect(requireMember()).rejects.toThrow(`redirect:${target}`);
});

for (const [path, visibleStep] of [['', 'anonymous'], ['/kod', 'needs-code'], ['/wlacz-kod', 'needs-enrolment']] as const) {
  for (const [label, scenario] of cases) it(`login${path}: ${label} preserves session-first flow and reads no household data`, async () => {
    Object.assign(state, scenario);
    const loaded = await import(/* @vite-ignore */ `../../src/app/(auth)/login${path}/page.tsx`);
    const step = !state.session || state.authError ? 'anonymous' : state.level === 'aal2' ? 'aal2' : state.next === 'aal2' ? 'needs-code' : 'needs-enrolment';
    const target = step === 'anonymous' ? '/login' : step === 'needs-code' ? '/login/kod' : step === 'needs-enrolment' ? '/login/wlacz-kod' : '/';
    if (step === visibleStep) expect(await loaded.default()).toBeDefined();
    else await expect(loaded.default()).rejects.toThrow(`redirect:${target}`);
    expect(state.calls.some(c => c === 'is_household_member' || c.startsWith('from:'))).toBe(false);
  });
  it(`login${path}: GoTrue outage throws without household reads`, async () => {
    state.authError = { name: 'AuthRetryableFetchError', status: 503 };
    const loaded = await import(/* @vite-ignore */ `../../src/app/(auth)/login${path}/page.tsx`);
    await expect(loaded.default()).rejects.toBe(state.authError);
    safeCalls();
  });
}

it('the non-member sign-out handler redirects only an aal2 outsider and does no household write', async () => {
  const loaded = await import('../../src/app/(auth)/brak-dostepu/wyloguj/route.ts');
  for (const [label, scenario] of cases) {
    Object.assign(state, { session: true, level: 'aal2', next: 'aal2', member: true, authError: null, calls: [] }, scenario);
    const response = await loaded.GET(new NextRequest('http://localhost/brak-dostepu/wyloguj'));
    expect(response.headers.get('location')).toBe(`http://localhost${label === 'aal2 outsider' ? '/brak-dostepu' : '/'}`);
    expect(state.calls.filter(c => c === 'signOut')).toHaveLength(label === 'aal2 outsider' ? 1 : 0);
    expect(state.calls.some(c => c.startsWith('from:'))).toBe(false);
  }
  state.authError = { name: 'AuthRetryableFetchError', status: 503 };
  await expect(loaded.GET(new NextRequest('http://localhost/brak-dostepu/wyloguj'))).rejects.toBe(state.authError);
});

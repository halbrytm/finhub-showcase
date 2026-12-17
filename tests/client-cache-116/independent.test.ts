/** Independent #116 verification. No DB, Next server or real credentials.
 * Executes real action bodies with I/O doubles, not substring assertions for calls.
 * Expectations are the brief's success/refusal rules and the pre-change exceptional refusals.
 * FINHUB_116_ROOT selects a throwaway source copy for mutation testing.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { resolve, relative } from 'node:path';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { describe, expect, test } from 'vitest';
import { sanitize } from '../../supabase/functions/_shared/usage/sanitize.ts';
import { routeTemplate } from '../../supabase/functions/_shared/usage/routes.ts';

const ROOT = process.env.FINHUB_116_ROOT ?? resolve(import.meta.dirname, '../..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
function walk(dir: string): string[] {
  return readdirSync(resolve(ROOT, dir), { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`]);
}
function compile(source: string) {
  return ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
}
type Outcome = Record<string, unknown>;
type Action = (input: unknown) => Promise<unknown>;
function load(path: string, outcome: Outcome, denied = false, pinOutcome = outcome) {
  const calls: unknown[][] = [];
  const dependency = new Proxy({}, { get: (_, name) => {
    if (name === 'requireMember') return async () => { if (denied) throw Error('not allowed'); };
    if (name === 'createClient') return async () => ({ rpc: async () => ({ error: outcome.ok ? null : 'invented refusal' }) });
    if (name === 'CONSENT_LEVELS') return ['warning'];
    if (name === 'SOSNA_MAX_BYTES') return 1_000_000;
    if (typeof name === 'string' && /^[A-Z_]+$/.test(name)) return `constant:${name}`;
    return async () => name === 'performPin' ? pinOutcome : outcome;
  }});
  const exports: Record<string, Action> = {};
  const cache = {
    revalidatePath: (...args: unknown[]) => { calls.push(['revalidatePath', ...args]); },
    refresh: () => { calls.push(['refresh']); },
  };
  const helper: Record<string, unknown> = {};
  runInNewContext(compile(read('src/lib/cache/purge.ts')), { exports: helper, require: () => cache });
  runInNewContext(compile(read(path)), { exports, File, FormData, Date, Uint8Array,
    require: (id: string) => id === '@/lib/cache/purge' ? helper : dependency });
  return { exports, calls };
}
const tx = 'src/app/(app)/transakcje/actions.ts';
const manual = 'src/app/(app)/wiecej/aktualizacja-salda/actions.ts';
const notifications = 'src/app/(app)/wiecej/powiadomienia/actions.ts';
const cats = 'src/app/(app)/wiecej/kategorie/actions.ts';
const plan = 'src/app/(plan)/plan/[rok]/actions.ts';
const upload = 'src/app/(app)/wiecej/polaczenia/actions.ts';
const banner = 'src/components/banner/actions.ts';
const noPurge = new Set(['readComment', 'hasSubscription', 'saveSubscription', 'deleteSubscription']);
// purgeAfterSeenChange writes nothing and returns nothing: its whole job is the purge (#116 fix, /cto 2026-12-13).
const always = new Set(['deactivateCategory', 'purgeAfterSeenChange']);
// Exceptional failures that already refreshed before #116. All other action/outcome pairs must not purge.
const exceptions: [Outcome, string[]][] = [
  [{ ok: false, error: 'constant:UNDO_AFTER_SPLIT' }, ['undoPick']],
  [{ ok: false, savedWithoutComment: true }, ['addCashEntry']],
  [{ ok: false, error: 'constant:CASH_GONE' }, ['editCashEntry', 'renameCashEntry', 'deleteCashEntry']],
  [{ ok: false, error: 'constant:COMMENT_CHANGED' }, ['savePartComment']],
  [{ ok: false, stale: true }, ['editManualBalance', 'deleteManualBalance']],
  [{ ok: false, reason: 'changed' }, ['restoreManualBalances']],
  [{ ok: false, reason: 'already-approved' }, ['approvePlan']],
];
const actionFiles = walk('src').filter(p => /\.tsx?$/.test(p) && /^\s*['"]use server['"]/.test(read(p)) && !p.includes('/(auth)/'));
const pairs = actionFiles.flatMap(path => Object.keys(load(path, { ok: true }).exports).map(name => ({ path, name })));
function input(path: string): unknown {
  if (path === upload) {
    const form = new FormData();
    form.set('file', new File(['<invented/>'], 'invented.xml'));
    return form;
  }
  if (path === banner) return { bannerKey: 'consent:00000000-0000-4000-8000-000000000116', level: 'warning' };
  return { item: {}, piece: {} };
}
const PURGE = [['revalidatePath', '/', 'layout'], ['refresh']];

describe('C2/C3 independent executable action inventory', () => {
  test('inventory includes the new comments and setting writes and all action groups', () => {
    expect(actionFiles).toHaveLength(15);
    for (const [path, name] of [[tx, 'saveComment'], [tx, 'deleteComment'], [notifications, 'changeSetting'], [manual, 'editManualBalance'], [cats, 'deactivateCategory'], [plan, 'approvePlan']]) {
      expect(pairs).toContainEqual({ path, name });
    }
  });
  for (const { path, name } of pairs) {
    test(`${relative('src', path)}#${name}: success, invalid/not-allowed, exceptional refusals`, async () => {
      const outcomes: Outcome[] = [{ ok: true, itemId: 'invented', kind: 'added' }, { ok: false, reason: 'invalid' }, { ok: false, reason: 'not-allowed' }, ...exceptions.map(([o]) => o)];
      for (const outcome of outcomes) {
        const h = load(path, outcome);
        await h.exports[name]!(input(path));
        const exceptional = exceptions.some(([o, names]) => o === outcome && names.includes(name));
        const purges = !noPurge.has(name) && (always.has(name) || outcome.ok === true || exceptional);
        expect(h.calls, `${name}: ${JSON.stringify(outcome)}`).toEqual(purges ? PURGE : []);
      }
      const denied = load(path, { ok: true }, true);
      await expect(denied.exports[name]!(input(path))).rejects.toThrow('not allowed');
      expect(denied.calls).toEqual([]);
    });
  }
  test('partial item success purges even when pinning fails', async () => {
    const h = load('src/app/(app)/budzet/item-actions.ts', { ok: true, itemId: 'invented' }, false, { ok: false, error: 'refused' });
    expect(await h.exports.saveItemAndPin!(input(''))).toEqual({ ok: true, itemId: 'invented', pinError: 'refused' });
    expect(h.calls).toEqual(PURGE);
  });
  test('Sosna rejects empty, absent and oversized files without invalidation', async () => {
    for (const file of [null, new File([], 'empty.xml'), new File(['x'.repeat(1_000_001)], 'large.xml')]) {
      const h = load(upload, { kind: 'added' });
      const form = new FormData();
      if (file) form.set('file', file);
      await h.exports.uploadSosnaFile!(form);
      expect(h.calls).toEqual([]);
    }
  });
  test('the runtime config retains the upload limit and sets exactly five minutes', () => {
    const exports: { default?: { experimental: unknown } } = {};
    runInNewContext(compile(read('next.config.ts')), { exports, process: { env: {} } });
    expect(exports.default?.experimental).toEqual({ serverActions: { bodySizeLimit: '2mb' }, staleTimes: { dynamic: 300 } });
  });
});

/** Unit-test the real observation callback, not a second implementation of its boolean formula.
 * The React rendering/Next cache integration is covered separately in browser tests.
 */
function observer() {
  const source = ts.createSourceFile('navigation-provider.tsx', read('src/components/navigation-provider.tsx'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let callback = '';
  const constants: string[] = [];
  function visit(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && node.initializer && ts.isIdentifier(node.name)) {
      if (node.name.text === 'observe' && ts.isCallExpression(node.initializer)) callback = node.initializer.arguments[0]!.getText(source);
      if (['CACHED_BELOW_MS', 'CACHE_KEEPS_MS'].includes(node.name.text)) constants.push(`const ${node.getText(source)};`);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  expect(callback).not.toBe('');
  let now = 1000;
  const events: { event: string; props: Outcome }[] = [];
  const state = {
    shownAt: new Map<string, number>(), lastScreen: { current: null as null | { address: string; screen: string } },
    usage: { current: { start: 0, via: 'reload', glint: false, pending: false, target: null as string | null } },
  };
  const exports: { observe?: (path: string, query: string, busy: boolean) => void } = {};
  const window = { location: { hash: '', pathname: '/', search: '' }, history: { state: null, replaceState: () => {} } };
  runInNewContext(compile(`${constants.join('\n')}\nexports.observe = ${callback};`), {
    ...state, exports, performance: { now: () => now }, elapsed: (start: number) => now - start,
    routeTemplate, screenReady: () => {}, trackOpen: () => {},
    track: (event: string, props: Outcome) => events.push({ event, props }),
    readNotificationMarker: () => window.location.hash ? { kind: 'new_rows' } : null, window,
  });
  return { ...state, events, window, observe: exports.observe!, time: (value: number) => { now = value; },
    navigate(path: string, query: string, via: string, ready: number) {
      state.usage.current = { start: now - ready, via, pending: true, glint: false, target: routeTemplate(path) };
      exports.observe!(path, query, false);
      return events.filter(e => e.event === 'screen_viewed').at(-1)!.props;
    } };
}
describe('C6 independent screen_viewed boundaries', () => {
  for (const via of ['tab', 'link']) for (const [age, ready, cached] of [
    [299_999, 119, true], [300_000, 119, false], [300_001, 119, false], [1000, 120, false], [1000, 500, false],
  ] as const) test(`${via}: address age ${age}, ready ${ready} => ${cached}`, () => {
    const h = observer();
    h.observe('/wiecej', '', false);
    h.shownAt.set('/transakcje?miesiac=2026-01', 1000);
    h.time(1000 + age);
    const props = h.navigate('/transakcje', 'miesiac=2026-01', via, ready);
    expect(props).toEqual({ screen: '/transakcje', from_screen: '/wiecej', via, ready_ms: ready, glint_shown: false, from_cache: cached });
    expect(sanitize('screen_viewed', props)).toEqual(props);
  });
  test('a fast first visit and a different query are not cache hits', () => {
    const h = observer();
    h.observe('/wiecej', '', false);
    h.shownAt.set('/transakcje?miesiac=2026-01', 1000);
    h.time(2000);
    expect(h.navigate('/transakcje', 'miesiac=2026-02', 'link', 20).from_cache).toBe(false);
    expect(h.navigate('/miesiac', '', 'tab', 20).from_cache).toBe(false);
  });
  test('reload, notification, Back and Forward omit from_cache and preserve old fields', () => {
    for (const notification of [false, true]) {
      const h = observer();
      if (notification) h.window.location.hash = '#invented';
      h.observe('/wiecej', '', false);
      expect(h.events[0]!.props).toEqual({ screen: '/wiecej', via: notification ? 'notification' : 'reload', ...(notification ? { notification_kind: 'new_rows' } : {}), ready_ms: 1000, glint_shown: false });
      h.time(2000);
      expect(h.navigate('/transakcje', '', 'back', 20)).not.toHaveProperty('from_cache');
      expect(h.navigate('/wiecej', '', 'back', 20)).not.toHaveProperty('from_cache');
    }
  });
  test('busy observations cannot manufacture a prior visit', () => {
    const h = observer();
    h.observe('/wiecej', '', false);
    h.observe('/transakcje', '', true);
    h.time(2000);
    expect(h.navigate('/transakcje', '', 'tab', 20).from_cache).toBe(false);
  });
  test('catalogue preserves booleans but rejects malformed cache flags', () => {
    for (const from_cache of [false, true]) expect(sanitize('screen_viewed', { from_cache })).toEqual({ from_cache });
    for (const from_cache of ['true', 1, null, {}, []]) expect(sanitize('screen_viewed', { from_cache })).toEqual({});
  });
});

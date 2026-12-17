/**
 * #229 round 2 (verifier, 2026-11-06) — F3: when the plan grid sends `budget_line_setting` and `budget_suggestion_decided`.
 *
 * Written from the round-2 brief's words for `.ai/design/usage-events.md` §2 („When an admin action is sent”):
 * `budget_line_setting` is sent when the change is made — at once when no dialog is needed, or when the refill dialog
 * is confirmed; never when the dialog is cancelled; once per change (a refused write that asks again does not send a
 * second). `budget_suggestion_decided` `rejected` on the confirmation of the reject dialog; `kept` on the tap.
 *
 * Harness: the real `PlanGridScreen` with React's hooks driven by hand and the server actions mocked — the same harness
 * as `tests/budget-e5/interactions.test.ts` (copied: its `vi.mock` set-up is per file). No DOM, no database, no network.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createElement, type ReactElement, type ReactNode } from 'react';
import { data, item } from '../budget-e4/fixtures';
import type { PlanGridData } from '../../src/lib/budget/plan-grid';

const h = vi.hoisted(() => ({
  approve: vi.fn(), side: vi.fn(), mode: vi.fn(), on: vi.fn(), off: vi.fn(), settings: vi.fn(), drobne: vi.fn(), keep: vi.fn(), del: vi.fn(),
  slots: [] as unknown[], cursor: 0, effects: [] as (() => void)[], save: vi.fn(), amount: vi.fn(), refund: vi.fn(), item: vi.fn(), track: vi.fn(),
}));
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useMemo: (f: () => unknown) => f(),
  useCallback: (f: unknown) => f,
  useState: (initial: unknown) => {
    const n = h.cursor++;
    if (!(n in h.slots)) h.slots[n] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
    return [h.slots[n], (v: unknown) => { h.slots[n] = typeof v === 'function' ? (v as (x: unknown) => unknown)(h.slots[n]) : v; }];
  },
  useRef: (initial: unknown) => { const n = h.cursor++; return (h.slots[n] ??= { current: initial }); },
  useEffect: (effect: () => void | (() => void), deps: unknown[]) => {
    const n = h.cursor++;
    const old = h.slots[n] as { deps: unknown[]; clean?: () => void } | undefined;
    if (!old || deps.some((d, i) => d !== old.deps[i])) h.effects.push(() => { old?.clean?.(); h.slots[n] = { deps, clean: effect() }; });
  },
  useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read(),
}));
vi.mock('../../src/app/(plan)/plan/[rok]/line-panel', () => ({ LinePanel: 'LinePanel', lineKey: (id: string) => `line:${id}`, sideKey: (id: string) => `side:${id}`, drobneKey: (id: string) => `drobne:${id}` }));
vi.mock('../../src/app/(plan)/plan/[rok]/item-panel', () => ({ ItemPanel: 'ItemPanel' }));
vi.mock('../../src/app/(plan)/plan/[rok]/plan-dialog', () => ({ PlanDialog: 'PlanDialog', DialogText: 'p' }));
vi.mock('@/components/budget-item/item-form', () => ({ DeleteConfirm: 'DeleteConfirm' }));
vi.mock('@/lib/supabase/server', () => ({ createClient: () => { throw Error('not used'); } }));
vi.mock('@/components/navigation-provider', () => ({ useNavigate: () => ({ push: vi.fn() }) }));
vi.mock('@/components/nav-link', () => ({ default: 'a' }));
vi.mock('@/app/(app)/oszczednosci/motion', () => ({ useReorderSlide: () => {} }));
vi.mock('@/app/(app)/budzet/actions', () => ({
  saveLineAmount: h.amount, saveLineRefund: h.refund, saveItem: h.item, setCategorySide: h.side, switchLineMode: h.mode,
  setLineRefunded: h.on, setLineRefundSettings: h.settings, moveDrobne: h.drobne, keepSuggestion: h.keep, deleteItem: h.del,
}));
vi.mock('@/lib/usage/actions', () => ({ actionContext: () => ({}), notePointerAction: () => {}, trackAction: h.track, useUsageError: () => {} }));
vi.mock('../../src/app/(plan)/plan/[rok]/actions', () => ({ saveLineMonths: h.save, approvePlan: h.approve }));
const { PlanGridScreen } = await import(process.env.FINHUB_229_GRID ?? '../../src/app/(plan)/plan/[rok]/plan-grid.tsx');

type N = ReactElement<Record<string, unknown>>;
let d: PlanGridData;
let nodes: N[];
function expand(tree: ReactNode): N[] {
  if (Array.isArray(tree)) return tree.flatMap(expand);
  if (!tree || typeof tree !== 'object' || !('props' in tree)) return [];
  const n = tree as N;
  if (typeof n.type === 'function') return expand((n.type as (p: Record<string, unknown>) => ReactNode)(n.props));
  return [n, ...expand(n.props.children as ReactNode)];
}
function render() { h.cursor = 0; nodes = expand(PlanGridScreen({ data: d })); h.effects.splice(0).forEach((f) => f()); return nodes; }
function find(predicate: (n: N) => boolean) { const n = nodes.find(predicate); expect(n, 'required rendered node').toBeDefined(); return n!; }
const component = (name: string) => find((n) => n.type === name);
const has = (name: string) => nodes.some((n) => n.type === name);
function call(n: N, key: string, event: unknown = {}) { (n.props[key] as (e: unknown) => void)(event); render(); }
async function settle() { for (let i = 0; i < 30; i++) await Promise.resolve(); render(); }
function openSettings(category: 'food' | 'health') {
  call(find((n) => n.props['aria-label'] === `Ustawienia: ${category === 'health' ? 'Zdrowie' : 'Żywność'}`), 'onClick');
}
function panelCall(key: string, ...args: unknown[]) { (component('LinePanel').props[key] as (...a: unknown[]) => void)(...args); render(); }
const confirmDialog = () => (component('PlanDialog').props.onConfirm as () => unknown)();
const cancelDialog = () => { (component('PlanDialog').props.onClose as () => unknown)(); render(); };
const HEALTH = { lineId: 'health-line', name: 'Zdrowie' };
const FOOD = { lineId: 'food-line', name: 'Żywność' };
/** The `budget_line_setting` calls so far, as their properties. */
const settingsSent = () => h.track.mock.calls.filter(([name]) => name === 'budget_line_setting').map(([, props]) => props);
const decisionsSent = () => h.track.mock.calls.filter(([name]) => name === 'budget_suggestion_decided').map(([, props]) => props);
const pending = () => new Promise<never>(() => {});

beforeEach(() => {
  vi.useFakeTimers(); vi.clearAllMocks(); h.slots = []; h.cursor = 0; h.effects = []; d = data();
  const storage = new Map<string, string>();
  const win = Object.assign(new EventTarget(), {
    localStorage: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => { storage.set(k, v); }, length: 0, clear: () => storage.clear(), key: () => null, removeItem: (k: string) => { storage.delete(k); } } as Storage,
    setTimeout, clearTimeout, matchMedia: () => ({ matches: true }),
  });
  vi.stubGlobal('React', { createElement }); vi.stubGlobal('window', win); vi.stubGlobal('navigator', { onLine: true });
  for (const fn of [h.save, h.amount, h.refund, h.item, h.side, h.mode, h.on, h.off, h.settings, h.drobne, h.keep, h.del]) fn.mockResolvedValue({ ok: true });
  h.approve.mockResolvedValue({ ok: true, discarded: 0 });
  render();
});
afterEach(() => { for (const s of h.slots) (s as { clean?: () => void } | null)?.clean?.(); vi.useRealTimers(); vi.unstubAllGlobals(); });

// ---- budget_line_setting: mode -----------------------------------------------------------------------------------

it('F3 mode, no hand-edited month: sent at once, with the change (before its write has come back), exactly once', async () => {
  h.mode.mockImplementationOnce(pending);
  openSettings('health');
  panelCall('onMode', HEALTH, d.lines[1], 'last_year');
  expect(has('PlanDialog'), 'no refill dialog is needed').toBe(false);
  expect(settingsSent()).toEqual([{ setting: 'mode' }]);
  await settle();
  expect(settingsSent()).toEqual([{ setting: 'mode' }]);
});

it('F3 mode, hand-edited months: nothing when the refill dialog opens; once when it is confirmed', async () => {
  d.lines[1]!.months[2]!.edited = true; render();
  openSettings('health');
  panelCall('onMode', HEALTH, d.lines[1], 'last_year');
  expect(has('PlanDialog'), 'the refill dialog asks').toBe(true);
  expect(settingsSent(), 'nothing before the member answers').toEqual([]);
  await confirmDialog(); await settle();
  expect(h.mode).toHaveBeenCalledTimes(1);
  expect(settingsSent()).toEqual([{ setting: 'mode' }]);
});

it('F3 mode, hand-edited months: the refill dialog cancelled sends nothing, then or later', async () => {
  d.lines[1]!.months[2]!.edited = true; render();
  openSettings('health');
  panelCall('onMode', HEALTH, d.lines[1], 'last_year');
  cancelDialog(); await settle();
  expect(has('PlanDialog')).toBe(false);
  expect(h.mode).not.toHaveBeenCalled();
  expect(settingsSent()).toEqual([]);
});

it('F3 mode, confirmed, refused because the hand-edited months changed: the dialog asks again; confirmed again, still one event for the one change', async () => {
  d.lines[1]!.months[2]!.edited = true; render();
  openSettings('health');
  h.mode.mockResolvedValueOnce({ ok: false, reason: 'overwrites-changed', overwrites: 3, months: [3, 5, 7] });
  panelCall('onMode', HEALTH, d.lines[1], 'last_year');
  await confirmDialog(); await settle();
  expect(has('PlanDialog'), 'the refused write asks again').toBe(true);
  await confirmDialog(); await settle();
  expect(h.mode).toHaveBeenCalledTimes(2);
  expect(settingsSent(), 'a refused write that asks again does not send a second').toEqual([{ setting: 'mode' }]);
});

it('F3 mode, no dialog needed, but the write is refused because the other member hand-edited a month meanwhile: the dialog asked then and confirmed sends no second event', async () => {
  openSettings('health');
  h.mode.mockResolvedValueOnce({ ok: false, reason: 'overwrites-changed', overwrites: 1, months: [4] });
  panelCall('onMode', HEALTH, d.lines[1], 'last_year');
  expect(settingsSent()).toEqual([{ setting: 'mode' }]);
  await settle();
  expect(has('PlanDialog'), 'the refused write asks').toBe(true);
  await confirmDialog(); await settle();
  expect(h.mode).toHaveBeenCalledTimes(2);
  expect(settingsSent(), 'a refused write that asks again does not send a second').toEqual([{ setting: 'mode' }]);
});

it('F3 mode, refused with nothing left to overwrite: sent again at once without a dialog, and no second event', async () => {
  d.lines[1]!.months[2]!.edited = true; render();
  openSettings('health');
  h.mode.mockResolvedValueOnce({ ok: false, reason: 'overwrites-changed', overwrites: 0, months: [] });
  panelCall('onMode', HEALTH, d.lines[1], 'last_year');
  await confirmDialog(); await settle();
  expect(h.mode).toHaveBeenCalledTimes(2);
  expect(settingsSent()).toEqual([{ setting: 'mode' }]);
});

// ---- budget_line_setting: refund turned on (the other path through the refill dialog) ------------------------------

it('F3 refund on, no hand-edited month: sent at once, once, as refund', async () => {
  h.on.mockImplementationOnce(pending);
  openSettings('food');
  panelCall('onRefundedOn', FOOD, d.lines[0], 50, 1);
  expect(has('PlanDialog')).toBe(false);
  expect(settingsSent()).toEqual([{ setting: 'refund' }]);
  await settle();
  expect(settingsSent()).toEqual([{ setting: 'refund' }]);
});

it('F3 refund on, hand-edited months: nothing on opening, nothing on cancelling; once on confirming', async () => {
  d.lines[0]!.months[5]!.edited = true; render();
  openSettings('food');
  panelCall('onRefundedOn', FOOD, d.lines[0], 50, 1);
  expect(has('PlanDialog')).toBe(true);
  expect(settingsSent()).toEqual([]);
  cancelDialog(); await settle();
  expect(settingsSent(), 'cancelled').toEqual([]);
  expect(h.on).not.toHaveBeenCalled();
  panelCall('onRefundedOn', FOOD, d.lines[0], 50, 1);
  await confirmDialog(); await settle();
  expect(h.on).toHaveBeenCalledTimes(1);
  expect(settingsSent()).toEqual([{ setting: 'refund' }]);
});

it('F3 refund on, confirmed, refused because the hand-edited months changed, asked and confirmed again: one event', async () => {
  d.lines[0]!.months[5]!.edited = true; render();
  openSettings('food');
  h.on.mockResolvedValueOnce({ ok: false, reason: 'overwrites-changed', overwrites: 2, months: [6, 8] });
  panelCall('onRefundedOn', FOOD, d.lines[0], 50, 1);
  await confirmDialog(); await settle();
  expect(has('PlanDialog')).toBe(true);
  await confirmDialog(); await settle();
  expect(h.on).toHaveBeenCalledTimes(2);
  expect(settingsSent(), 'a refused write that asks again does not send a second').toEqual([{ setting: 'refund' }]);
});

// ---- The settings with no dialog: once per change, unchanged by round 2 ---------------------------------------------

it('F3 no regression: side, Drobne, refund off and refund settings each send one event on the change', async () => {
  openSettings('health');
  panelCall('onRefundSettings', HEALTH, 60, 2); await settle();
  panelCall('onRefundedOff', HEALTH); await settle();
  panelCall('onSide', 'health', 'przychody'); await settle();
  panelCall('onDrobne', 'health', 'in'); await settle();
  expect(settingsSent()).toEqual([{ setting: 'refund' }, { setting: 'refund' }, { setting: 'side' }, { setting: 'drobne_in' }]);
});

// ---- budget_suggestion_decided ------------------------------------------------------------------------------------

it('F3 rejected: nothing on the tap of Odrzuć; nothing when the reject dialog is closed; once on its confirmation', async () => {
  d.items = [item('proposal', { suggestion: true })]; d.panel = { categories: [], frequent: [], pinCounts: [] }; render();
  call(find((n) => n.props['aria-label'] === 'Odrzuć: proposal'), 'onClick');
  expect(has('DeleteConfirm')).toBe(true);
  expect(decisionsSent(), 'the tap is not the decision').toEqual([]);
  call(component('DeleteConfirm'), 'onClose'); await settle();
  expect(decisionsSent(), 'closed without deciding').toEqual([]);
  expect(h.del).not.toHaveBeenCalled();
  call(find((n) => n.props['aria-label'] === 'Odrzuć: proposal'), 'onClick');
  call(component('DeleteConfirm'), 'onConfirm'); await settle();
  expect(h.del).toHaveBeenCalledTimes(1);
  expect(decisionsSent()).toEqual([{ decision: 'rejected' }]);
});

it('F3 kept: once on the tap of Zachowaj; a second tap while the first is on its way sends neither a write nor an event', async () => {
  h.keep.mockImplementationOnce(pending);
  d.items = [item('proposal', { suggestion: true })]; render();
  call(find((n) => n.props['aria-label'] === 'Zachowaj: proposal'), 'onClick');
  expect(decisionsSent()).toEqual([{ decision: 'kept' }]);
  const again = nodes.find((n) => n.props['aria-label'] === 'Zachowaj: proposal');
  if (again !== undefined) call(again, 'onClick');
  await settle();
  expect(h.keep).toHaveBeenCalledTimes(1);
  expect(decisionsSent()).toEqual([{ decision: 'kept' }]);
});

/**
 * #174 D2, the screen half: when the move answers reason "refunded" (the database's BU065, or the
 * action's own pre-check) the grid says „Najpierw wyłącz zwrot” in the panel, as a refusal for good
 * (no „Ponów”). The screen believes the line has no refund — the other member switched it on after
 * the panel was loaded. Real PlanGridScreen with the actions mocked; harness as
 * tests/budget-e5/interactions.test.ts.
 */
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { createElement, type ReactElement, type ReactNode } from 'react';
import { data } from '../budget-e4/fixtures';
import type { PlanGridData } from '../../src/lib/budget/plan-grid';

const h = vi.hoisted(() => ({ approve: vi.fn(), side: vi.fn(), mode: vi.fn(), on: vi.fn(), off: vi.fn(), settings: vi.fn(), drobne: vi.fn(), keep: vi.fn(), del: vi.fn(), slots: [] as unknown[], cursor: 0, effects: [] as (() => void)[], save: vi.fn(), amount: vi.fn(), refund: vi.fn(), item: vi.fn(), track: vi.fn() }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(),
  useMemo: (f: () => unknown) => f(), useCallback: (f: unknown) => f,
  useState: (initial: unknown) => { const n = h.cursor++; if (!(n in h.slots)) h.slots[n] = typeof initial === 'function' ? initial() : initial; return [h.slots[n], (v: unknown) => { h.slots[n] = typeof v === 'function' ? v(h.slots[n]) : v; }]; },
  useRef: (initial: unknown) => { const n = h.cursor++; return h.slots[n] ??= ({ current: initial }); },
  useEffect: (effect: () => void | (() => void), deps: unknown[]) => { const n = h.cursor++; const old = h.slots[n] as { deps: unknown[]; clean?: () => void } | undefined; if (!old || deps.some((d, i) => d !== old.deps[i])) { h.effects.push(() => { old?.clean?.(); h.slots[n] = { deps, clean: effect() }; }); } },
  useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read(),
}));
vi.mock('../../src/app/(plan)/plan/[rok]/line-panel', () => ({ LinePanel: 'LinePanel', lineKey: (id: string) => `line:${id}`, sideKey: (id: string) => `side:${id}`, drobneKey: (id: string) => `drobne:${id}` }));
vi.mock('../../src/app/(plan)/plan/[rok]/item-panel', () => ({ ItemPanel: 'ItemPanel' }));
vi.mock('../../src/app/(plan)/plan/[rok]/plan-dialog', () => ({ PlanDialog: 'PlanDialog', DialogText: 'p' }));
vi.mock('@/components/budget-item/item-form', () => ({ DeleteConfirm: 'DeleteConfirm' }));
vi.mock('@/lib/supabase/server', () => ({ createClient: () => { throw Error('not used'); } }));
vi.mock('@/components/navigation-provider', () => ({ useNavigate: () => ({ push: vi.fn() }), useNavigationActions: () => ({ push: vi.fn() }) }));
vi.mock('@/components/nav-link', () => ({ default: 'a' }));
vi.mock('@/app/(app)/oszczednosci/motion', () => ({ useReorderSlide: () => {} }));
vi.mock('@/app/(app)/budzet/actions', () => ({ saveLineAmount: h.amount, saveLineRefund: h.refund, saveItem: h.item, setCategorySide: h.side, switchLineMode: h.mode, setLineRefunded: h.on, setLineRefundSettings: h.settings, moveDrobne: h.drobne, keepSuggestion: h.keep, deleteItem: h.del }));
vi.mock('@/lib/usage/actions', () => ({ actionContext: () => ({}), notePointerAction: () => {}, trackAction: h.track, useUsageError: () => {} }));
vi.mock('../../src/app/(plan)/plan/[rok]/actions', () => ({ saveLineMonths: h.save, approvePlan: h.approve }));
const { PlanGridScreen } = await import(process.env.FINHUB_174_GRID ?? '../../src/app/(plan)/plan/[rok]/plan-grid.tsx');

type N = ReactElement<Record<string, unknown>>;
let d: PlanGridData, nodes: N[];
function expand(tree: ReactNode): N[] { if (Array.isArray(tree)) return tree.flatMap(expand); if (!tree || typeof tree !== 'object' || !('props' in tree)) return []; const n = tree as N; if (typeof n.type === 'function') return expand((n.type as (p: Record<string, unknown>) => ReactNode)(n.props)); return [n, ...expand(n.props.children as ReactNode)]; }
function render() { h.cursor = 0; nodes = expand(PlanGridScreen({ data: d })); h.effects.splice(0).forEach(f => f()); return nodes; }
function find(predicate: (n: N) => boolean) { const n = nodes.find(predicate); expect(n, 'required rendered node').toBeDefined(); return n!; }
async function settle() { for (let i = 0; i < 30; i++) await Promise.resolve(); render(); }
const panel = () => find(n => n.type === 'LinePanel');
beforeEach(() => {
  vi.useFakeTimers(); vi.clearAllMocks(); h.slots = []; h.cursor = 0; h.effects = []; d = data();
  const storage = new Map<string, string>();
  const win = Object.assign(new EventTarget(), { localStorage: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => { storage.set(k, v); }, length: 0, clear: () => storage.clear(), key: () => null, removeItem: (k: string) => { storage.delete(k); } } as Storage, setTimeout, clearTimeout, matchMedia: () => ({ matches: true }) });
  vi.stubGlobal('React', { createElement }); vi.stubGlobal('window', win); vi.stubGlobal('navigator', { onLine: true });
  render();
});
afterEach(() => { for (const s of h.slots) (s as { clean?: () => void } | null)?.clean?.(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('D2 a move into Drobne refused as "refunded" says „Najpierw wyłącz zwrot” in the panel, with no „Ponów”', async () => {
  (find(n => n.props['aria-label'] === 'Ustawienia: Żywność').props.onClick as () => void)(); render();
  h.drobne.mockResolvedValueOnce({ ok: false, reason: 'refunded' });
  (panel().props.onDrobne as (c: string, d: string) => void)('food', 'in'); render();
  await settle();
  expect(h.drobne).toHaveBeenCalledExactlyOnceWith({ planId: d.planId, categoryId: 'food', direction: 'in' });
  expect(panel().props.refusal).toBe('Najpierw wyłącz zwrot');
  expect(nodes.some(n => n.props['data-track'] === 'plan-retry')).toBe(false);
});

it('D4 an accepted move into Drobne shows no refusal', async () => {
  (find(n => n.props['aria-label'] === 'Ustawienia: Żywność').props.onClick as () => void)(); render();
  h.drobne.mockResolvedValueOnce({ ok: true });
  (panel().props.onDrobne as (c: string, d: string) => void)('food', 'in'); render();
  await settle();
  expect(panel().props.refusal ?? null).toBeNull();
});

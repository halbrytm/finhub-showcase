/**
 * #174 D3: in W2's DROBNE WYDATKI section a refunded Wydatki line gets STRONA KATEGORII's lock
 * treatment — „Przenieś do Drobnych wydatków” disabled and „Najpierw wyłącz zwrot” in place of the
 * section's note; an unrefunded line is as before. Real LinePanel, rendered to elements (same
 * harness as tests/budget-e5/panels.test.ts); layout is Playwright's (tests/e2e/plan-grid.spec.ts).
 */
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { createElement, type ReactNode, type ReactElement } from 'react';
import { data } from '../budget-e4/fixtures';
import { gridView } from '@/lib/budget/grid-screen';
import type { LinePanelProps } from '../../src/app/(plan)/plan/[rok]/line-panel';

const h = vi.hoisted(() => ({ slots: [] as unknown[], cursor: 0 }));
// Standard wave B (AC50, B4): the panel draws the standard primitives (Field and others), whose own hooks run in this walk
// outside React: fixed ids, refs in a slot, no effects (layout is Playwright's), plain memo/callback values.
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), useId: () => 'test-id', useRef: (v: unknown) => { const i = h.cursor++; return (h.slots[i] ??= { current: v }); }, useEffect: () => {}, useLayoutEffect: () => {}, useCallback: (f: unknown) => f, useMemo: (f: () => unknown) => f(), useContext: (c: { _currentValue?: unknown }) => c._currentValue, useState: (v: unknown) => { const i = h.cursor++; if (!(i in h.slots)) h.slots[i] = typeof v === 'function' ? v() : v; return [h.slots[i], (v: unknown) => { h.slots[i] = typeof v === 'function' ? v(h.slots[i]) : v; }]; } }));
vi.mock('../../src/app/(plan)/plan/[rok]/side-panel', () => ({ SidePanel: 'aside' }));
const { LinePanel } = await import(process.env.FINHUB_174_PANEL ?? '../../src/app/(plan)/plan/[rok]/line-panel.tsx');

type N = ReactElement<Record<string, unknown>>;
function nodes(t: ReactNode): N[] { if (Array.isArray(t)) return t.flatMap(nodes); if (!t || typeof t !== 'object' || !('props' in t)) return []; const n = t as N; if (typeof n.type === 'function') return nodes((n.type as (p: Record<string, unknown>) => ReactNode)(n.props)); return [n, ...nodes(n.props.children as ReactNode)]; }
function text(t: ReactNode): string { if (Array.isArray(t)) return t.map(text).join(''); if (typeof t === 'string' || typeof t === 'number') return String(t); return t && typeof t === 'object' && 'props' in t ? text((t as N).props.children as ReactNode) : ''; }
let p: LinePanelProps, d: ReturnType<typeof data>;
function render() { h.cursor = 0; return nodes(LinePanel(p)); }
function section(label: string) { const s = render().find(n => n.type === 'section' && n.props['aria-label'] === label); return s; }
function inside(s: N) { return nodes(s.props.children as ReactNode); }
const NOTE = 'Linia stoi osobno. Po przeniesieniu jej kwoty dodadzą się do „Drobne wydatki”, a ona zniknie z listy linii.';
function setRefund(categoryId: string, refund: { percent: number; delay: number } | null) {
  d.lines = d.lines.map(l => l.categoryId === categoryId ? { ...l, refund, months: l.months.map(m => ({ ...m, refundMinor: refund === null ? 0 : m.refundMinor })) } : l);
  const v = gridView(d, { lines: d.lines, items: d.items });
  p = { ...p, lines: [...v.expenseLines, ...v.inflowLines], records: d.lines };
}
beforeEach(() => {
  vi.stubGlobal('React', { createElement }); h.slots = []; h.cursor = 0; d = data();
  const v = gridView(d, { lines: d.lines, items: d.items });
  p = { year: d.year, categoryId: 'health', lines: [...v.expenseLines, ...v.inflowLines], records: d.lines, sides: new Map(d.sides), members: [], nameOf: id => d.categories.find(c => c.id === id)!.name, busy: () => false, refusal: null, onClose: vi.fn(), onSide: vi.fn(), onMode: vi.fn(), onRefundedOn: vi.fn(), onRefundedOff: vi.fn(), onRefundSettings: vi.fn(), onDrobne: vi.fn() };
});
afterEach(() => vi.unstubAllGlobals());

it('D3 refunded Wydatki line: Przenieś disabled, „Najpierw wyłącz zwrot” in place of the note (inside DROBNE WYDATKI)', () => {
  const s = section('Drobne wydatki')!; expect(s).toBeDefined();
  const ns = inside(s);
  const button = ns.find(n => n.props['data-track'] === 'plan-drobne-in')!;
  expect(text(button.props.children as ReactNode)).toBe('Przenieś do Drobnych wydatków');
  expect(button.props.disabled).toBe(true);
  const paragraphs = ns.filter(n => n.type === 'p').map(n => text(n.props.children as ReactNode));
  expect(paragraphs).toEqual(['Najpierw wyłącz zwrot']);
  expect(paragraphs).not.toContain(NOTE);
});

it('D3 the lock is STRONA KATEGORII\'s treatment: the same words in the same style as that section\'s lock', () => {
  const side = inside(section('Strona kategorii')!).find(n => n.type === 'p' && text(n.props.children as ReactNode) === 'Najpierw wyłącz zwrot')!;
  const drobne = inside(section('Drobne wydatki')!).find(n => n.type === 'p' && text(n.props.children as ReactNode) === 'Najpierw wyłącz zwrot')!;
  expect(side).toBeDefined(); expect(drobne).toBeDefined();
  expect(drobne.props.className).toBe(side.props.className);
});

it('D3 a 0% / n=0 refund switched on still locks the move', () => {
  setRefund('health', { percent: 0, delay: 0 });
  const ns = inside(section('Drobne wydatki')!);
  expect(ns.find(n => n.props['data-track'] === 'plan-drobne-in')!.props.disabled).toBe(true);
  expect(ns.some(n => n.type === 'p' && text(n.props.children as ReactNode) === 'Najpierw wyłącz zwrot')).toBe(true);
});

it('D3/D4 unrefunded Wydatki line: the note as before, Przenieś enabled and calls the move', () => {
  p.categoryId = 'food';
  const ns = inside(section('Drobne wydatki')!);
  const paragraphs = ns.filter(n => n.type === 'p').map(n => text(n.props.children as ReactNode));
  expect(paragraphs).toEqual([NOTE]);
  const button = ns.find(n => n.props['data-track'] === 'plan-drobne-in')!;
  expect(button.props.disabled).toBe(false);
  (button.props.onClick as () => void)();
  expect(p.onDrobne).toHaveBeenCalledWith('food', 'in');
});

it('D3 the same line, refund switched off: the lock goes and the note comes back', () => {
  setRefund('health', null);
  const ns = inside(section('Drobne wydatki')!);
  expect(ns.find(n => n.props['data-track'] === 'plan-drobne-in')!.props.disabled).toBe(false);
  expect(ns.filter(n => n.type === 'p').map(n => text(n.props.children as ReactNode))).toEqual([NOTE]);
});

it('D3 an unrefunded line still waits while its move is pending (busy), as before', () => {
  p.categoryId = 'food'; p.busy = () => true;
  expect(inside(section('Drobne wydatki')!).find(n => n.props['data-track'] === 'plan-drobne-in')!.props.disabled).toBe(true);
});

it('a Drobne member\'s „Wyjmij” is untouched by the refund lock', () => {
  p.categoryId = 'food'; p.members = ['food'];
  const ns = inside(section('Drobne wydatki')!);
  expect(ns.find(n => n.props['data-track'] === 'plan-drobne-out')!.props.disabled).toBe(false);
  expect(ns.some(n => text(n.props.children as ReactNode) === 'Najpierw wyłącz zwrot')).toBe(false);
});

/**
 * Package 6 B on the lines card, in Vitest where a browser is not needed:
 * - AC4: „The column header „Zostało” (WYDATKI) and „Brakuje” (WPŁYWY) shall read „Bilans”. The values and their
 *   colours are unchanged.”
 * - AC6 / AC7, the state half: an expanded „+ n linii bez ruchu” is remembered per month for the module's life (the
 *   app session); „Zwiń” at the section's end collapses it. The browser half (Back, swipe) is tests/e2e/miesiac.spec.ts.
 * Invented data only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { buildBudgetScreen } from '../../src/lib/budget/screen.ts';
import { data, input, plans, row } from '../budget-e1/fixtures.ts';

vi.mock('@/components/nav-link', () => ({ default: 'a' }));
const h = vi.hoisted(() => ({ slots: [] as unknown[], cursor: 0 }));

beforeEach(() => vi.stubGlobal('React', { createElement }));
afterEach(() => vi.unstubAllGlobals());

const clean = (s: string) => s.replaceAll('\u00a0', ' ');

/** The fixture with one expense line over plan, one under, an inflow above plan and one short. */
function screen() {
  const i = input();
  // c0 Żywność: plan 3000.49, spent 3500 → over. c6 Bez planu (0) stays still. Drobne 600: spent 120 → under.
  // c1 Wynagrodzenie: plan 14000.50 received 15000 → above.
  i.monthData.rows = [row('food', 350000, 'DBIT', { categoryId: 'c0' }), row('hair', 12000, 'DBIT', { categoryId: 'c2' }),
    row('pay', 1500000, 'CRDT', { categoryId: 'c1' })];
  return buildBudgetScreen(data(i), plans);
}

describe('package-6 AC4 „Bilans”', () => {
  it('AC4 both cards head the third column „Bilans”; neither says „Zostało” nor „Brakuje”', async () => {
    const { LinesCard } = await import('../../src/app/(app)/miesiac/budzet/lines-card.tsx');
    const s = screen();
    for (const [title, section] of [['WYDATKI · LINIE', s.expenseLines!], ['WPŁYWY · LINIE', s.inflowLines!]] as const) {
      const html = renderToStaticMarkup(createElement(LinesCard, { title, section, month: '2027-06' }));
      const header = /<div aria-hidden="true"[^>]*>(.*?)<\/div>/.exec(html)![1]!;
      expect([...header.matchAll(/<span[^>]*>([^<]*)<\/span>/g)].map((m) => m[1]).filter(Boolean)).toEqual(['Plan', 'Faktycznie', 'Bilans']);
      expect(html).not.toMatch(/Zostało|Brakuje/);
    }
  });

  it('AC4 the values are still planned − actual with the same signs: over „−X” on WYDATKI, above „+X” on WPŁYWY', () => {
    const s = screen();
    const food = s.expenseLines!.shown.find((l) => l.key === 'c0')!;
    expect([clean(food.remaining), food.over, food.above]).toEqual(['−500', true, false]);
    const drobne = s.expenseLines!.shown.find((l) => l.members !== null)!;
    expect([clean(drobne.remaining), drobne.over]).toEqual(['480', false]);
    const pay = s.inflowLines!.shown.find((l) => l.key === 'c1')!;
    expect([clean(pay.remaining), pay.over, pay.above]).toEqual(['+1 000', false, true]);
  });

  it('AC4 the colours are unchanged: over red (alarm; #A93425 until standard 0.1, AC4), above the accent, otherwise muted', async () => {
    const { LinesCard } = await import('../../src/app/(app)/miesiac/budzet/lines-card.tsx');
    const s = screen();
    const colourOf = (html: string, value: string) =>
      new RegExp(`<span class="([^"]*)">${value.replace('+', '\\+')}</span>`).exec(html)?.[1];
    const out = renderToStaticMarkup(createElement(LinesCard, { title: 'WYDATKI · LINIE', section: s.expenseLines!, month: '2027-06' }));
    expect(colourOf(out, '−500')).toContain('text-alarm');
    expect(colourOf(out, '480')).toContain('text-ink-muted');
    const inn = renderToStaticMarkup(createElement(LinesCard, { title: 'WPŁYWY · LINIE', section: s.inflowLines!, month: '2027-06' }));
    expect(colourOf(inn, '+1\u00a0000')).toContain('text-accent');
  });
});

// ---- AC6 / AC7: the remembered section, driven through the component's own controls ----------------------------

type N = ReactElement<Record<string, unknown>>;
function nodes(t: ReactNode): N[] {
  if (Array.isArray(t)) return t.flatMap(nodes);
  if (!t || typeof t !== 'object' || !('props' in t)) return [];
  const n = t as N;
  return [n, ...nodes(n.props.children as ReactNode)];
}

describe('package-6 AC6/AC7 „+ n linii bez ruchu” state', () => {
  // A minimal hook host (`h`, top of file): state slots per render, the external store read straight through.
  beforeEach(() => {
    vi.resetModules();
    vi.doMock('react', async (original) => ({
      ...await original<typeof import('react')>(),
      useState: (v: unknown) => { const n = h.cursor++; if (!(n in h.slots)) h.slots[n] = v; return [h.slots[n], (x: unknown) => { h.slots[n] = x; }]; },
      useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get(),
    }));
  });
  afterEach(() => vi.doUnmock('react'));

  async function card() {
    const { LinesCard } = await import('../../src/app/(app)/miesiac/budzet/lines-card.tsx');
    const section = screen().expenseLines!;
    // A fresh component instance each call: its own state slots, as after leaving the screen and coming back.
    return (month: string, title = 'WYDATKI · LINIE') => {
      h.slots = []; h.cursor = 0;
      return { tree: LinesCard({ title, section, month }) as ReactNode, section };
    };
  }
  const control = (t: ReactNode, track: string) => nodes(t).find((n) => n.props['data-track'] === track);
  const shownNames = (t: ReactNode) => nodes(t).filter((n) => n.props.line).map((n) => (n.props.line as { name: string }).name);

  it('AC6 expanded, then mounted afresh (left and came back): still expanded for that month', async () => {
    const mount = await card();
    const first = mount('2027-06');
    const { section } = first;
    expect(section.hidden.length).toBeGreaterThan(0);
    expect(shownNames(first.tree)).toEqual(section.shown.map((l) => l.name));
    (control(first.tree, 'budget-hidden-lines')!.props.onClick as () => void)();
    const { tree } = mount('2027-06');
    expect(shownNames(tree)).toEqual(section.all.map((l) => l.name));
    expect(control(tree, 'budget-hidden-lines')).toBeUndefined();
  });

  it('AC6 „for the same month”: another month and the other card start collapsed', async () => {
    const mount = await card();
    (control(mount('2027-06').tree, 'budget-hidden-lines')!.props.onClick as () => void)();
    const other = mount('2027-07');
    expect(shownNames(other.tree)).toEqual(other.section.shown.map((l) => l.name));
    expect(control(other.tree, 'budget-hidden-lines')).toBeDefined();
    const inflowTitle = mount('2027-06', 'WPŁYWY · LINIE');
    expect(control(inflowTitle.tree, 'budget-hidden-lines')).toBeDefined();
  });

  it('AC7 while expanded „Zwiń” sits at the section’s end and collapses it, and it stays collapsed on return', async () => {
    const mount = await card();
    expect(control(mount('2027-08').tree, 'budget-hidden-lines-collapse')).toBeUndefined();
    (control(mount('2027-08').tree, 'budget-hidden-lines')!.props.onClick as () => void)();
    const { tree } = mount('2027-08');
    const zwin = control(tree, 'budget-hidden-lines-collapse')!;
    expect(zwin.props.children).toBe('Zwiń');
    // At the end: the section's last child.
    const kids = ((tree as N).props.children as ReactNode[]).filter((k) => k && typeof k === 'object');
    expect(kids.at(-1)).toBe(zwin);
    (zwin.props.onClick as () => void)();
    const after = mount('2027-08');
    expect(shownNames(after.tree)).toEqual(after.section.shown.map((l) => l.name));
    expect(control(after.tree, 'budget-hidden-lines-collapse')).toBeUndefined();
    expect(control(after.tree, 'budget-hidden-lines')).toBeDefined();
  });
});

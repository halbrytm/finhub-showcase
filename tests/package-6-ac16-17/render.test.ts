/**
 * Package 6 AC16 and AC17a/b as the item screen component draws them (B3 `wHHcY`, B3b `GrjWq`, B3c
 * `cj7qO`). The real `ItemScreenView` rendered as a React element tree from a real `buildItemScreen`
 * over invented rows: classes and text only; layout as the browser computes it is the e2e's.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, type ReactElement, type ReactNode } from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { itemView } from '@shared/budget/items.ts';
import type { PreviousPlanItem } from '@shared/budget/types.ts';
import type { ListRow } from '@shared/transactions/filter.ts';
import { row, pin } from '../budget-b5b1/fixtures.ts';

const h = vi.hoisted(() => ({ slots: [] as unknown[], cursor: 0 }));
vi.mock('react', async (original) => ({ ...await original<typeof import('react')>(), useEffect: () => {}, useId: () => 'test-id', useRef: (v: unknown) => { const n = h.cursor++; return h.slots[n] ??= { current: v }; }, useState: (v: unknown) => { const n = h.cursor++; if (!(n in h.slots)) h.slots[n] = typeof v === 'function' ? (v as () => unknown)() : v; return [h.slots[n], (x: unknown) => { h.slots[n] = x; }]; } }));
vi.mock('@/app/(app)/budzet/actions', () => ({ saveItem: vi.fn(), deleteItem: vi.fn() }));
vi.mock('@/app/(app)/budzet/item-actions', () => ({ saveItemAndPin: vi.fn() }));
vi.mock('@/lib/usage/actions', () => ({ actionContext: () => ({}), trackAction: vi.fn(), useUsageError: () => {} }));
vi.mock('@/components/nav-link', () => ({ default: 'a' }));
vi.mock('@/components/navigation-provider', () => ({ useNavigate: () => ({ replace: vi.fn() }) }));

const { ItemScreenView } = await import(process.env.FINHUB_P6_AC16_VIEW_COPY ?? '../../src/components/budget-item/item-screen.tsx');
const { buildItemScreen } = await import(process.env.FINHUB_P6_AC17_SCREEN_COPY ?? '../../src/lib/budget/item-screen.ts') as typeof import('../../src/lib/budget/item-screen.ts');
const { tintClasses, dotClass } = await import('../../src/components/category-drawer/colours.ts');

type N = ReactElement<Record<string, unknown>>;
function nodes(t: ReactNode): N[] { if (Array.isArray(t)) return t.flatMap(nodes); if (!t || typeof t !== 'object' || !('props' in t)) return []; const n = t as N; return [n, ...nodes(n.props.children as ReactNode)]; }
function text(t: ReactNode): string { if (t === null || t === undefined || typeof t === 'boolean') return ''; if (typeof t === 'string' || typeof t === 'number') return String(t); if (Array.isArray(t)) return t.map(text).join(''); return text((t as N).props.children as ReactNode); }
const cls = (n: N) => String(n.props.className ?? '').split(/\s+/);
const attr = (ns: N[], a: string) => ns.filter((n) => n.props[a] !== undefined && n.props[a] !== false);

const TODAY = '2027-06-20';
const CATS = new Map([
  ['item-category', { name: 'Dzieci - inne (invented)', colorGroup: 'dzieci' as const }],
  ['piece-category', { name: 'Podróże (invented)', colorGroup: 'osobiste' as const }],
  ['split-part', { name: 'Serwis (invented)', colorGroup: 'auto' as const }],
  ['retired', { name: 'Stara kategoria (invented, retired)', colorGroup: 'rozrywka' as const }],
]);
type Pinned = { r: ListRow; part?: string | null };
function screenOf(kind: 'wydatek' | 'wplyw', planMinor: number, pinned: Pinned[], refunds: PreviousPlanItem['refunds'] = [], categoryId = 'item-category') {
  const item: PreviousPlanItem = { id: 'item', name: 'Invented item', categoryId, kind, suggestion: false, payments: [{ month: 5, amountMinor: planMinor }], refunds };
  const rows = pinned.map((p) => p.r);
  const pins = pinned.map((p) => pin(p.r.id, 'item', p.part ?? null, kind));
  const view = itemView({ planYear: 2027, item }, { today: TODAY, rows, pins })!;
  return buildItemScreen({ item, view, today: TODAY, rows, pins: pins.map((p) => ({ transactionId: p.transactionId, part: p.part })), categories: CATS });
}
function render(screen: ReturnType<typeof screenOf>): N[] {
  h.slots = []; h.cursor = 0;
  return nodes(ItemScreenView({ itemId: 'item', pinCount: screen.pieces.length, backHref: '/back', editHref: '/edit', screen }));
}
const d = (id: string, minor: number, extra: Partial<ListRow> = {}) => ({ r: row(id, minor, 'DBIT', { resolvedDate: '2027-05-10', ...extra }) });
const c = (id: string, minor: number, extra: Partial<ListRow> = {}) => ({ r: row(id, minor, 'CRDT', { resolvedDate: '2027-05-11', ...extra }) });
// The over-plan red is the `alarm` token since standard step 0.1 (AC4: #A93425 → alarm). B3c `NDjC5`, `e77b2v`.
const OVER_RED = /\b(?:bg|text)-alarm\b/;
// Standard wave B (AC50, B3): the bar is the ProgressBar primitive. Its plan share is the `plan` part (`--progress-fill`
// of the bar's width), its excess the `excess` part (`--progress-excess`, the rest of the width), and their colours come
// from `progress.css` by `data-kind` and `data-excess` — read here from the stylesheet, not assumed.
const PROGRESS_CSS = readFileSync(join(import.meta.dirname, '../../src/components/standard/progress.css'), 'utf8');
function cssBackground(selector: string): string | undefined {
  const at = PROGRESS_CSS.indexOf(`${selector} {`);
  return at < 0 ? undefined : /background:\s*([^;]+);/.exec(PROGRESS_CSS.slice(at))?.[1]?.trim();
}
function bar(ns: N[]) {
  const element = ns.find((n) => typeof n.type === 'function' && (n.type as { name: string }).name === 'ProgressBar');
  expect(element, 'the item progress bar').toBeDefined();
  const drawn = nodes((element!.type as (p: unknown) => ReactNode)(element!.props));
  const root = drawn.find((n) => n.props.role === 'progressbar')!;
  const part = (name: string) => drawn.find((n) => n.props['data-part'] === name);
  const fill = (n: N | undefined, v: string) => Number((n?.props.style as Record<string, number> | undefined)?.[v]);
  return { kind: root.props['data-kind'] as string, plan: part('plan'), excess: part('excess'), fill, drawn };
}

beforeEach(() => { vi.stubGlobal('React', { createElement }); vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) }); });
afterEach(() => { vi.unstubAllGlobals(); });

describe('AC16 category pills on the item screen', () => {
  it('AC16 the item pill under its name: group tint, group dot, name in ink 13 px, radius 14, padding 6/11; no plain grey line', () => {
    const ns = render(screenOf('wydatek', 400000, [d('a', 100000)]));
    const [pill] = attr(ns, 'data-item-category');
    expect(pill).toBeDefined();
    const k = cls(pill!);
    for (const want of tintClasses('dzieci').split(' ')) expect(k).toContain(want);
    // Standard wave B (AC51/AC52): 13 px is `t-small` (13 px), radius 14 is `radius-card` (14 px); same values as tokens.
    expect(k).toEqual(expect.arrayContaining(['text-ink', 't-small', 'rounded-card', 'px-[11px]', 'py-1.5']));
    expect(k).not.toContain('text-ink-muted');
    const dot = nodes(pill!.props.children as ReactNode).find((n) => cls(n).includes(dotClass('dzieci')));
    expect(dot, 'a dot in the item category group colour').toBeDefined();
    expect(text(pill!)).toBe('Dzieci - inne (invented)');
    // The pill directly follows the name.
    const all = ns; const name = all.findIndex((n) => n.type === 'h1'); const at = all.indexOf(pill!);
    expect(at).toBeGreaterThan(name);
  });

  it('AC16 each pinned row reads „{date} · [pill]”: pill radius 10, padding 3/8, a 6 px dot, tint background, ink text', () => {
    const ns = render(screenOf('wydatek', 400000, [d('a', 100000, { resolvedDate: '2027-05-14' })]));
    const [pill] = attr(ns, 'data-item-piece-category');
    expect(pill).toBeDefined();
    const k = cls(pill!);
    for (const want of tintClasses('osobiste').split(' ')) expect(k).toContain(want);
    // Standard wave B (AC52): a radius token; the standard gives pills `radius-full` (standard README, „Seven radii”),
    // so the 10 px pill corner is now full. Padding, dot, tint and ink are unchanged.
    expect(k).toEqual(expect.arrayContaining(['text-ink', 'rounded-full', 'px-2', 'py-[3px]']));
    const dot = nodes(pill!.props.children as ReactNode).find((n) => cls(n).includes(dotClass('osobiste')));
    expect(dot).toBeDefined();
    expect(cls(dot!)).toContain('size-1.5'); // 6 px
    expect(text(pill!)).toBe('Podróże (invented)');
    const meta = ns.find((n) => nodes(n.props.children as ReactNode).includes(pill!) && cls(n).includes('t-meta'))!; // AC51: the 10.5 px meta line is `t-meta`
    expect(text(meta)).toBe('14 maj · Podróże (invented)');
  });

  it('AC16 a split piece: „część podziału: [pill of the part’s category]”, the part’s group not the transaction’s', () => {
    const whole = row('s', 90000, 'DBIT', { resolvedDate: '2027-05-12', categoryId: 'piece-category', extraParts: [{ categoryId: 'split-part', amountMinor: 50000 }] });
    const ns = render(screenOf('wydatek', 400000, [{ r: whole, part: 'split-part' }]));
    const [pill] = attr(ns, 'data-item-piece-category');
    expect(text(pill!)).toBe('Serwis (invented)');
    for (const want of tintClasses('auto').split(' ')) expect(cls(pill!)).toContain(want);
    const meta = ns.find((n) => nodes(n.props.children as ReactNode).includes(pill!) && cls(n).includes('t-meta'))!; // AC51: the 10.5 px meta line is `t-meta`
    expect(text(meta)).toBe('12 maj · część podziału: Serwis (invented)');
  });

  it('AC16 every pinned row has its own pill, the counted and the not-counted', () => {
    const ns = render(screenOf('wydatek', 400000, [d('a', 100000), c('b', 20000, { categoryId: 'split-part' }), d('x', 5000, { excludedFromTotals: true, categoryId: 'retired' })]));
    const pills = attr(ns, 'data-item-piece-category');
    expect(pills.map((p) => text(p)).sort()).toEqual(['Podróże (invented)', 'Serwis (invented)', 'Stara kategoria (invented, retired)']);
    expect(pills.map((p) => p.props['data-item-piece-category']).sort()).toEqual(['auto', 'osobiste', 'rozrywka']);
  });

  it('AC16 impl report: no category reads „Bez kategorii” in nieskat; a missing one „Nieznana kategoria” in neutral', () => {
    const s = screenOf('wydatek', 400000, [d('a', 100000, { categoryId: null }), d('b', 100000, { categoryId: 'gone' })], [], 'gone-too');
    expect(s.category).toBe('Nieznana kategoria');
    expect(s.categoryGroup).toBe('neutral');
    const byId = Object.fromEntries(s.pieces.map((p) => [p.transactionId, p.category]));
    expect(byId.a).toEqual({ name: 'Bez kategorii', colorGroup: 'nieskat' });
    expect(byId.b).toEqual({ name: 'Nieznana kategoria', colorGroup: 'neutral' });
  });

  it('AC16 the section heading reads „Planowane płatności”', () => {
    const ns = render(screenOf('wydatek', 400000, []));
    expect(ns.some((n) => n.type === 'section' && n.props['aria-label'] === 'Planowane płatności')).toBe(true);
    expect(ns.some((n) => n.type === 'section' && n.props['aria-label'] === 'Płatności')).toBe(false);
    expect(ns.some((n) => n.props.title === 'PLANOWANE PŁATNOŚCI')).toBe(true);
  });
});

describe('AC17a/AC17b drawn', () => {
  it('AC17a an expense over plan: plan share in the status colour, the excess in the over-plan red, caption red', () => {
    const ns = render(screenOf('wydatek', 400000, [d('a', 445000)]));
    const b = bar(ns);
    expect(b.plan).toBeDefined();
    expect(b.fill(b.plan, '--progress-fill')).toBeCloseTo(400000 / 445000, 6);
    // zrealizowana: the status colour (#6FAE8C, a token since standard 0.1, AC4)
    expect(b.kind).toBe('done');
    expect(cssBackground('.progress[data-kind="done"] > .progress__fill')).toBe('var(--color-done)');
    expect(b.excess?.props['data-excess']).toBe('expense');
    expect(cssBackground('.progress__fill[data-part="excess"][data-excess="expense"]')).toBe('var(--color-alarm)');
    expect(b.fill(b.plan, '--progress-fill') + b.fill(b.excess, '--progress-excess')).toBeCloseTo(1, 9); // the rest of the width
    const caption = ns.find((n) => text(n) === 'przekroczono o 450 zł' && n.type === 'span')!;
    expect(cls(caption).join(' ')).toMatch(OVER_RED);
  });

  it('AC17a under plan: no excess drawn, caption not red', () => {
    const ns = render(screenOf('wydatek', 400000, [d('a', 100000)]));
    expect(attr(ns, 'data-item-bar-excess')).toHaveLength(0);
    expect(bar(ns).excess, 'no excess part in the bar').toBeUndefined();
    expect(bar(ns).fill(bar(ns).drawn.find((n) => cls(n).includes('progress__fill')), '--progress-fill')).toBeCloseTo(100000 / 400000, 6);
    expect(ns.some((n) => OVER_RED.test(cls(n).join(' ')))).toBe(false);
  });

  it('ruling: a wpływ over plan draws no red; the excess and „ponad plan” in the inflow colour', () => {
    const ns = render(screenOf('wplyw', 400000, [c('a', 445000)]));
    expect(ns.some((n) => OVER_RED.test(cls(n).join(' ')))).toBe(false);
    const b = bar(ns);
    expect(b.excess?.props['data-excess']).toBe('income');
    expect(cssBackground('.progress__fill[data-part="excess"][data-excess="income"]')).toBe('var(--color-accent)');
    expect(b.fill(b.excess, '--progress-excess')).toBeGreaterThan(0);
    const caption = ns.find((n) => text(n) === 'ponad plan +450 zł' && n.type === 'span')!;
    expect(cls(caption)).toContain('text-accent');
  });

  it('AC17b the row under a hairline: wpłynęło left in ink-muted, saldo right; positive in the inflow colour', () => {
    const ns = render(screenOf('wydatek', 400000, [d('a', 445000), c('r', 620000)]));
    const [rowEl] = attr(ns, 'data-item-inflows');
    expect(rowEl).toBeDefined();
    const kids = nodes(rowEl!.props.children as ReactNode).filter((n) => n.type === 'span');
    expect(text(kids[0]!)).toBe('wpłynęło +6 200 zł');
    expect(cls(kids[0]!)).toContain('text-ink-muted');
    const saldo = attr(ns, 'data-item-saldo')[0]!;
    expect(text(saldo)).toBe('saldo +1 750 zł');
    expect(cls(saldo)).toContain('text-accent');
    // hairline right before the row
    const progress = attr(ns, 'data-item-progress')[0]!;
    const inside = nodes(progress.props.children as ReactNode);
    const hair = inside.findIndex((n) => cls(n).includes('h-px'));
    expect(hair).toBeGreaterThan(-1);
    expect(hair).toBeLessThan(inside.indexOf(rowEl!));
  });

  it('AC17b negative and zero saldo in ink', () => {
    for (const pinned of [[d('a', 200000), c('r', 30000)], [d('a', 30000), c('r', 30000)]]) {
      const saldo = attr(render(screenOf('wydatek', 400000, pinned)), 'data-item-saldo')[0]!;
      expect(cls(saldo)).toContain('text-ink');
      expect(cls(saldo)).not.toContain('text-accent');
    }
  });

  it('AC17b no CRDT and no planned refund: no row and no hairline', () => {
    const ns = render(screenOf('wydatek', 400000, [d('a', 200000)]));
    expect(attr(ns, 'data-item-inflows')).toHaveLength(0);
    expect(nodes(attr(ns, 'data-item-progress')[0]!.props.children as ReactNode).some((n) => cls(n).includes('h-px'))).toBe(false);
  });

  it('AC17b no „zwroty” anywhere on the screen', () => {
    const ns = render(screenOf('wydatek', 400000, [d('a', 200000), c('r', 30000)], [{ month: 7, amountMinor: 50000 }]));
    expect(text(attr(ns, 'data-item-progress')[0]!)).not.toMatch(/zwroty/);
  });
});

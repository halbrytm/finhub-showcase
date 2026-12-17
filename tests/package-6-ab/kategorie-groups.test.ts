/**
 * Package 6 A, AC2: „The category list on that screen [Więcej → Kategorie] shall be grouped by colour group, in the
 * groups, order and headings the category screen (K1) uses for categorising a transaction.”
 *
 * K1's groups are the 13 colour groups in `COLOR_GROUP_LABELS` order, each headed by its Polish label, empty groups
 * left out (frames K1–K3; `sheet.tsx` maps the drawer's list through the same function). The order *inside* a group
 * is not named by AC2 („in the groups, order and headings” reads as the groups' order); this file asserts only that
 * grouping does not reshuffle the screen's own order. Invented data only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { COLOR_GROUP_LABELS, groupByColour, type CategoryEntry } from '../../supabase/functions/_shared/categories/kategorie.ts';

vi.mock('@/app/(app)/wiecej/kategorie/actions', () => ({ addCategory: vi.fn(), deactivateCategory: vi.fn(), renameCategory: vi.fn(), restoreCategory: vi.fn() }));
vi.mock('next/cache', () => ({ refresh: vi.fn(), revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/lib/usage/actions', () => ({ actionContext: () => ({}), currentScreen: () => 'x', elapsed: () => 0, trackAction: vi.fn(), useUsageError: () => {} }));
vi.mock('@/components/navigation-provider', () => ({ useHeldWait: () => {}, useNavigate: () => ({ push: vi.fn() }), useNavigationActions: () => ({ noteLinkNavigation: vi.fn() }) }));

beforeEach(() => vi.stubGlobal('React', { createElement }));
afterEach(() => vi.unstubAllGlobals());

const entry = (id: string, name: string, colorGroup: string, active = true): CategoryEntry =>
  ({ id, name, active, isOwnTransfer: false, colorGroup, monthCount: 0, yearCount: 0, pairCount: 0 });

// Deliberately out of group order, and with a later group first, so a list that is not regrouped fails.
const ENTRIES = [
  entry('n1', 'Inny neutralny', 'neutral'),
  entry('c2', 'Żywność', 'codzienne'),
  entry('o1', 'Lokata', 'oszczednosci'),
  entry('d1', 'Czynsz', 'dom'),
  entry('c1', 'Apteka', 'codzienne'),
  entry('s1', 'Inne wydatki', 'nieskat'),
  entry('p1', 'Pensja', 'przychody'),
  entry('pl1', 'Raty', 'platnosci', false),
];

describe('package-6 AC2 groupByColour (the grouping K1 and Kategorie share)', () => {
  it('AC2 groups in COLOR_GROUP_LABELS order with its labels, empty groups left out', () => {
    const groups = groupByColour(ENTRIES);
    const order = COLOR_GROUP_LABELS.map(([slug]) => slug).filter((slug) => ENTRIES.some((e) => e.colorGroup === slug));
    expect(groups.map((g) => g.slug)).toEqual(order);
    expect(groups.map((g) => g.slug)).toEqual(['codzienne', 'dom', 'platnosci', 'nieskat', 'przychody', 'oszczednosci', 'neutral']);
    expect(groups.map((g) => g.label)).toEqual(['Codzienne', 'Dom', 'Płatności', 'Inne', 'Przychody', 'Oszczędności', 'Neutralne']);
    for (const group of groups) expect(group.label).toBe(new Map(COLOR_GROUP_LABELS).get(group.slug));
  });

  it('AC2 every category in exactly one group, its own; the given order kept inside a group', () => {
    const groups = groupByColour(ENTRIES);
    expect(groups.flatMap((g) => g.categories).map((c) => c.id).sort()).toEqual(ENTRIES.map((e) => e.id).sort());
    for (const group of groups) for (const c of group.categories) expect(c.colorGroup).toBe(group.slug);
    expect(groups.find((g) => g.slug === 'codzienne')!.categories.map((c) => c.id)).toEqual(['c2', 'c1']);
  });

  it('AC2 an empty list gives no groups, and the input is not mutated', () => {
    expect(groupByColour([])).toEqual([]);
    const copy = [...ENTRIES];
    groupByColour(ENTRIES);
    expect(ENTRIES).toEqual(copy);
  });
});

describe('package-6 AC2 the Kategorie list renders the groups', () => {
  async function html(entries: CategoryEntry[]) {
    const { CategoryList } = await import('../../src/app/(app)/wiecej/kategorie/category-list.tsx');
    return renderToStaticMarkup(createElement(CategoryList, { entries, month: '2027-06', year: 2027 }));
  }

  it('AC2 sections in K1’s order, each headed by K1’s label, every row inside its own group (inactive ones too)', async () => {
    const markup = await html(ENTRIES);
    const doc = new DOMParserLite(markup);
    const sections = doc.sections();
    expect(sections.map((s) => s.group)).toEqual(['codzienne', 'dom', 'platnosci', 'nieskat', 'przychody', 'oszczednosci', 'neutral']);
    expect(sections.map((s) => s.heading)).toEqual(['Codzienne', 'Dom', 'Płatności', 'Inne', 'Przychody', 'Oszczędności', 'Neutralne']);
    expect(sections.find((s) => s.group === 'codzienne')!.ids).toEqual(['c2', 'c1']);
    expect(sections.find((s) => s.group === 'platnosci')!.ids).toEqual(['pl1']);
    expect(sections.flatMap((s) => s.ids).sort()).toEqual(ENTRIES.map((e) => e.id).sort());
  });

  it('AC2 the heading uses the same section-label style as the drawer’s K1 heading', async () => {
    const { SECTION_LABEL } = await import('../../src/components/category-drawer/sheet.tsx');
    const markup = await html(ENTRIES);
    for (const cls of SECTION_LABEL.split(' ')) expect(markup).toMatch(new RegExp(`<h2 class="[^"]*${cls.replace(/[[\]().]/g, '\\$&')}`));
  });
});

/** A tiny reader for the static markup: the sections' data-group, their h2 text and their rows' ids, in order. */
class DOMParserLite {
  constructor(private readonly markup: string) {}
  sections() {
    const parts = this.markup.split('<section').slice(1);
    return parts.map((part) => ({
      group: /data-group="([^"]+)"/.exec(part)![1]!,
      heading: /<h2[^>]*>([^<]*)<\/h2>/.exec(part)![1]!,
      ids: [...part.matchAll(/data-category-id="([^"]+)"/g)].map((m) => m[1]!),
    }));
  }
}

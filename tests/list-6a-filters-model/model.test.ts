/** #111a (/cto, light tier): the filters screen's model, from spec §4.3–§4.7. Pure. */
import { describe, expect, it } from 'vitest';
import { NO_FILTERS } from '../../supabase/functions/_shared/transactions/filter.ts';
import { activeFilterCount, applyFromScreen, categoryFieldLabel, clearFilters, SORT_OPTIONS } from '../../src/lib/transakcje/filters-screen.ts';
import { clearPicks, doneLabel, pickerModel, togglePick } from '../../src/lib/transakcje/category-picker.ts';
import type { ListQuery } from '../../src/lib/transakcje/query.ts';
import type { CategoryChoices } from '../../src/lib/transakcje/category-choices.ts';

const base: ListQuery = { month: '2026-08', filters: { ...NO_FILTERS }, sort: 'chronologicznie', oneMonth: false };
const q = (filters: Partial<ListQuery['filters']>, rest: Partial<ListQuery> = {}): ListQuery => ({ ...base, ...rest, filters: { ...NO_FILTERS, ...filters } });

describe('AC10: the counter (§4.4)', () => {
  it('counts each filter once and nothing else', () => {
    expect(activeFilterCount(base, false)).toBe(0);
    expect(activeFilterCount(q({ direction: 'debit' }), false)).toBe(1);
    expect(activeFilterCount(q({ accounts: ['a', 'b', 'gotowka'] }), false)).toBe(1);
    expect(activeFilterCount(q({ accountId: 'a', accounts: ['b'] }), false)).toBe(1);
    expect(activeFilterCount(q({ categories: ['x', 'y'] }), false)).toBe(1);
    expect(activeFilterCount(q({ categoryId: 'x' }), false)).toBe(1);
    expect(activeFilterCount(q({ fromMinor: 10000 }), false)).toBe(1);
    expect(activeFilterCount(q({ toMinor: 10000 }), false)).toBe(1);
    expect(activeFilterCount(q({ fromMinor: 1, toMinor: 2 }), false)).toBe(1);
    expect(activeFilterCount(q({ withComment: true, uncategorised: true, ownOnly: true }), false)).toBe(3);
    expect(activeFilterCount(q({}, { changed: true }), false)).toBe(0);
    expect(activeFilterCount(q({}, { changed: true }), true)).toBe(1);
    expect(activeFilterCount(q({}, { gaps: true }), false)).toBe(1);
    expect(activeFilterCount(q({ query: 'biedronka' }, { sort: 'kwota-malejaco', oneMonth: true }), true)).toBe(0);
    expect(activeFilterCount(q({ direction: 'credit', accounts: ['a'], categories: ['x'], fromMinor: 1, withComment: true, uncategorised: true, ownOnly: true }, { changed: true, gaps: true }), true)).toBe(9);
  });
});

describe('AC18 and §4.3: Wyczyść and applying the screen', () => {
  it('Wyczyść resets every filter, keeps sort, search and month, leaves one-month mode', () => {
    const full = q({ query: 'zabka', direction: 'debit', accounts: ['a'], accountId: 'a', categoryId: 'x', categories: ['x'], fromMinor: 1, toMinor: 9, withComment: true, uncategorised: true, ownOnly: true }, { sort: 'kategorie', oneMonth: true, changed: true, gaps: true });
    const cleared = clearFilters(full);
    expect(activeFilterCount(cleared, true)).toBe(0);
    expect(cleared.sort).toBe('kategorie');
    expect(cleared.filters.query).toBe('zabka');
    expect(cleared.month).toBe('2026-08');
    expect(cleared.oneMonth).toBe(false);
    expect(cleared.changed ?? false).toBe(false);
    expect(cleared.gaps ?? false).toBe(false);
    expect(full.filters.direction).toBe('debit');
  });
  it('applying with no filter active drops zakres; with one active keeps it', () => {
    expect(applyFromScreen(q({}, { oneMonth: true }), false).oneMonth).toBe(false);
    expect(applyFromScreen(q({ categories: ['x'] }, { oneMonth: true }), false).oneMonth).toBe(true);
    expect(applyFromScreen(q({}, { oneMonth: true, changed: true }), true).oneMonth).toBe(true);
    expect(applyFromScreen(q({}, { oneMonth: true, changed: true }), false).oneMonth).toBe(false);
    expect(applyFromScreen(q({}, { sort: 'kwota-rosnaco' }), false).sort).toBe('kwota-rosnaco');
  });
});

describe('AC20 and AC22: sort options and the category picker', () => {
  it('four sort options in order with the spec text', () => {
    expect(SORT_OPTIONS.map((o) => [o.sort, o.title, o.subtitle])).toEqual([
      ['chronologicznie', 'Chronologicznie', 'cała historia, od najnowszych'],
      ['kategorie', 'Po kategoriach', 'wybrany miesiąc'],
      ['kwota-malejaco', 'Po kwocie — od największej', 'wybrany miesiąc'],
      ['kwota-rosnaco', 'Po kwocie — od najmniejszej', 'wybrany miesiąc'],
    ]);
  });
  const cats = Array.from({ length: 12 }, (_, i) => ({ id: `c${i}`, name: `Kat ${String.fromCharCode(76 - i)}`, colorGroup: (i % 2 ? 'dom' : 'codzienne') as never }));
  const choices: CategoryChoices = {
    categories: [...cats, { id: 'own', name: 'Przelew własny', colorGroup: 'nieistotne' as never }],
    frequent: ['c3', 'c1', 'c5', 'c7', 'c9', 'c11', 'c0', 'c2', 'c4'],
    frequentSharePercent: 50,
    nameOf: new Map([...cats.map((c) => [c.id, c.name] as const), ['own', 'Przelew własny'], ['old', 'Stara kategoria']]),
  };
  it('eight tiles, every active category in a group including own transfer, an inactive pick first and selected', () => {
    const m = pickerModel(choices, ['c3', 'old']);
    expect(m.frequent.map((t) => t.id)).toEqual(['c3', 'c1', 'c5', 'c7', 'c9', 'c11', 'c0', 'c2']);
    expect(m.frequent[0]!.selected).toBe(true);
    expect(m.groups.flatMap((g) => g.categories.map((c) => c.id)).sort()).toEqual([...cats.map((c) => c.id), 'own'].sort());
    expect(m.inactive).toEqual([{ id: 'old', name: 'Stara kategoria', selected: true }]);
    expect(m.categoryCount).toBe(13);
  });
  it('toggle, clear, footer and field label', () => {
    expect(togglePick(['a'], 'b')).toEqual(['a', 'b']);
    expect(togglePick(['a', 'b'], 'a')).toEqual(['b']);
    expect(clearPicks()).toEqual([]);
    expect(doneLabel([])).toBe('Gotowe');
    expect(doneLabel(['a', 'b'])).toBe('Gotowe · 2');
    expect(categoryFieldLabel([], choices)).toBe('Wszystkie kategorie');
    const label = categoryFieldLabel(['own', 'old', 'c1'], choices);
    expect(label.split(', ').sort()).toEqual(['Kat K', 'Przelew własny', 'Stara kategoria'].sort());
    expect(label.startsWith('Stara kategoria')).toBe(true);
  });
});

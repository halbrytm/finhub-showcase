import { describe, expect, it } from 'vitest';
import { parseListQuery } from '@/lib/transakcje/query';
import { addressWithMonth, emptyMessageOf, followedMonth, isNarrowed, jumpSearch, monthsOfDays, withoutMonth } from '@/lib/transakcje/stream-ui';

describe('list 4 screen rules from §4.1–4.3', () => {
  it('AC3: stays in September before August reaches the top, follows down and back up', () => {
    expect(followedMonth([{ month: '2026-09', top: -600 }, { month: '2026-08', top: 20 }], 0)).toBe('2026-09');
    expect(followedMonth([{ month: '2026-09', top: -620 }, { month: '2026-08', top: 0 }], 0)).toBe('2026-08');
    expect(followedMonth([{ month: '2026-09', top: -600 }, { month: '2026-08', top: 20 }], 0)).toBe('2026-09');
    expect(followedMonth([{ month: '2026-09', top: -600 }, { month: '2026-08', top: 64 }], 64)).toBe('2026-08');
    expect(followedMonth([], 0)).toBeNull();
  });
  it('AC36: follow changes only the month, preserves repeated filters and jump, and has stable stream identity', () => {
    const before = 'miesiac=2026-09&konto=a&konto=b&kategoria=c&skok=3&q=Invented';
    const after = addressWithMonth(before, '2026-08', '2026-10')!;
    expect(new URLSearchParams(after).get('miesiac')).toBe('2026-08');
    expect(new URLSearchParams(after).getAll('konto')).toEqual(['a', 'b']);
    expect(new URLSearchParams(after).get('skok')).toBe('3');
    expect(withoutMonth(new URLSearchParams(after))).toBe(withoutMonth(new URLSearchParams(before)));
    expect(addressWithMonth(after, '2026-08', '2026-10')).toBeNull();
    expect(addressWithMonth('q=Invented', '2026-10', '2026-10')).toBeNull();
    expect(new URLSearchParams(addressWithMonth('miesiac=bad&q=Invented', '2026-08', '2026-10')!).get('q')).toBe('Invented');
  });
  it('AC4: jump differs from follow and preserves filters while explicitly restarting identity', () => {
    const target = jumpSearch('konto=a&konto=b&kategoria=c&skok=2', '2026-09', '?miesiac=2026-08&skok=2');
    const params = new URLSearchParams(target);
    expect(params.get('miesiac')).toBe('2026-09');
    expect(params.getAll('konto')).toEqual(['a', 'b']);
    expect(params.get('kategoria')).toBe('c');
    expect(withoutMonth(params)).not.toBe(withoutMonth(new URLSearchParams('konto=a&konto=b&kategoria=c&skok=2')));
  });
  it('owner 2026-10-19: when the month on screen changes, zmienione leaves the address; other filters stay', () => {
    const before = 'miesiac=2026-09&zmienione=1&bez-pary=1&q=Invented&konto=a';
    const followed = new URLSearchParams(addressWithMonth(before, '2026-08', '2026-10')!);
    expect(followed.get('miesiac')).toBe('2026-08');
    expect(followed.has('zmienione')).toBe(false);
    expect(followed.get('bez-pary')).toBe('1');
    expect(followed.get('q')).toBe('Invented');
    expect(followed.get('konto')).toBe('a');
    // The same month: nothing is written, so the filter the member opened stays.
    expect(addressWithMonth(before, '2026-09', '2026-10')).toBeNull();
    const jumped = new URLSearchParams(jumpSearch('zmienione=1&bez-pary=1&skok=1', '2026-07', '?miesiac=2026-08&zmienione=1&skok=1'));
    expect(jumped.get('miesiac')).toBe('2026-07');
    expect(jumped.has('zmienione')).toBe(false);
    expect(jumped.get('bez-pary')).toBe('1');
  });
  it('AC5: a month spanning pages has one group; year boundaries stay separate', () => {
    const days = [{ date: '2027-01-31' }, { date: '2027-01-30' }, { date: '2026-12-31' }, { date: '2026-12-01' }];
    expect(monthsOfDays(days)).toEqual([{ month: '2027-01', days: days.slice(0, 2) }, { month: '2026-12', days: days.slice(2) }]);
    expect(monthsOfDays([])).toEqual([]);
  });
  it('empty states: every active filter narrows, while whitespace search and scope alone do not', () => {
    const now = new Date('2026-10-14T12:00:00Z');
    for (const params of [
      { q: 'Invented' }, { bez: '1' }, { konto: ['00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000002'] },
      { kategoria: '00000000-0000-0000-0000-000000000003' }, { wlasne: '1' }, { kierunek: 'wydatki' },
      { od: '0' }, { do: '0' }, { komentarz: '1' },
    ]) expect(isNarrowed(parseListQuery(params, now).filters)).toBe(true);
    expect(isNarrowed(parseListQuery({ q: '   ', zakres: 'miesiac' }, now).filters)).toBe(false);
  });
  it('empty states: empty history, no matches with recovery hint, empty one-month mode', () => {
    expect(emptyMessageOf(false, false, 0)).toEqual({ title: 'Brak transakcji', hint: null });
    expect(emptyMessageOf(false, true, 0)).toEqual({ title: 'Nic nie pasuje', hint: 'Zmień wyszukiwanie lub filtry.' });
    expect(emptyMessageOf(true, false, 0)).toEqual({ title: 'Brak transakcji w tym miesiącu', hint: null });
    expect(emptyMessageOf(true, true, 0)).toEqual({ title: 'Brak transakcji w tym miesiącu', hint: null });
    expect(emptyMessageOf(true, true, 7)).toEqual({ title: 'Nic nie pasuje', hint: 'Zmień wyszukiwanie lub filtry.' });
  });
});

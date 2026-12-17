import { describe, expect, it, vi, afterEach } from 'vitest';
import { enterFilters, enterPicker, openFilters, openPicker, withPending, handBack, listApplies, readFlow, writeFlow } from '@/lib/transakcje/filters-flow';

const now = new Date('2026-10-14T12:00:00Z');
const from = 'miesiac=2026-10&q=Invented';
const a = '11111111-1111-4111-8111-111111111111';
const b = '22222222-2222-4222-8222-222222222222';
const x = '33333333-3333-4333-8333-333333333333';
const y = '44444444-4444-4444-8444-444444444444';
const entered = () => enterFilters(openFilters(from, from), from).record;

describe('list-6 pending URL contract (§4.5)', () => {
  it('applies several filters and repeated accounts/categories without losing search or month', () => {
    const pending = `${from}&kierunek=wydatki&konto=${a}&konto=${b}&kategoria=${x}&kategoria=${y}&od=1000.5&do=2000`;
    const applied = new URLSearchParams(listApplies(withPending(entered(), pending), from, now, () => false)!);
    expect(applied.get('miesiac')).toBe('2026-10');
    expect(applied.get('q')).toBe('Invented');
    expect(applied.get('kierunek')).toBe('wydatki');
    expect(applied.getAll('konto')).toEqual([a, b]);
    expect(applied.getAll('kategoria')).toEqual([x, y]);
    expect(applied.get('od')).toBe('1000.5');
    expect(applied.get('do')).toBe('2000');
  });
  it('clearing the last filter drops one-month mode while keeping sort/search', () => {
    const origin = `${from}&zakres=miesiac&bez=1&sort=kwota-malejaco`;
    const record = enterFilters(openFilters(origin, origin), origin).record;
    const result = new URLSearchParams(listApplies(withPending(record, `${from}&zakres=miesiac&sort=kwota-malejaco`), origin, now, () => false)!);
    expect(result.has('zakres')).toBe(false);
    expect(result.get('sort')).toBe('kwota-malejaco');
    expect(result.get('q')).toBe('Invented');
  });
  it('§4.3 applying an unchanged screen with no filters still leaves one-month mode', () => {
    const origin = 'miesiac=2026-10&zakres=miesiac';
    const record = enterFilters(openFilters(origin, origin), origin).record;
    expect(listApplies(record, origin, now, () => false)).toBe('miesiac=2026-10');
  });
  it('does not apply on the wrong list or before entering/while a picker is open', () => {
    const opened = openFilters(from, `${from}&bez=1`);
    expect(listApplies(opened, from, now, () => false)).toBeNull();
    expect(listApplies(withPending(entered(), `${from}&bez=1`), 'miesiac=2026-09', now, () => false)).toBeNull();
    const child = openPicker(withPending(entered(), `${from}&bez=1`), `${from}&bez=1`);
    expect(listApplies(child, from, now, () => false)).toBeNull();
  });
  it('reload continues the pending screen; explicit picker Done hands categories to its parent', () => {
    const pending = `${from}&kategoria=x&kategoria=y`;
    const record = withPending(entered(), pending);
    expect(enterFilters(record, pending).hasList).toBe(true);
    const child = openPicker(entered(), from);
    expect(enterPicker(child, from).hasFilters).toBe(true);
    expect(enterFilters(handBack(withPending(child, pending)), from).pending).toBe(pending);
  });
  it('a different direct URL rejects an old record', () => {
    expect(enterFilters(entered(), 'miesiac=2026-09&bez=1').hasList).toBe(false);
    expect(enterPicker(openPicker(entered(), from), 'miesiac=2026-09').hasFilters).toBe(false);
  });
});

describe('untrusted/stale storage', () => {
  afterEach(() => vi.unstubAllGlobals());
  it.each(['{', 'null', '{}', '{"pending":9}'])('ignores malformed record %s', text => {
    vi.stubGlobal('window', { sessionStorage: { getItem: () => text } });
    expect(readFlow()).toBeNull();
  });
  it('does not crash when storage refuses access', () => {
    vi.stubGlobal('window', { sessionStorage: { getItem: () => { throw Error('denied'); }, setItem: () => { throw Error('denied'); }, removeItem: () => { throw Error('denied'); } } });
    expect(readFlow()).toBeNull();
    expect(() => writeFlow(entered())).not.toThrow();
    expect(() => writeFlow(null)).not.toThrow();
  });
});

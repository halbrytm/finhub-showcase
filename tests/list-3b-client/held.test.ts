import { describe, expect, it } from 'vitest';
import { heldOf, rangeOf, withOlder, withNewer, withRange, TOP_CURSOR, BOTTOM_CURSOR } from '@/lib/transakcje/held';
import type { PageView, RowView } from '@/lib/transakcje/view';
const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const row = (n: number): RowView => ({ id: id(n), resolvedDate: '2026-01-10', title: `Invented ${n}`, description: null, categoryName: null, colorGroup: null, accountName: 'Invented', accountColour: 'neutral' as RowView['accountColour'], pairedWith: null, amount: '−1,00 zł', pending: false, isNew: false, comment: null, cash: null, split: null, listedUnder: null });
const key = (n: number) => `2026-01-10_${id(n)}`;
const page = (ns: number[], next: string | null = null, previous: string | null = null, text = '−99,00 zł'): PageView => ({ rows: ns.map(row), next, previous, dayNets: { '2026-01-10': { text, outside: false } }, state: {} });
const ids = (held: ReturnType<typeof heldOf>) => held.rows.map(r => r.id);
describe('3b client held run — spec §4.1/§4.2/AC34', () => {
  it('pages both ways across tied dates without repeating rows and keeps the other edge', () => {
    const start = heldOf(page([6,5], key(5), key(6)));
    const older = withOlder(start, page([5,4,3], null, key(5)));
    const all = withNewer(older, page([8,7,6], key(6), null));
    expect(ids(all)).toEqual([8,7,6,5,4,3].map(id));
    expect(all.next).toBeNull(); expect(all.previous).toBeNull();
    expect(ids(withOlder(withNewer(start, page([8,7,6], key(6), null)), page([5,4,3], null, key(5))))).toEqual(ids(all));
  });
  it('range replacement deletes missing rows, inserts a new row in order, replaces rows and whole-day nets', () => {
    const start = heldOf(page([9,7,5,3,1], key(1), key(9)));
    const fresh = page([7,6,3], key(3), key(7), '−88,00 zł');
    fresh.rows[0] = { ...fresh.rows[0]!, categoryName: 'Invented fresh' };
    const result = withRange(start, fresh, key(7), key(3));
    expect(ids(result)).toEqual([9,7,6,3,1].map(id));
    expect(result.rows[1]!.categoryName).toBe('Invented fresh');
    expect(result.dayNets['2026-01-10']!.text).toBe('−88,00 zł');
    expect(result.next).toBe(key(1)); expect(result.previous).toBe(key(9));
  });
  it('range arriving after either page preserves the pages outside the requested range', () => {
    const start = heldOf(page([6,5,4], key(4), key(6)));
    const extended = withOlder(withNewer(start, page([9,8,7], key(7), null)), page([3,2,1], null, key(3)));
    expect(ids(withRange(extended, page([6,4]), key(6), key(4)))).toEqual([9,8,7,6,4,3,2,1].map(id));
  });
  it('a moved cash row returned inside the range is not also kept outside it', () => {
    const start = heldOf(page([9,7,5,3], key(3), key(9)));
    const fresh = page([7,5]); fresh.rows.push({ ...row(9), resolvedDate: '2026-01-09' });
    expect(ids(withRange(start, fresh, key(7), '2026-01-08_' + id(1)))).toEqual([7,5,9].map(id));
  });
  it('empty run has no range; bounded edges use inclusive held keys; completed edges admit newly synced rows', () => {
    expect(rangeOf(heldOf(page([])))).toBeNull();
    expect(rangeOf(heldOf(page([7,3], key(3), key(7))))).toEqual({ from: key(7), to: key(3) });
    const end = heldOf(page([7,3]));
    expect(rangeOf(end)).toEqual({ from: TOP_CURSOR, to: BOTTOM_CURSOR });
    expect(ids(withRange(end, page([9,7,3,1]), TOP_CURSOR, BOTTOM_CURSOR))).toEqual([9,7,3,1].map(id));
  });
  it('day net is the supplied whole-day net, not recomputed from held rows', () => {
    const result = withNewer(heldOf(page([5], null, key(5))), page([7,6], key(6), null, '−1000,00 zł'));
    expect(result.dayNets['2026-01-10']).toEqual({ text: '−1000,00 zł', outside: false });
  });
});

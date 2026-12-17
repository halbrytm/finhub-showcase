/** CZĘŚCI §7, AC64/65/68. Expected values are invented and derived from the spec. */
import { describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));
import { applyFilters, hasComment, matchesSearch, NO_FILTERS, type ListRow } from '../../supabase/functions/_shared/transactions/filter.ts';
import { toListRow, type ListRecord, type MonthData } from '../../src/lib/transakcje/data.ts';
import { buildPage } from '../../src/lib/transakcje/view.ts';
import { commentLineOf, partCommentOf } from '../../src/lib/transakcje/split-view.ts';

const make = (patch: Partial<ListRow> = {}): ListRow => ({
  id: 'invented-row', accountId: null, resolvedDate: '2026-11-03', amountMinor: 10000,
  currency: 'PLN', direction: 'DBIT', categoryId: 'remainder', categoryIsOwnTransfer: false,
  excludedFromTotals: false, merchantDisplay: 'Invented shop', descriptionRaw: null,
  extraParts: [{ categoryId: 'gift', amountMinor: 3000 }], comment: null, ...patch,
});
const ids = (rows: readonly ListRow[]) => rows.map(r => r.id);
const note = 'ŻÓŁĆ, Łódź; zażółć gęślą jaźń';

for (const part of ['gift', null]) describe(`part-comments-search ${part ?? 'remainder'}`, () => {
  it.each(['zolc', 'ŁÓDŹ', 'zazolc gesla jazn'])('AC64: part-only search folds Polish text: %s', query => {
    const row = make({ partComments: [{ part, body: note }] });
    expect(ids(applyFilters([row, make({ id: 'miss' })], { ...NO_FILTERS, query }))).toEqual(['invented-row']);
    expect(matchesSearch(row, 'lodz')).toBe(true);
  });
  it('AC65: a part-only comment counts; absent and blank bodies do not', () => {
    const rows = [make({ partComments: [{ part, body: 'invented note' }] }),
      make({ id: 'absent' }), make({ id: 'empty', partComments: [] }),
      make({ id: 'blank', comment: ' \n\t', partComments: [{ part, body: '\u00a0\t\n ' }] }),
      make({ id: 'whole', comment: 'whole only' })];
    expect(rows.map(hasComment)).toEqual([true, false, false, false, true]);
    expect(ids(applyFilters(rows, { ...NO_FILTERS, withComment: true }))).toEqual(['invented-row', 'whole']);
  });
});

it('AC64/65: all predicates AND with search and a part-only comment', () => {
  const row = make({ partComments: [{ part: 'gift', body: '#chrzciny' }] });
  expect(ids(applyFilters([row], { ...NO_FILTERS, query: '#CHRZCINY', withComment: true, categories: ['gift'] }))).toEqual(['invented-row']);
  expect(applyFilters([row], { ...NO_FILTERS, query: '#chrzciny', direction: 'credit' })).toEqual([]);
  expect(applyFilters([row], { ...NO_FILTERS, query: 'absent', withComment: true })).toEqual([]);
});
it('AC64: whole and several matching parts still list once; blank search is no search', () => {
  const row = make({ comment: 'needle', partComments: [{ part: null, body: 'needle' }, { part: 'gift', body: 'needle' }] });
  expect(ids(applyFilters([row], { ...NO_FILTERS, query: 'needle' }))).toEqual(['invented-row']);
  const empty = make({ id: 'empty', merchantDisplay: null });
  expect(applyFilters([row, empty], { ...NO_FILTERS, query: '\t\n \u00a0 ' })).toEqual([row, empty]);
  expect(applyFilters([], { ...NO_FILTERS, query: 'needle', withComment: true })).toEqual([]);
});
it.each(['%', '_', '\\', '#'])('AC64: %s remains literal in part text', query => {
  expect(ids(applyFilters([make({ partComments: [{ part: 'gift', body: `a${query}b` }] }), make({ id: 'miss' })], { ...NO_FILTERS, query }))).toEqual(['invented-row']);
});
it('§7: mapper preserves part keys separately from whole text (object, array or absent whole embed)', () => {
  const base: ListRecord = { id: 'mapped', account_id: null, transaction_date_resolved: '2026-11-03', amount_minor: 10000,
    currency: 'PLN', direction: 'DBIT', description_raw: null, merchant_display: 'Invented', category_id: 'remainder',
    excluded_from_totals: false, transaction_split_parts: [{ category_id: 'gift', amount_minor: 3000 }],
    transaction_part_comments: [{ part: null, body: 'remainder note' }, { part: 'gift', body: 'gift note' }] };
  for (const transaction_comments of [{ body: 'whole' }, [{ body: 'whole' }], null, undefined]) {
    const row = toListRow({ ...base, transaction_comments }, new Map());
    expect(row.comment).toBe(transaction_comments == null ? null : 'whole');
    expect(row.partComments).toEqual([{ part: null, body: 'remainder note' }, { part: 'gift', body: 'gift note' }]);
    // Compatibility with 2.3's consumer, not a verification of all AC78 cases.
    expect(partCommentOf(row, 'gift')).toBe('gift note');
    expect(partCommentOf(row, 'remainder')).toBe('remainder note');
  }
  expect(toListRow({ ...base, transaction_part_comments: undefined }, new Map()).partComments).toEqual([]);
});
it.each([null, 'whole text'])('AC68: unfiltered rendered row shows only whole comment %s, even when found by a part', body => {
  const row = make({ comment: body, partComments: [{ part: null, body: 'secret remainder' }, { part: 'gift', body: 'secret gift' }] });
  const data: MonthData = { rows: [row], pendingIds: [], newIds: [], categories: [], accounts: [],
    comments: body === null ? {} : { [row.id]: { body, author: 'Ty', stamp: 'invented stamp', updatedAt: '2026-11-03T10:00:00Z' } } };
  for (const filters of [NO_FILTERS, { ...NO_FILTERS, query: 'secret gift', withComment: true }]) {
    const shown = buildPage(data, filters, null).rows;
    expect(shown).toHaveLength(1);
    expect(shown[0]!.partComment).toBeUndefined();
    expect(commentLineOf(shown[0]!)).toBe(body);
  }
});

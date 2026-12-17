import { describe, expect, it } from 'vitest';
import { prefillLine, prefillPlan, type PrefillContext } from '../../supabase/functions/_shared/budget/prefill.ts';
import type { LineMode } from '../../supabase/functions/_shared/budget/types.ts';
import { baseFlowsOfYear } from '../../supabase/functions/_shared/budget/pieces.ts';
import { context, oldLine, oldPlan, requireLine, row, twelve, months } from './fixtures';

function fill(c: PrefillContext, mode: LineMode = 'average') {
  return requireLine(prefillLine(c, { kind: 'category', categoryId: 'expense', mode, refund: null }));
}
function planFill(c: PrefillContext) {
  const p = prefillPlan(c);
  if (p.kind === 'mixed-currencies') throw new Error('Expected PLN plan');
  return p;
}

describe('AC43 AC44 base net and complete months', () => {
  it('AC43 excludes pinned, flagged, outside-totals and foreign-year pieces; expands a partially pinned split', () => {
    const rows = [row('split', 1, 15000, 'DBIT', { extraParts: [{ categoryId: 'part', amountMinor: 5000 }] }),
      row('credit', 1, 2000, 'CRDT'), row('pin', 1, 900000), row('flag', 1, 800000),
      row('excluded', 1, 700000, 'DBIT', { excludedFromTotals: true }),
      row('own', 1, 600000, 'DBIT', { categoryIsOwnTransfer: true }),
      row('paired', 1, 500000, 'DBIT', { paired: true }),
      row('wrong-year', 1, 400000, 'DBIT', { resolvedDate: '2025-01-01' })];
    const c = context(rows);
    c.categories = [...c.categories, { id: 'part', side: 'wydatki' }];
    c.previousYear = { ...c.previousYear, sides: new Map([['expense', 'wydatki'], ['part', 'wydatki']]),
      pins: [{ transactionId: 'split', part: 'part', itemId: 'invented-item', itemKind: 'wydatek' },
        { transactionId: 'pin', part: null, itemId: 'invented-item', itemKind: 'wydatek' }],
      flags: [{ transactionId: 'flag', part: null }] };
    // January base = 10000 remainder - 2000 refund = 8000; other 11 complete months = 0.
    expect(fill(c).months.map(m => m.amountMinor)).toEqual(twelve(1000));
    const seasonal = fill(c, 'last_year');
    expect(seasonal.months.map(m => m.amountMinor)).toEqual([8000, ...Array(11).fill(0)]);
    const flows = baseFlowsOfYear(c.previousYear, 2026)[0];
    expect(flows).toBeInstanceOf(Map);
    if (!(flows instanceof Map)) throw new Error('Expected base flows');
    expect(flows.get('expense')).toMatchObject({ debitMinor: 10000, creditMinor: 2000 });
    expect(flows.has('part')).toBe(false);
  });
  it.each(['2026-03-01', '2026-03-31'])('AC43 month has not ended on %s: use prior plan, not partial actuals', today => {
    const c = context([row('jan', 1, 1000), row('feb', 2, 3000), row('partial', 3, 999999)], {
      today, previousPlan: oldPlan({ lines: [oldLine('expense', twelve(5000))] }) });
    expect(fill(c, 'last_year').months.map(m => m.amountMinor)).toEqual([1000, 3000, ...Array(10).fill(5000)]);
    // (1000 + 3000 + 10*5000)/12 = 4500 grosze, a rounding tie.
    expect(fill(c).months.map(m => m.amountMinor)).toEqual(twelve(5000));
  });
  it('AC43 missing prior line uses complete-month average, including complete empty months', () => {
    const c = context([row('jan', 1, 9000), row('unfinished', 4, 900000)], { today: '2026-04-01', previousPlan: oldPlan({ lines: [] }) });
    expect(fill(c, 'last_year').months.map(m => m.amountMinor)).toEqual([9000, 0, 0, ...Array(9).fill(3000)]);
    expect(fill(c).months.map(m => m.amountMinor)).toEqual(twelve(3000));
  });
  it('AC44 uses the same month, not an average, and January in Y makes December complete', () => {
    const c = context(Array.from({ length: 12 }, (_, i) => row(`m-${i}`, i + 1, (i + 1) * 1000)));
    expect(fill(c, 'last_year').months.map(m => m.amountMinor)).toEqual(Array.from({ length: 12 }, (_, i) => (i + 1) * 1000));
    expect(fill(c).months.map(m => m.amountMinor)).toEqual(twelve(7000));
  });
  it.each([[500, 'DBIT', 1000], [500, 'CRDT', -1000], [499, 'DBIT', 0], [499, 'CRDT', 0], [501, 'CRDT', -1000]] as const)(
    'AC43 rounds %i %s to %i once at 10 zł', (amount, direction, expected) => {
      const c = context(Array.from({ length: 12 }, (_, i) => row(`m-${i}`, i + 1, amount, direction)));
      expect(fill(c).months.map(m => m.amountMinor)).toEqual(twelve(expected));
    });
  it('AC43 keeps fractional fallback averages exact until final rounding (no double rounding)', () => {
    // Complete values 0,999 -> 499.5. Rounding inputs first gives 0,1000 -> 500 -> 1000.
    const c = context([row('feb', 2, 999)], { today: '2026-03-01' });
    expect(fill(c).months.map(m => m.amountMinor)).toEqual(twelve(0));
  });
  it('AC43 handles a 15-digit amount without floating-point multiplication', () => {
    const c = context(Array.from({ length: 12 }, (_, i) => row(`m-${i}`, i + 1, 999999999999499)));
    expect(fill(c).months.map(m => m.amountMinor)).toEqual(twelve(999999999999000));
  });
  it('AC43 uses Y orientation if a counted category changes sides between years', () => {
    const c = context([row('jan', 1, 12000)], { categories: [{ id: 'expense', side: 'przychody' }] });
    expect(fill(c).months.map(m => m.amountMinor)).toEqual(twelve(-1000));
    c.previousYear = { ...c.previousYear, sides: new Map([['expense', 'przychody']]) };
    c.categories = [{ id: 'expense', side: 'wydatki' }];
    expect(fill(c).months.map(m => m.amountMinor)).toEqual(twelve(1000));
  });
  it('AC43 empty complete history is zero; no complete month with prior line uses plan values', () => {
    expect(fill(context()).months).toEqual(months());
    expect(fill(context([], { today: '2026-01-01', previousPlan: oldPlan({ lines: [oldLine('expense', twelve(5000))] }) })).months).toEqual(months(twelve(5000)));
  });
  it('declared no-history policy: refuses no complete month and no prior category line', () => {
    expect(() => fill(context([], { today: '2026-01-31' }))).toThrow(/nothing to average/);
  });
  it('declared currency policy: complete foreign month returns no plan; unfinished foreign month does not contaminate prefill', () => {
    const c = context([row('foreign', 2, 1000, 'CRDT', { currency: 'EUR' }), row('jan', 1, 5000)], { today: '2026-02-28' });
    expect(fill(c).months.map(m => m.amountMinor)).toEqual(twelve(5000));
    c.today = '2026-03-01';
    expect(prefillPlan(c)).toEqual({ kind: 'mixed-currencies', months: [2] });
  });
});

describe('AC45 refunded prefill', () => {
  it.each(['average', 'last_year'] as const)('inherits p/n and %s mode, separates DBIT and CRDT rather than applying p', mode => {
    const rows = [row('jan-d', 1, 12000), row('jan-c', 1, 6000, 'CRDT'), row('feb-d', 2, 24000), row('feb-c', 2, 18000, 'CRDT'),
      row('flag-credit', 1, 999000, 'CRDT'), row('pin-debit', 2, 999000)];
    const c = context(rows, { previousPlan: oldPlan({ lines: [oldLine('expense', twelve(4000), { mode, refund: { percent: 7, delay: 6 } })] }) });
    c.previousYear = { ...c.previousYear, flags: [{ transactionId: 'flag-credit', part: null }],
      pins: [{ transactionId: 'pin-debit', part: null, itemId: 'invented-item', itemKind: 'wydatek' }] };
    const line = planFill(c).lines[0]!;
    expect(line.refund).toEqual({ percent: 7, delay: 6 });
    expect(line.mode).toBe(mode);
    expect(line.months).toEqual(mode === 'average' ? months(twelve(3000), twelve(2000)) :
      months([12000, 24000, ...Array(10).fill(0)], [6000, 18000, ...Array(10).fill(0)]));
  });
  it('AC45 not-complete months take old amount and old refund, not their net or formula', () => {
    const c = context([row('jan-d', 1, 10000), row('jan-c', 1, 3000, 'CRDT'), row('partial', 2, 999000)], {
      today: '2026-02-01', previousPlan: oldPlan({ lines: [oldLine('expense', twelve(8000), {
        mode: 'last_year', refund: { percent: 50, delay: 1 }, months: months(twelve(8000), twelve(2000)) })] }) });
    expect(planFill(c).lines[0]!.months).toEqual(months([10000, ...Array(11).fill(8000)], [3000, ...Array(11).fill(2000)]));
  });
  it('refuses a Przychody category requested as refunded (§4.4)', () => {
    const c = context([], { categories: [{ id: 'expense', side: 'przychody' }] });
    expect(() => prefillLine(c, { kind: 'category', categoryId: 'expense', mode: 'average', refund: { percent: 50, delay: 1 } })).toThrow(/only a Wydatki/);
  });
});

describe('AC47 AC48 plan assembly', () => {
  it('AC47 gathers only low-total Wydatki, includes negative and zero; Drobne sums rounded members', () => {
    const categories = [{ id: 'expense', side: 'wydatki' }, { id: 'large', side: 'wydatki' },
      { id: 'negative', side: 'wydatki' }, { id: 'zero', side: 'wydatki' },
      { id: 'income', side: 'przychody' }, { id: 'outside', side: 'poza_planem' }] as const;
    const c = context([row('small', 1, 24000), row('large', 1, 36000, 'DBIT', { categoryId: 'large' }),
      row('negative', 1, 12000, 'CRDT', { categoryId: 'negative' }), row('income', 1, 12000, 'CRDT', { categoryId: 'income' })], { categories });
    c.previousYear = { ...c.previousYear, sides: new Map(categories.map(c => [c.id, c.side])) };
    const p = planFill(c);
    expect(p.drobneMembers).toEqual(['expense', 'negative', 'zero']);
    expect(p.lines.map(l => l.categoryId)).toEqual(['large', 'income', null]);
    expect(p.lines[2]!.months).toEqual(months(twelve(1000)));
    expect(p.lines[0]!.months).toEqual(months(twelve(3000)));
    expect(p.items).toEqual([]);
  });
  it('AC47 Drobne sums individually rounded member prefills, not rounded aggregate actuals', () => {
    const c = context([row('a', 1, 6000), row('b', 1, 6000, 'DBIT', { categoryId: 'second' })], {
      categories: [{ id: 'expense', side: 'wydatki' }, { id: 'second', side: 'wydatki' }] });
    c.previousYear = { ...c.previousYear, sides: new Map([['expense', 'wydatki'], ['second', 'wydatki']]) };
    const p = planFill(c);
    expect(p.drobneMembers).toEqual(['expense', 'second']);
    expect(p.lines[0]!.months).toEqual(months(twelve(2000)));
  });
  it.each(['average', 'last_year'] as const)('AC43 AC44 inherited Drobne in %s mode uses its prior plan for unfinished months', mode => {
    // §4.4 defines Drobne as a line. §4.7 says an unfinished month uses the prior
    // plan amount where that plan has the line, including amounts edited on Drobne itself.
    const c = context([row('jan-member', 1, 1000), row('feb-member', 2, 3000)], {
      today: '2026-03-01', previousPlan: oldPlan({ lines: [oldLine(null, twelve(5000), { mode })], drobneMembers: ['expense'] }) });
    const p = planFill(c);
    expect(p.lines[0]!.months).toEqual(months(mode === 'average' ? twelve(5000) : [1000, 3000, ...Array(10).fill(5000)]));
  });
  it('AC46 data: prior membership is inherited, not reselected by size; Drobne sums members', () => {
    const c = context([row('large-member', 1, 120000)], { previousPlan: oldPlan({ lines: [oldLine(null)], drobneMembers: ['expense'] }) });
    const p = planFill(c);
    expect(p.drobneMembers).toEqual(['expense']);
    expect(p.lines).toHaveLength(1);
    expect(p.lines[0]!.months).toEqual(months(twelve(10000)));
  });
  it('AC48 copies every item including existing suggestions, duplicate payments, refunds and empty names, without aliasing', () => {
    const items = [false, true].map((suggestion, i) => ({ id: `old-${i}`, name: i ? '' : 'Invented repair', kind: i ? 'wplyw' as const : 'wydatek' as const,
      categoryId: 'expense', suggestion, payments: [{ month: 1, amountMinor: 17 }, { month: 1, amountMinor: 17 }, { month: 12, amountMinor: 99 }],
      refunds: i ? [] : [{ month: 6, amountMinor: 30 }, { month: 12, amountMinor: 51, yearOffset: 1 as const }] }));
    const before = structuredClone(items);
    const p = planFill(context([], { previousPlan: oldPlan({ items }) }));
    expect(p.year).toBe(2027);
    expect(p.items).toEqual(items.map(({ name, kind, categoryId, payments, refunds }) => ({ name, kind, categoryId, payments, refunds, suggestion: true })));
    p.items[0]!.payments[0]!.amountMinor = 999;
    p.items[0]!.refunds[0]!.amountMinor = 999;
    expect(items).toEqual(before);
  });
});

import { describe, expect, it } from 'vitest';
import { checkRefund, refundOf, refundRows, nextYearRefundRows } from '../../supabase/functions/_shared/budget/refund.ts';
import { moveIntoDrobne, moveOutOfDrobne } from '../../supabase/functions/_shared/budget/drobne.ts';
import { months, twelve } from './fixtures';

describe('AC17 refund percentage in integer grosze', () => {
  it.each([[50, 1, 1], [50, -1, 0], [50, 3, 2], [50, -3, -1], [49, 1, 0], [51, -1, -1],
    [0, 999999999999999, 0], [100, 999999999999999, 999999999999999],
    [100, -999999999999999, -999999999999999], [44, 999999999999001, 439999999999560], [99, 999999999999949, 989999999999950]])(
    'p=%i amount=%i returns %i (half up, not away from zero)', (p, amount, expected) => {
      expect(refundOf(p, amount)).toBe(expected);
    });
  it('agrees with an independent quotient/remainder oracle for all percentages and signs', () => {
    for (let p = 0; p <= 100; p++) for (const a of [-999999999999949, -151, -50, -1, 0, 1, 50, 151, 999999999999949]) {
      const product = BigInt(p) * BigInt(a);
      let whole = product / 100n;
      const remainder = product % 100n;
      if (remainder >= 50n) whole++;
      if (remainder < -50n) whole--;
      expect(refundOf(p, a), `p=${p}, amount=${a}`).toBe(Number(whole));
    }
  });
});

describe('AC18 AC19 and §11 resolved refund rows', () => {
  it.each([0, 1, 2, 3, 4, 5, 6])('AC18 delay %i wraps to the correct prior-year month or zero', delay => {
    const amounts = Array.from({ length: 12 }, (_, i) => 100 * (i + 1));
    const previous = Array.from({ length: 12 }, (_, i) => 10000 + 100 * i);
    for (const previousAmounts of [null, previous]) {
      const result = refundRows({ refund: { percent: 100, delay }, months: months(amounts), previousAmounts });
      expect(result.map(m => m.refundMinor)).toEqual(amounts.map((_, i) =>
        i >= delay ? amounts[i - delay] : previousAmounts?.[12 + i - delay] ?? 0));
    }
  });
  it('AC19 keeps only edited refunds after p, n and source amounts change, without mutating input', () => {
    const input = months(Array.from({ length: 12 }, (_, i) => 100 * (i + 1)), twelve(777));
    input[2]!.refundEdited = true;
    input[5]!.edited = true; // Editing an amount must NOT protect its refund.
    const before = structuredClone(input);
    const first = refundRows({ refund: { percent: 20, delay: 0 }, months: input, previousAmounts: null });
    first[0]!.amountMinor = 9000;
    const result = refundRows({ refund: { percent: 50, delay: 1 }, months: first, previousAmounts: twelve(2000) });
    expect(result.map(m => m.refundMinor)).toEqual([1000, 4500, 777, 150, 200, 250, 300, 350, 400, 450, 500, 550]);
    expect(result.map(m => m.refundEdited)).toEqual(before.map(m => m.refundEdited));
    expect(result.map(m => m.edited)).toEqual(before.map(m => m.edited));
    expect(input).toEqual(before);
  });
  it.each([0, 1, 2, 3, 4, 5, 6])('§11 changes only first n=%i unedited next-year refunds using next-year p', delay => {
    const input = months(twelve(99900), Array.from({ length: 12 }, (_, i) => 700 + i));
    input[0]!.refundEdited = true;
    const before = structuredClone(input);
    const prior = Array.from({ length: 12 }, (_, i) => 200 * (i + 1));
    const result = nextYearRefundRows({ refund: { percent: 50, delay }, months: input, previousAmounts: prior });
    expect(result).toEqual(before.map((m, i) => ({ ...m, refundMinor: i < delay && !m.refundEdited ? prior[12 + i - delay]! / 2 : m.refundMinor })));
    expect(input).toEqual(before);
  });
  it.each([{ percent: -1, delay: 0 }, { percent: 101, delay: 0 }, { percent: 0.5, delay: 0 },
    { percent: 50, delay: -1 }, { percent: 50, delay: 7 }, { percent: 50, delay: 1.5 }])('rejects invalid settings %j (AC20 helper)', value => {
    expect(() => checkRefund(value)).toThrow();
  });
});

describe('Drobne member actions', () => {
  it('AC23 adds each category month, not its net or annual average; supports negative amounts', () => {
    const old = Array.from({ length: 12 }, (_, i) => i * 50);
    const category = Array.from({ length: 12 }, (_, i) => 1000 - i * 200);
    const before = structuredClone([old, category]);
    expect(moveIntoDrobne(old, category)).toEqual([1000, 850, 700, 550, 400, 250, 100, -50, -200, -350, -500, -650]);
    expect(moveIntoDrobne(null, category)).toEqual(category);
    expect([old, category]).toEqual(before);
  });
  it('AC24 moving out keeps Drobne intact and returns twelve zeros, even after moving in', () => {
    const amounts = moveIntoDrobne(twelve(3000), twelve(700));
    const result = moveOutOfDrobne(amounts);
    expect(result).toEqual({ drobneAmounts: twelve(3700), categoryAmounts: twelve(0) });
    result.drobneAmounts[0] = 0;
    expect(amounts).toEqual(twelve(3700));
  });
});

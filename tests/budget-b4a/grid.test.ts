import { describe, expect, it } from 'vitest';
import { planGrid } from '../../supabase/functions/_shared/budget/grid.ts';
import { budgetMonthView } from '../../supabase/functions/_shared/budget/month.ts';
import type { Plan } from '../../supabase/functions/_shared/budget/types.ts';
import { months, twelve } from './fixtures';

function example(): Plan {
  return { year: 2027, categories: ['expense', 'income', 'member', 'outside', 'retired'].map(id => ({ id, active: id !== 'retired' })),
    sides: new Map([['expense', 'wydatki'], ['income', 'przychody'], ['member', 'wydatki'], ['outside', 'poza_planem'], ['retired', 'wydatki']]),
    drobneMembers: ['member'], lines: [
      { kind: 'category', categoryId: 'expense', months: months(twelve(1000), twelve(1200)) },
      { kind: 'category', categoryId: 'income', months: months(twelve(5000)) },
      { kind: 'drobne', categoryId: null, months: months(twelve(200)) },
      { kind: 'category', categoryId: 'outside', months: months(twelve(999000)) },
      { kind: 'category', categoryId: 'retired', months: months() }],
    items: [{ id: 'kept-expense', categoryId: 'income', kind: 'wydatek', suggestion: false,
      payments: [{ month: 1, amountMinor: 500 }, { month: 1, amountMinor: 501 }, { month: 12, amountMinor: 2000 }],
      refunds: [{ month: 2, amountMinor: 300 }, { month: 2, amountMinor: 301 }] },
    { id: 'kept-income', categoryId: 'expense', kind: 'wplyw', suggestion: false, payments: [{ month: 3, amountMinor: 400 }], refunds: [] },
    ...(['wydatek', 'wplyw'] as const).map(kind => ({ id: `suggestion-${kind}`, categoryId: 'expense', kind, suggestion: true,
      payments: [{ month: 1, amountMinor: 999000 }], refunds: kind === 'wydatek' ? [{ month: 2, amountMinor: 999000 }] : [] }))] };
}

describe('AC21 AC57 AC58 grid figures', () => {
  it('AC21 and AC57 line rows keep all twelve amounts/refunds/nets and calendar-year totals', () => {
    const grid = planGrid(example());
    expect(grid.expenseLines.map(l => l.key)).toEqual(['expense', 'drobne']);
    expect(grid.inflowLines.map(l => l.key)).toEqual(['income']);
    expect(grid.expenseLines[0]).toMatchObject({ amount: { months: twelve(1000), totalMinor: 12000 },
      refund: { months: twelve(1200), totalMinor: 14400 }, planned: { months: twelve(-200), totalMinor: -2400 } });
    expect(grid.expenseLines[1]).toMatchObject({ amount: { months: twelve(200), totalMinor: 2400 }, members: [{ categoryId: 'member', retired: false }] });
  });
  it('AC57 items sum duplicate months by kind, subtract expense refunds, exclude suggestions everywhere', () => {
    const grid = planGrid(example());
    expect(grid.itemExpensePayments).toEqual({ months: [1001, ...Array(10).fill(0), 2000], totalMinor: 3001 });
    expect(grid.itemExpenseRefunds).toEqual({ months: [0, 601, ...Array(10).fill(0)], totalMinor: 601 });
    expect(grid.itemInflowPayments).toEqual({ months: [0, 0, 400, ...Array(9).fill(0)], totalMinor: 400 });
    expect(grid.plannedExpenses).toEqual({ months: [1001, -601, ...Array(9).fill(0), 2000], totalMinor: 2400 });
    expect(grid.plannedInflows).toEqual({ months: [5000, 5000, 5400, ...Array(9).fill(5000)], totalMinor: 60400 });
  });
  it('AC58 month net is inflows minus expenses; cumulative runs Jan to m with no total', () => {
    const grid = planGrid(example());
    expect(grid.net).toEqual({ months: [3999, 5601, 5400, ...Array(8).fill(5000), 3000], totalMinor: 58000 });
    expect(grid.cumulativeNet).toEqual([3999, 9600, 15000, 20000, 25000, 30000, 35000, 40000, 45000, 50000, 55000, 58000]);
    expect(Object.hasOwn(grid.cumulativeNet, 'totalMinor')).toBe(false);
  });
  it('AC21 random plans agree with independent arithmetic AND every month screen planned figure', () => {
    let seed = 128;
    const next = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed; };
    for (let trial = 0; trial < 50; trial++) {
      const p = example();
      p.lines = p.lines.map(l => ({ ...l, months: months(Array.from({ length: 12 }, () => next() % 200001 - 100000),
        Array.from({ length: 12 }, () => l.categoryId === 'expense' ? next() % 50000 : 0)) }));
      // Keep the retired line at zero, as in the fixed fixture.
      p.lines = p.lines.map(l => l.categoryId === 'retired' ? { ...l, months: months() } : l);
      const before = structuredClone(p);
      const g = planGrid(p);
      let running = 0;
      for (let i = 0; i < 12; i++) {
        const expense = p.lines[0]!.months[i]!;
        const income = p.lines[1]!.months[i]!;
        const drobne = p.lines[2]!.months[i]!;
        const expectedExpense = expense.amountMinor - expense.refundMinor + drobne.amountMinor +
          (i === 0 ? 1001 : i === 11 ? 2000 : 0) - (i === 1 ? 601 : 0);
        const expectedIncome = income.amountMinor + (i === 2 ? 400 : 0);
        expect(g.plannedExpenses.months[i]).toBe(expectedExpense);
        expect(g.plannedInflows.months[i]).toBe(expectedIncome);
        const view = budgetMonthView({ plan: p, month: i + 1, rows: [], pins: [], flags: [] }).figures;
        if (view.kind === 'mixed-currencies') throw new Error('Unexpected mixed currencies');
        expect(g.plannedExpenses.months[i]).toBe(view.plannedExpensesMinor);
        expect(g.plannedInflows.months[i]).toBe(view.plannedInflowsMinor);
        expect(g.expenseLines[0]!.planned.months[i]).toBe(view.expenseLines[0]!.plannedMinor);
        running += expectedIncome - expectedExpense;
        expect(g.net.months[i]).toBe(expectedIncome - expectedExpense);
        expect(g.cumulativeNet[i]).toBe(running);
      }
      expect(g.expenseLines[0]!.planned.totalMinor).toBe(p.lines[0]!.months.reduce((s, m) => s + m.amountMinor - m.refundMinor, 0));
      expect(p).toEqual(before);
    }
  });
  it('AC57 AC58 empty plan returns twelve zero months and zero totals', () => {
    const g = planGrid({ year: 2027, sides: new Map(), categories: [], lines: [], drobneMembers: [], items: [] });
    expect(g.expenseLines).toEqual([]);
    expect(g.net).toEqual({ months: twelve(0), totalMinor: 0 });
    expect(g.cumulativeNet).toEqual(twelve(0));
  });
});

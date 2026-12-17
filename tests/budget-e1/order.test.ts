import { describe, expect, it } from 'vitest';
import { buildBudgetScreen } from '../../src/lib/budget/screen.ts';
import { input, data, plans, row } from './fixtures.ts';

// /pm-cpo, 2026-10-28 (E1 UX review): the three lists under the lines come out in one order for the same data —
// POZYCJE by the month's amount (the right column) largest first, then name; ZALEGŁE oldest due month first, then name;
// SPOZA PLANU newest date first, then the amount largest first, then the title. Written by /cto; each case is also run
// with its input reversed, so an order that merely follows the input fails.

const screen = (i: ReturnType<typeof input>) => buildBudgetScreen(data(i), plans);
type Item = ReturnType<typeof input>['items'][number];
const item = (id: string, name: string): Item =>
  ({ id, plan_id: 'p', name, kind: 'wydatek', category_id: 'c0', suggestion: false, budget_plans: { year: 2027 } }) as Item;

function bothWays<T>(build: (reverse: boolean) => T[]): T[] {
  const forward = build(false);
  expect(build(true)).toEqual(forward);
  return forward;
}

describe('budget-e1 list orders (/pm-cpo 2026-10-28)', () => {
  it('POZYCJE: the month amount largest first, ties by name; a pin-only item by what is pinned in the month', () => {
    const names = bothWays((reverse) => {
      const i = input();
      const items = [item('zeta', 'Zeta'), item('alfa', 'Alfa'), item('big', 'Duża'), item('pin', 'Przypięta')];
      i.items = reverse ? [...items].reverse() : items;
      i.payments = [
        { item_id: 'zeta', month: 6, amount_minor: 50000 },
        { item_id: 'alfa', month: 6, amount_minor: 50000 },
        { item_id: 'big', month: 6, amount_minor: 90000 },
        { item_id: 'pin', month: 12, amount_minor: 99999 },
      ];
      i.monthData.rows = [row('pinned', 3000, 'DBIT', { categoryId: 'c0' })];
      i.itemRows = i.monthData.rows;
      i.pins = [{ transaction_id: 'pinned', part: null, item_id: 'pin' }];
      return screen(i).items.map((r) => r.name);
    });
    expect(names).toEqual(['Duża', 'Alfa', 'Zeta', 'Przypięta']);
  });

  it('ZALEGŁE: the oldest due month first, ties by name', () => {
    const names = bothWays((reverse) => {
      const i = input();
      const items = [item('april', 'Kwietniowa'), item('feb-b', 'Beta'), item('feb-a', 'Alfa')];
      i.items = reverse ? [...items].reverse() : items;
      i.payments = [
        { item_id: 'april', month: 4, amount_minor: 1000 },
        { item_id: 'feb-b', month: 2, amount_minor: 1000 },
        { item_id: 'feb-a', month: 2, amount_minor: 1000 },
      ];
      return screen(i).overdue.map((r) => r.name);
    });
    expect(names).toEqual(['Alfa', 'Beta', 'Kwietniowa']);
  });

  it('SPOZA PLANU: the newest date first, then the amount largest first, then the title', () => {
    const titles = bothWays((reverse) => {
      const i = input();
      const rows = [
        row('early-small', 10000, 'DBIT', { categoryId: 'c0', resolvedDate: '2027-06-10', merchantDisplay: 'Sklep B' }),
        row('late', 5000, 'DBIT', { categoryId: 'c0', resolvedDate: '2027-06-20', merchantDisplay: 'Sklep C' }),
        row('early-big', 30000, 'DBIT', { categoryId: 'c0', resolvedDate: '2027-06-10', merchantDisplay: 'Sklep D' }),
        row('early-tie', 10000, 'DBIT', { categoryId: 'c0', resolvedDate: '2027-06-10', merchantDisplay: 'Sklep A' }),
      ];
      i.monthData.rows = reverse ? [...rows].reverse() : rows;
      i.flags = rows.map((r) => ({ transaction_id: r.id, part: null }));
      return screen(i).outside!.rows.map((r) => r.title);
    });
    expect(titles).toEqual(['Sklep C', 'Sklep D', 'Sklep A', 'Sklep B']);
  });
});

/**
 * Package 6 B, AC3 (spec `.ai/specs/2026-10-28-package-6-user-tests.md`), written from the criterion's words:
 * „The lines of WYDATKI · LINIE and of WPŁYWY · LINIE shall be ordered by this month's *Faktycznie*, largest first;
 * ties by this month's plan, largest first; then by name. Drobne sorts as any line. The lines behind „+ n linii bez
 * ruchu” keep the same rule.” — the phone screen only; the grid keeps the year order (decision 12).
 *
 * Every case is built twice, its lines in opposite input order, so an order that merely follows the input fails.
 * „Largest” is read in each side's own direction: most money out on WYDATKI, most money in on WPŁYWY; a net refund
 * on WYDATKI (money back, drawn „+X”) is less spending than nothing spent, so it sorts below a line at 0. The spec
 * does not spell that last case out: it is the verifier's reading, recorded in VERDICT.md.
 * Invented data only.
 */
import { describe, expect, it } from 'vitest';
import { buildBudgetScreen } from '../../src/lib/budget/screen.ts';
import { assembleBudgetMonth, type AssemblyInput } from '../../src/lib/budget/assemble.ts';
import { row } from '../budget-b5b1/fixtures.ts';

type Side = 'wydatki' | 'przychody';
interface Cat { id: string; name: string; side: Side }
interface Line { category: string | null; june: number; otherMonths?: number }

const plans = [{ year: 2027, status: 'draft' as const }];

function build(cats: Cat[], lines: Line[], rows: ReturnType<typeof row>[], members: string[] = [], reverse = false): AssemblyInput {
  const ordered = reverse ? [...lines].reverse() : lines;
  return {
    month: '2027-06', today: '2027-06-15', currentMonth: '2027-06',
    plan: { id: 'p', year: 2027, status: 'draft' },
    monthData: {
      rows: reverse ? [...rows].reverse() : rows,
      categories: (reverse ? [...cats].reverse() : cats).map((c) => ({ id: c.id, name: c.name, active: true, isOwnTransfer: false, colorGroup: 'neutral' })),
      accounts: [], newIds: [], pendingIds: [],
    },
    sides: cats.map((c) => ({ category_id: c.id, side: c.side })),
    lines: ordered.map((l, n) => ({
      id: `l${n}`, kind: l.category === null ? 'drobne' : 'category', category_id: l.category,
      budget_line_months: Array.from({ length: 12 }, (_, m) => ({ month: m + 1, amount_minor: m + 1 === 6 ? l.june : (l.otherMonths ?? l.june), refund_minor: 0 })),
    })),
    members: members.map((category_id) => ({ category_id })),
    items: [], payments: [], refunds: [], pins: [], flags: [], itemRows: [], baseline: [],
  } as AssemblyInput;
}

const screenOf = (i: AssemblyInput) => buildBudgetScreen(assembleBudgetMonth(i), plans);

/** Runs `pick` on both input orders, asserts they agree, returns the forward answer. */
function bothWays<T>(make: (reverse: boolean) => AssemblyInput, pick: (s: ReturnType<typeof screenOf>) => T): T {
  const forward = pick(screenOf(make(false)));
  expect(pick(screenOf(make(true)))).toEqual(forward);
  return forward;
}

const names = (lines: { name: string }[]) => lines.map((l) => l.name);
const expense = (id: string, name: string): Cat => ({ id, name, side: 'wydatki' });
const inflow = (id: string, name: string): Cat => ({ id, name, side: 'przychody' });

describe('package-6 AC3 phone lines order', () => {
  it('AC3 WYDATKI: by this month’s Faktycznie, largest first — not by plan, not by input order', () => {
    const cats = [expense('a', 'Alfa'), expense('b', 'Beta'), expense('c', 'Gamma')];
    const order = bothWays((reverse) => build(cats,
      [{ category: 'a', june: 900000 }, { category: 'b', june: 100 }, { category: 'c', june: 50000 }],
      [row('a1', 1000, 'DBIT', { categoryId: 'a' }), row('b1', 70000, 'DBIT', { categoryId: 'b' }), row('c1', 30000, 'DBIT', { categoryId: 'c' })],
      [], reverse), (s) => names(s.expenseLines!.shown));
    expect(order).toEqual(['Beta', 'Gamma', 'Alfa']);
  });

  it('AC3 the month’s plan, not the year total, breaks a tie on actual; the year-total order is gone from the phone', () => {
    // Equal actuals. „Duża w roku” has the larger year total (December’s huge plan) but the smaller June plan.
    const cats = [expense('y', 'Duża w roku'), expense('m', 'Większa w czerwcu')];
    const order = bothWays((reverse) => build(cats,
      [{ category: 'y', june: 10000, otherMonths: 9999999 }, { category: 'm', june: 20000, otherMonths: 0 }],
      [row('y1', 5000, 'DBIT', { categoryId: 'y' }), row('m1', 5000, 'DBIT', { categoryId: 'm' })],
      [], reverse), (s) => names(s.expenseLines!.shown));
    expect(order).toEqual(['Większa w czerwcu', 'Duża w roku']);
  });

  it('AC3 ties on actual, then on plan, then by name (Polish alphabet: Ł before M)', () => {
    const cats = [expense('m', 'Mieszkanie'), expense('l', 'Łazienka'), expense('z', 'Zakupy'), expense('top', 'Top')];
    const order = bothWays((reverse) => build(cats,
      [{ category: 'm', june: 30000 }, { category: 'l', june: 30000 }, { category: 'z', june: 40000 }, { category: 'top', june: 100 }],
      [row('m1', 5000, 'DBIT', { categoryId: 'm' }), row('l1', 5000, 'DBIT', { categoryId: 'l' }), row('z1', 5000, 'DBIT', { categoryId: 'z' }),
        row('t1', 5001, 'DBIT', { categoryId: 'top' })],
      [], reverse), (s) => names(s.expenseLines!.shown));
    // Top: largest actual (with the smallest plan). Then equal actuals: Zakupy has the larger plan. Then equal plans: by name.
    expect(order).toEqual(['Top', 'Zakupy', 'Łazienka', 'Mieszkanie']);
  });

  it('AC3 Drobne sorts as any line: by its own actual, among the categories, not first or last', () => {
    const cats = [expense('big', 'Duży'), expense('small', 'Mały'), expense('m1', 'Członek A'), expense('m2', 'Członek B')];
    const order = bothWays((reverse) => build(cats,
      [{ category: 'big', june: 100 }, { category: null, june: 100 }, { category: 'small', june: 100 }],
      [row('b', 90000, 'DBIT', { categoryId: 'big' }), row('s', 1000, 'DBIT', { categoryId: 'small' }),
        row('x', 20000, 'DBIT', { categoryId: 'm1' }), row('y', 30000, 'DBIT', { categoryId: 'm2' })],
      ['m1', 'm2'], reverse), (s) => names(s.expenseLines!.shown));
    expect(order).toEqual(['Duży', 'Drobne wydatki', 'Mały']);
  });

  it('AC3 Drobne in a tie: on equal actuals its plan decides, then its name', () => {
    const cats = [expense('a', 'Apteka'), expense('k', 'Kosmetyki'), expense('m1', 'Członek')];
    const order = bothWays((reverse) => build(cats,
      [{ category: 'a', june: 10000 }, { category: null, june: 50000 }, { category: 'k', june: 10000 }],
      [row('a1', 3000, 'DBIT', { categoryId: 'a' }), row('k1', 3000, 'DBIT', { categoryId: 'k' }), row('d1', 3000, 'DBIT', { categoryId: 'm1' })],
      ['m1'], reverse), (s) => names(s.expenseLines!.shown));
    expect(order).toEqual(['Drobne wydatki', 'Apteka', 'Kosmetyki']);
  });

  it('AC3 actual 0 with a plan above 0: shown, below every line with spending, above a net refund, ordered by plan among themselves', () => {
    const cats = [expense('spent', 'Wydana'), expense('p1', 'Plan mały'), expense('p2', 'Plan duży'), expense('ref', 'Zwrot')];
    const s = bothWays((reverse) => build(cats,
      [{ category: 'spent', june: 100 }, { category: 'p1', june: 10000 }, { category: 'p2', june: 80000 }, { category: 'ref', june: 90000 }],
      [row('s1', 100, 'DBIT', { categoryId: 'spent' }), row('r1', 500, 'CRDT', { categoryId: 'ref' })],
      [], reverse), (screen) => ({ shown: names(screen.expenseLines!.shown), hidden: names(screen.expenseLines!.hidden) }));
    expect(s.shown).toEqual(['Wydana', 'Plan duży', 'Plan mały', 'Zwrot']);
    expect(s.hidden).toEqual([]);
  });

  it('AC3 a net refund on WYDATKI is less spending than none: below a line at 0, the largest refund last', () => {
    const cats = [expense('zero', 'Bez ruchu z planem'), expense('r1', 'Mały zwrot'), expense('r2', 'Duży zwrot'), expense('spent', 'Wydatek')];
    const order = bothWays((reverse) => build(cats,
      [{ category: 'zero', june: 100 }, { category: 'r1', june: 100 }, { category: 'r2', june: 100 }, { category: 'spent', june: 100 }],
      [row('a', 1000, 'CRDT', { categoryId: 'r1' }), row('b', 90000, 'CRDT', { categoryId: 'r2' }), row('c', 10, 'DBIT', { categoryId: 'spent' }),
        // r2 also has a debit, smaller than its credit: the line's net is what counts.
        row('d', 20000, 'DBIT', { categoryId: 'r2' })],
      [], reverse), (screen) => names(screen.expenseLines!.shown));
    expect(order).toEqual(['Wydatek', 'Bez ruchu z planem', 'Mały zwrot', 'Duży zwrot']);
  });

  it('AC3 WPŁYWY: most money in first, ties by plan then name; money returned (net debit) below a line at 0', () => {
    const cats = [inflow('sal', 'Wynagrodzenie'), inflow('bon', 'Premia'), inflow('ods', 'Odsetki'), inflow('zwr', 'Zwrócony'), inflow('none', 'Brak wpływu'),
      inflow('tie', 'Alimenty')];
    const order = bothWays((reverse) => build(cats,
      [{ category: 'sal', june: 100 }, { category: 'bon', june: 900000 }, { category: 'ods', june: 100 }, { category: 'zwr', june: 100 },
        { category: 'none', june: 500 }, { category: 'tie', june: 100 }],
      [row('s', 800000, 'CRDT', { categoryId: 'sal' }), row('b', 20000, 'CRDT', { categoryId: 'bon' }), row('o', 20000, 'CRDT', { categoryId: 'ods' }),
        row('t', 20000, 'CRDT', { categoryId: 'tie' }), row('z', 3000, 'DBIT', { categoryId: 'zwr' })],
      [], reverse), (screen) => names(screen.inflowLines!.shown));
    expect(order).toEqual(['Wynagrodzenie', 'Premia', 'Alimenty', 'Odsetki', 'Brak wpływu', 'Zwrócony']);
  });

  it('AC3 the lines behind „+ n linii bez ruchu” keep the rule: hidden by name, and when revealed each takes its place in the full order', () => {
    const cats = [expense('s', 'Wydana'), expense('p', 'Planowana bez ruchu'), expense('ref', 'Zwrot'),
      expense('q2', 'Cisza B'), expense('q1', 'Cisza A'), expense('q3', 'Ćma')];
    const s = bothWays((reverse) => build(cats,
      [{ category: 's', june: 100 }, { category: 'p', june: 5000 }, { category: 'ref', june: 100 },
        { category: 'q2', june: 0 }, { category: 'q1', june: 0 }, { category: 'q3', june: 0 }],
      [row('a', 100, 'DBIT', { categoryId: 's' }), row('b', 200, 'CRDT', { categoryId: 'ref' })],
      [], reverse), (screen) => ({
      shown: names(screen.expenseLines!.shown), hidden: names(screen.expenseLines!.hidden), all: names(screen.expenseLines!.all),
      label: screen.expenseLines!.hiddenLabel,
    }));
    expect(s.hidden).toEqual(['Cisza A', 'Cisza B', 'Ćma']);
    expect(s.shown).toEqual(['Wydana', 'Planowana bez ruchu', 'Zwrot']);
    // actual 0 = actual 0: the plan breaks the tie (5000 > 0), then names; the refund (actual < 0) is still last.
    expect(s.all).toEqual(['Wydana', 'Planowana bez ruchu', 'Cisza A', 'Cisza B', 'Ćma', 'Zwrot']);
    expect(s.label).toBe('+ 3 linie bez ruchu w tym miesiącu');
  });

  it('AC3 the order is the month’s own: another month’s figures reorder the same lines', () => {
    const cats = [expense('a', 'Alfa'), expense('b', 'Beta')];
    const make = (month: string, aMinor: number, bMinor: number) => {
      const i = build(cats, [{ category: 'a', june: 100 }, { category: 'b', june: 100 }],
        [row('a1', aMinor, 'DBIT', { categoryId: 'a', resolvedDate: `${month}-10` }), row('b1', bMinor, 'DBIT', { categoryId: 'b', resolvedDate: `${month}-10` })]);
      return { ...i, month, currentMonth: month, today: `${month}-15` };
    };
    expect(names(screenOf(make('2027-06', 9000, 1000)).expenseLines!.shown)).toEqual(['Alfa', 'Beta']);
    expect(names(screenOf(make('2027-07', 1000, 9000)).expenseLines!.shown)).toEqual(['Beta', 'Alfa']);
  });
});

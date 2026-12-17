/**
 * Package 6 AC17a, AC17b and /pm-cpo's rulings (spec 2026-10-28-package-6-user-tests.md item F; frame B3c
 * `cj7qO`, note `Bwxz7`), written from the criteria's words. Pure: invented rows through the real
 * `itemView` and `buildItemScreen`; no clock, no database. Money in grosze.
 */
import { describe, expect, it } from 'vitest';
import { itemView } from '@shared/budget/items.ts';
import type { PreviousPlanItem } from '@shared/budget/types.ts';
import type { ListRow } from '@shared/transactions/filter.ts';
import { row, pin } from '../budget-b5b1/fixtures.ts';

const { buildItemScreen } = await import(process.env.FINHUB_P6_AC17_SCREEN_COPY ?? '../../src/lib/budget/item-screen.ts') as typeof import('../../src/lib/budget/item-screen.ts');

const TODAY = '2027-06-20';
const CATS = new Map([
  ['piece-category', { name: 'Invented pieces', colorGroup: 'osobiste' as const }],
  ['item-category', { name: 'Invented item', colorGroup: 'dzieci' as const }],
  ['split-part', { name: 'Invented part', colorGroup: 'auto' as const }],
]);

type Pinned = { r: ListRow; part?: string | null };
function build(kind: 'wydatek' | 'wplyw', planMinor: number, pinned: Pinned[], refunds: PreviousPlanItem['refunds'] = []) {
  const item: PreviousPlanItem = { id: 'item', name: 'Invented item', categoryId: 'item-category', kind, suggestion: false, payments: [{ month: 5, amountMinor: planMinor }], refunds };
  const rows = pinned.map((p) => p.r);
  const pins = pinned.map((p) => pin(p.r.id, 'item', p.part ?? null, kind));
  const view = itemView({ planYear: 2027, item }, { today: TODAY, rows, pins })!;
  return buildItemScreen({ item, view, today: TODAY, rows, pins: pins.map((p) => ({ transactionId: p.transactionId, part: p.part })), categories: CATS });
}
const d = (id: string, minor: number, extra: Partial<ListRow> = {}) => ({ r: row(id, minor, 'DBIT', { resolvedDate: '2027-05-10', ...extra }) });
const c = (id: string, minor: number, extra: Partial<ListRow> = {}) => ({ r: row(id, minor, 'CRDT', { resolvedDate: '2027-05-11', ...extra }) });
const NBSP = ' ';
const z = (s: string) => s.replace(/(\d) (?=\d{3}\b)/g, `$1${NBSP}`); // the app groups thousands with U+00A0

describe('AC17a over plan: the bar spans Σ pinned DBIT, the share above Σ payments in the over-plan colour', () => {
  it('AC17a frame B3c: plan 4 000 zł, spent 4 450 zł — plan share 4000/4450 in the status colour, the rest over, caption przekroczono o 450 zł', () => {
    const s = build('wydatek', 400000, [d('a', 300000), d('b', 145000), c('r', 620000)]);
    const p = s.progress!;
    expect(p.realised).toBe(z('−4 450 zł'));
    expect(p.planned).toBe(z('z −4 000 zł'));
    expect(p.beyond).toBe('over');
    expect(p.fill).toBeCloseTo(400000 / 445000, 12);
    expect(p.fill + p.excess).toBeCloseTo(1, 12);
    expect(p.caption).toBe('przekroczono o 450 zł');
    // Status rules unchanged (§4.5): spent ≥ Σ payments is zrealizowana, the bar's plan share in its colour.
    expect(p.done).toBe(true);
    expect(s.chips.map((x) => x.text)).toContain('zrealizowana');
  });

  it('AC17a exactly at plan is not over: no excess share, no over colour, caption zostało 0 zł', () => {
    const p = build('wydatek', 400000, [d('a', 400000)]).progress!;
    expect(p.beyond).toBeNull();
    expect(p.excess).toBe(0);
    expect(p.fill).toBe(1);
    expect(p.caption).toBe('zostało 0 zł');
  });

  it('AC17a one grosz over Σ payments is over: plan share exactly 400000/400001 grosze, the excess the rest', () => {
    const p = build('wydatek', 400000, [d('a', 400001)]).progress!;
    expect(p.beyond).toBe('over');
    expect(p.fill).toBe(400000 / 400001);
    expect(p.excess).toBeGreaterThan(0);
    expect(p.caption.startsWith('przekroczono o ')).toBe(true);
  });

  it('AC17a under plan the bar is unchanged: realised ÷ Σ payments, no excess', () => {
    const p = build('wydatek', 400000, [d('a', 100000)]).progress!;
    expect(p.beyond).toBeNull();
    expect(p.fill).toBe(0.25);
    expect(p.excess).toBe(0);
    expect(p.caption).toBe(z('zostało 3 000 zł'));
  });

  it('AC17a the spend is the pinned split part, not the whole transaction', () => {
    // A 900 zł transaction split: 500 zł in split-part, 400 zł remainder. Only the 500 zł part is pinned.
    const whole = row('s', 90000, 'DBIT', { resolvedDate: '2027-05-12', extraParts: [{ categoryId: 'split-part', amountMinor: 50000 }] });
    const under = build('wydatek', 60000, [{ r: whole, part: 'split-part' }]).progress!;
    expect(under.realised).toBe('−500 zł');
    expect(under.beyond).toBeNull();
    const over = build('wydatek', 40000, [{ r: whole, part: 'split-part' }]).progress!;
    expect(over.beyond).toBe('over');
    expect(over.fill).toBe(40000 / 50000);
    expect(over.caption).toBe('przekroczono o 100 zł');
  });

  it('AC17a a pinned CRDT does not lower the spend (AC36): DBIT at plan + a refund stays zrealizowana, not under plan', () => {
    const s = build('wydatek', 10001, [d('a', 10001), c('r', 5000)]);
    expect(s.progress!.fill).toBe(1);
    expect(s.progress!.beyond).toBeNull();
    expect(s.chips.map((x) => x.text)).toContain('zrealizowana');
  });

  it('AC17a a pin marked nie liczy się does not push the item over plan', () => {
    const s = build('wydatek', 40000, [d('a', 30000), d('x', 50000, { excludedFromTotals: true })]);
    expect(s.progress!.beyond).toBeNull();
    expect(s.progress!.fill).toBe(0.75);
    expect(s.pieces.find((p) => p.transactionId === 'x')!.meta.endsWith(' · nie liczy się')).toBe(true);
  });

  it('ruling: a wpływ over plan is good news — excess in the inflow colour, ponad plan +X zł, never over', () => {
    const p = build('wplyw', 400000, [c('a', 445000)]).progress!;
    expect(p.beyond).toBe('above');
    expect(p.fill).toBeCloseTo(400000 / 445000, 12);
    expect(p.caption).toBe('ponad plan +450 zł');
  });
});

describe('AC17b received inflows and saldo, as in B3c', () => {
  it('AC17b frame B3c: wpłynęło +6 200 zł, saldo +1 750 zł in the inflow colour', () => {
    const i = build('wydatek', 400000, [d('a', 300000), d('b', 145000), c('r', 620000)]).progress!.inflows!;
    expect(i.received).toBe(z('wpłynęło +6 200 zł'));
    expect(i.saldo).toBe(z('saldo +1 750 zł'));
    expect(i.saldoPositive).toBe(true);
  });

  it('AC17b a pinned CRDT on an item with no planned refund shows (today it showed nowhere): wpłynęło +300 zł, negative saldo in ink', () => {
    const i = build('wydatek', 400000, [d('a', 200000), c('r', 30000)]).progress!.inflows!;
    expect(i.received).toBe('wpłynęło +300 zł');
    expect(i.saldo).toBe(z('saldo −1 700 zł'));
    expect(i.saldoPositive).toBe(false);
  });

  it('AC17b no CRDT and no planned refund: no row', () => {
    expect(build('wydatek', 400000, [d('a', 200000)]).progress!.inflows).toBeNull();
  });

  it('AC17b planned refunds with nothing received: wpłynęło 0 z +500 zł (ruling), the row shown without any CRDT', () => {
    const i = build('wydatek', 400000, [d('a', 200000)], [{ month: 7, amountMinor: 50000 }]).progress!.inflows!;
    expect(i.received).toBe('wpłynęło 0 z +500 zł');
    expect(i.saldo).toBe(z('saldo −2 000 zł'));
  });

  it('AC17b planned refunds and nothing pinned at all still show the row', () => {
    const i = build('wydatek', 400000, [], [{ month: 7, amountMinor: 50000 }]).progress!.inflows!;
    expect(i.received).toBe('wpłynęło 0 z +500 zł');
    expect(i.saldo).toBe('saldo 0 zł');
    expect(i.saldoPositive).toBe(false);
  });

  it('ruling: „z +Y zł” counts every planned refund, the next year’s included', () => {
    const i = build('wydatek', 400000, [d('a', 200000), c('r', 30000)], [{ month: 7, amountMinor: 30000 }, { month: 1, yearOffset: 1, amountMinor: 20000 }]).progress!.inflows!;
    expect(i.received).toBe('wpłynęło +300 z +500 zł');
  });

  it('AC17b saldo = Σ CRDT − Σ DBIT in exact grosze, rounded once: three 0,40 zł inflows read +1 zł, not 0', () => {
    const i = build('wydatek', 400000, [c('r1', 40), c('r2', 40), c('r3', 40)]).progress!.inflows!;
    expect(i.received).toBe('wpłynęło +1 zł');
    expect(i.saldo).toBe('saldo +1 zł');
    expect(i.saldoPositive).toBe(true);
  });

  it('AC17b saldo from exact grosze, not from rounded sums: 100,49 in − 100,50 out is −0,01 → 0 zł in ink', () => {
    const i = build('wydatek', 400000, [d('a', 10050), c('r', 10049)]).progress!.inflows!;
    expect(i.saldo).toBe('saldo 0 zł');
    expect(i.saldoPositive).toBe(false);
    // and 100,50 in − 99,49 out is +1,01 → +1 zł, where rounding first would give 101 − 99 = +2
    const j = build('wydatek', 400000, [d('a', 9949), c('r', 10050)]).progress!.inflows!;
    expect(j.saldo).toBe('saldo +1 zł');
  });

  it('ruling: zero saldo in ink', () => {
    const i = build('wydatek', 400000, [d('a', 100000), c('r', 100000)]).progress!.inflows!;
    expect(i.saldo).toBe('saldo 0 zł');
    expect(i.saldoPositive).toBe(false);
  });

  it('ruling: pins marked nie liczy się do not trigger the row and are not in the saldo', () => {
    expect(build('wydatek', 400000, [d('a', 100000), c('x', 30000, { excludedFromTotals: true })]).progress!.inflows).toBeNull();
    const i = build('wydatek', 400000, [d('a', 100000), c('r', 20000), c('x', 30000, { excludedFromTotals: true }), d('y', 70000, { excludedFromTotals: true })]).progress!.inflows!;
    expect(i.received).toBe('wpłynęło +200 zł');
    expect(i.saldo).toBe('saldo −800 zł');
  });

  it('AC17b a split CRDT part counts by its part amount', () => {
    const whole = row('s', 90000, 'CRDT', { resolvedDate: '2027-05-12', extraParts: [{ categoryId: 'split-part', amountMinor: 25000 }] });
    const i = build('wydatek', 400000, [d('a', 100000), { r: whole, part: 'split-part' }]).progress!.inflows!;
    expect(i.received).toBe('wpłynęło +250 zł');
    expect(i.saldo).toBe('saldo −750 zł');
  });

  it('ruling: the row is hidden on mixed currencies (no figure over two currencies)', () => {
    const s = build('wydatek', 400000, [d('a', 100000), c('r', 3000, { currency: 'EUR' })]);
    expect(s.progress).toBeNull();
  });

  it('ruling: a wpływ with CRDT only gets no row', () => {
    expect(build('wplyw', 400000, [c('a', 300000)]).progress!.inflows).toBeNull();
  });

  it('ruling: a wpływ with a pinned DBIT reads wydano −X zł and the saldo', () => {
    const i = build('wplyw', 400000, [c('a', 500000), d('b', 20000)]).progress!.inflows!;
    expect(i.received).toBe('wydano −200 zł');
    expect(i.saldo).toBe(z('saldo +4 800 zł'));
    expect(i.saldoPositive).toBe(true);
  });

  it('ruling: a wpływ whose only DBIT is marked nie liczy się gets no row', () => {
    expect(build('wplyw', 400000, [c('a', 500000), d('b', 20000, { excludedFromTotals: true })]).progress!.inflows).toBeNull();
  });

  it('AC17b replaces the old „· zwroty … z …” suffix: no caption carries it', () => {
    for (const s of [
      build('wydatek', 400000, [d('a', 200000), c('r', 30000)], [{ month: 7, amountMinor: 50000 }]),
      build('wydatek', 400000, [d('a', 500000), c('r', 30000)], [{ month: 7, amountMinor: 50000 }]),
      build('wplyw', 400000, [c('a', 500000), d('b', 20000)]),
    ]) {
      expect(s.progress!.caption).not.toMatch(/zwroty/);
      expect(s.progress!.caption).not.toMatch(/ · /);
    }
  });
});

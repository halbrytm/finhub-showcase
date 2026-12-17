/** R1/R2: real presentation builders and React markup; invented data, no database or bank I/O. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { itemView } from '@shared/budget/items.ts';
import type { PreviousPlanItem } from '@shared/budget/types.ts';
import type { RowView } from '@/lib/transakcje/view';
import type { PinPickerData } from '@/lib/budget/pin-picker';
import { row, pin } from '../budget-b5b1/fixtures.ts';

vi.mock('@/components/nav-link', () => ({ default: 'a' }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/components/navigation-provider', () => ({ useNavigate: () => ({ replace: vi.fn() }) }));
vi.mock('@/lib/usage/actions', () => ({ actionContext: () => ({}), trackAction: vi.fn(), useUsageFlow: () => vi.fn(), useUsageError: () => {} }));
vi.mock('@/app/(app)/budzet/actions', () => ({ deleteItem: vi.fn(), setItemRealised: vi.fn() }));
vi.mock('@/components/budget-item/item-form', () => ({ DeleteConfirm: () => null }));
vi.mock('@/components/budget-item/opens-form-link', () => ({ OpensFormLink: 'a' }));
vi.mock('@/app/(app)/transakcje/actions', () => ({ linkPair: vi.fn() }));
vi.mock('@/app/(app)/transakcje/budget-actions', () => ({ pinPiece: vi.fn() }));
vi.mock('@/components/category-drawer/item-list', () => ({ ItemList: () => null }));
const { buildItemScreen } = await import(process.env.FINHUB_AUDIT_MODEL_COPY ?? '../../src/lib/budget/item-screen.ts') as typeof import('../../src/lib/budget/item-screen.ts');
const { ItemScreenView } = await import(process.env.FINHUB_AUDIT_ITEM_COPY ?? '../../src/components/budget-item/item-screen.tsx') as typeof import('../../src/components/budget-item/item-screen.tsx');
const { PinPicker } = await import(process.env.FINHUB_AUDIT_PIN_COPY ?? '../../src/app/(app)/transakcje/[id]/przypnij/pin-picker.tsx') as typeof import('../../src/app/(app)/transakcje/[id]/przypnij/pin-picker.tsx');
const { PairPicker } = await import(process.env.FINHUB_AUDIT_PAIR_COPY ?? '../../src/app/(app)/transakcje/[id]/polacz/pair-picker.tsx') as typeof import('../../src/app/(app)/transakcje/[id]/polacz/pair-picker.tsx');

beforeEach(() => vi.stubGlobal('React', { createElement }));
afterEach(() => vi.unstubAllGlobals());
const marker = '<span class="sr-only"> oczekuje na zaksięgowanie</span>';
function assertAmount(html: string, pending: boolean, amount: string) {
  expect(html).toContain(amount);
  if (pending) {
    expect(html).toContain(marker);
    expect(html).toMatch(/class="[^"]*\btext-ink-muted\b[^"]*">[^<]*zł/);
    expect(html).toContain('<path d="M6 2h12"');
    expect(html).toMatch(/<svg[^>]*aria-hidden="true"/);
  } else {
    expect(html).not.toContain('oczekuje na zaksięgowanie');
    expect(html).not.toContain('M6 2h12');
    expect(html).toMatch(/class="[^"]*\btext-ink\b[^"]*">[^<]*zł/);
  }
  // Neither an amount nor its ancestor is allowed to make a transaction inflow green.
  expect(html).not.toMatch(/\btext-accent\b/);
}
function itemScreen() {
  const item: PreviousPlanItem = { id: 'item', name: 'Invented journey', categoryId: 'piece-category', kind: 'wydatek', suggestion: false, payments: [{ month: 6, amountMinor: 100000 }], refunds: [{ month: 6, amountMinor: 20000 }] };
  const rows = [row('hold', 12345, 'CRDT'), row('booked', 23456, 'CRDT'), row('split', 34567, 'DBIT', { extraParts: [{ categoryId: 'extra', amountMinor: 4567 }] })];
  const pins = [pin('hold'), pin('booked'), pin('split'), pin('split', 'item', 'extra')];
  return buildItemScreen({ item, view: itemView({ planYear: 2027, item }, { today: '2027-06-20', rows, pins })!, rows, pins, today: '2027-06-20', pendingIds: new Set(['hold', 'split', 'not-a-piece']), categories: new Map() });
}
it('R1 pending data follows each transaction into whole, split-part and remainder pieces, not neighbouring booked pieces', () => {
  const s = itemScreen();
  expect(s.pieces).toHaveLength(4);
  expect(s.pieces.map(p => [p.transactionId, p.pending]).sort()).toEqual([['booked', false], ['hold', true], ['split', true], ['split', true]]);
});
it('R1 R2 item pieces: grey hourglass only when pending; booked inflow ink; computed saldo and planned refund still green', () => {
  const screen = itemScreen();
  const html = renderToStaticMarkup(createElement(ItemScreenView, { itemId: 'item', pinCount: 4, screen, backHref: '/back', editHref: '/edit' }));
  const pieces = [...html.matchAll(/<li[^>]*data-item-piece="true"[\s\S]*?<\/li>/g)].map(m => m[0]);
  expect(pieces).toHaveLength(4);
  for (const piece of screen.pieces) {
    const rendered = pieces.find(p => p.includes(`/transakcje/${piece.transactionId}`) && p.includes(piece.amount));
    expect(rendered).toBeDefined();
    assertAmount(rendered!, piece.pending, piece.amount);
  }
  expect(html).toMatch(/data-item-saldo="positive"[^>]*class="[^"]*text-accent/);
  expect(html).toMatch(/data-item-refund="true"[\s\S]*?class="[^"]*text-accent[^>]*>\+200 zł/);
});
for (const pending of [true, false]) {
  it(`R1 R2 pin picker top inflow pending=${pending}`, () => {
    const row = { title: 'Invented inflow', resolvedDate: '2027-06-15', amount: '+123,45 zł', pending } as RowView;
    const picker = { piece: { part: null, amount: '123,45 zł', categoryName: 'Invented', pin: null, flagged: false }, section: { split: false, year: 2027 }, items: [] } as unknown as PinPickerData;
    const html = renderToStaticMarkup(createElement(PinPicker, { transactionId: 'tx', row, picker, detailsHref: '/back', newItemHref: null }));
    const top = html.slice(html.indexOf('<div data-picker-row'), html.indexOf('</main>'));
    assertAmount(top, pending, '+123,45 zł');
  });
  it(`R1 R2 pair picker top and CRDT candidate pending=${pending}`, () => {
    for (const direction of ['CRDT', 'DBIT'] as const) {
      const topAmount = direction === 'CRDT' ? '+123,45 zł' : '−123,45 zł';
      const candidateAmount = direction === 'CRDT' ? '−123,45 zł' : '+123,45 zł';
      const r = { id: 'tx', title: 'Invented transfer', date: '15.06', accountName: 'Invented bank', amount: topAmount, pending };
      const html = renderToStaticMarkup(createElement(PairPicker, { transactionId: 'tx', detailsHref: '/back', picker: { row: r, month: '2027-06', direction, windowDays: 4, candidates: [{ ...r, id: 'candidate', amount: candidateAmount }] } }));
      const top = html.slice(html.indexOf('<div data-picker-row'), html.indexOf('<h2'));
      assertAmount(top, pending, topAmount);
      const candidate = html.match(/<label[^>]*data-candidate[\s\S]*?<\/label>/)?.[0];
      expect(candidate).toBeDefined();
      // The radio's accent is not an amount. Assert the amount itself and its wrapping div, not the radio.
      const amount = candidate!.slice(candidate!.lastIndexOf('<div'));
      assertAmount(amount, pending, candidateAmount);
    }
  });
}

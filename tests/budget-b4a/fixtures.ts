import type { ListRow } from '../../supabase/functions/_shared/transactions/filter.ts';
import type { PlanLineMonth, PreviousPlan, PreviousPlanLine, Side } from '../../supabase/functions/_shared/budget/types.ts';
import type { PrefillContext, PrefilledLine } from '../../supabase/functions/_shared/budget/prefill.ts';

// Invented fixtures only. No environment, loader, clock, database or bank.
export const twelve = (value: number) => Array<number>(12).fill(value);
export function months(amounts = twelve(0), refunds = twelve(0)): PlanLineMonth[] {
  return amounts.map((amountMinor, i) => ({ amountMinor, refundMinor: refunds[i]!, edited: false, refundEdited: false }));
}
export function row(id: string, month: number, amountMinor: number, direction: ListRow['direction'] = 'DBIT', changes: Partial<ListRow> = {}): ListRow {
  return { id, categoryId: 'expense', amountMinor, direction, currency: 'PLN', accountId: 'invented-account',
    resolvedDate: `2026-${String(month).padStart(2, '0')}-15`, merchantDisplay: 'Invented shop', descriptionRaw: null,
    categoryIsOwnTransfer: false, excludedFromTotals: false, ...changes };
}
export function oldLine(categoryId: string | null = 'expense', amounts = twelve(0), changes: Partial<PreviousPlanLine> = {}): PreviousPlanLine {
  return { kind: categoryId === null ? 'drobne' : 'category', categoryId, mode: 'average', refund: null, months: months(amounts), ...changes };
}
export function oldPlan(changes: Partial<PreviousPlan> = {}): PreviousPlan {
  return { year: 2026, lines: [oldLine()], drobneMembers: [], items: [], ...changes };
}
export function context(rows: ListRow[] = [], changes: Partial<PrefillContext> = {}): PrefillContext {
  return { year: 2027, today: '2027-01-01', previousPlan: null,
    categories: [{ id: 'expense', side: 'wydatki' }],
    previousYear: { rows, sides: new Map<string, Side>([['expense', 'wydatki']]), pins: [], flags: [] }, ...changes };
}
export function requireLine(result: PrefilledLine | { kind: 'mixed-currencies' }): PrefilledLine {
  if (result.kind === 'mixed-currencies') throw new Error('Expected PLN prefill');
  return result;
}

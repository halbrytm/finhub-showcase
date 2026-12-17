import { warsawDate } from "@shared/calendar.ts";
import { transactionContext, type TransactionFacts } from "@shared/usage/transaction-context.ts";
import type { RowView } from "@/lib/transakcje/view";

// §2 „Transaction context”: the properties of an action on one transaction, from the row the screen
// already holds (`.ai/design/usage-events.md`). Computed by `transactionContext` in `_shared`; this only
// hands it the row's facts and today in Warsaw.

export type UsageContext = Record<string, string | boolean>;

/** The context of a screen that holds the facts itself (the loaders of Połącz and Podziel). */
export function factsContext(facts: TransactionFacts): UsageContext {
  return { ...transactionContext(facts, warsawDate(new Date())) };
}

/** The context of a row the screen draws. A row without the facts (a screen that did not build them)
 * sends no context rather than a guess. */
export function rowContext(row: RowView): UsageContext {
  if (row.txFacts === undefined) return {};
  return factsContext({
    ...row.txFacts,
    accountColour: row.accountColour,
    pending: row.pending,
    colorGroup: row.colorGroup,
    resolvedDate: row.resolvedDate,
    isNew: row.isNew,
  });
}

import { inMonth } from "@shared/month/labels.ts";
import { transactionCount } from "@shared/plural.ts";
import type { ResultSumView } from "./view";

// The line above a narrowed list's results — a search or a filter (transaction list spec §4.8, frames
// L1 and L5, #231): „11 transakcji w całej
// historii · −1 486,20 zł", or in one-month mode „4 transakcje we wrześniu · −320,00 zł". The count
// and the figure are the summary's, drawn as they are: the figure is already „—" when a counted row
// is not in złoty, and nothing is recomputed here. Pure Polish text, no I/O.

/** The words of the line for the summary's `total`; `month` is the month of one-month mode, or
 * `null` in the stream (the whole history). */
export function searchLineOf(total: Pick<ResultSumView, "count" | "text">, month: string | null): string {
  const where = month === null ? "w całej historii" : inMonth(month);
  return `${transactionCount(total.count)} ${where} · ${total.text}`;
}

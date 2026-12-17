/**
 * Moving a category into or out of „Drobne wydatki” (.ai/specs/2026-10-19-budget-2027.md §4.4;
 * task B4a; AC23, AC24). Only on a member's action (AC25 — the caller's); these functions compute
 * the new amounts and B4b writes them, with the membership and the line, in one transaction.
 *
 *   - **In** (AC23): Drobne(m) grows by the category's amount(m), every month; its own line goes.
 *   - **Out** (AC24): Drobne keeps its amounts; the category gets a line of zeros.
 *
 * Amounts only: a line's refunds, modes and hand-edit flags are not read or set here.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 * Integer grosze throughout.
 */

import { exactSum } from "./pieces.ts";

function checkLine(amounts: readonly number[], what: string): void {
  if (amounts.length !== 12) throw new Error(`budget: ${what} has 12 months, got ${amounts.length}`);
  for (const value of amounts) {
    if (!Number.isSafeInteger(value)) {
      throw new Error(`budget: a line amount is an integer of grosze, got ${value}`);
    }
  }
}

/**
 * Drobne's 12 amounts after `categoryAmounts` (the moving category's own line, `amountMinor`,
 * January first) join it: Drobne(m) + amount(m). `drobneAmounts` is `null` when the plan has no
 * Drobne line yet (it starts at zero, so the result is the category's amounts).
 */
export function moveIntoDrobne(
  drobneAmounts: readonly number[] | null,
  categoryAmounts: readonly number[],
): number[] {
  checkLine(categoryAmounts, "the category's line");
  if (drobneAmounts === null) return categoryAmounts.map((value) => exactSum([value]));
  checkLine(drobneAmounts, "the Drobne line");
  return drobneAmounts.map((value, i) => exactSum([value, categoryAmounts[i] as number]));
}

/** After a category leaves Drobne: Drobne's amounts unchanged, and the category's new line. */
export interface MoveOut {
  /** Drobne's 12 amounts, as they were. */
  drobneAmounts: number[];
  /** The category's new line: 12 zeros. */
  categoryAmounts: number[];
}

/** AC24: Drobne keeps `drobneAmounts`; the category leaving it gets a line of zeros. */
export function moveOutOfDrobne(drobneAmounts: readonly number[]): MoveOut {
  checkLine(drobneAmounts, "the Drobne line");
  return {
    drobneAmounts: [...drobneAmounts],
    categoryAmounts: Array.from({ length: 12 }, () => 0),
  };
}

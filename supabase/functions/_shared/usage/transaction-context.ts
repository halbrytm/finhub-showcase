/**
 * The coarse properties an action on one transaction carries (`.ai/design/usage-events.md` §2
 * „Transaction context”, owner 2026-11-06): direction, amount bucket, foreign currency, the category's
 * colour group, where the row came from, whether it is a hold, how old it is, whether it was new to the
 * member. Buckets and app-defined slugs only — never a category, account or merchant name, an exact
 * amount, a date or an id (§0).
 *
 * One pure function over facts the screen already holds about the row; it reads nothing. Every event
 * that takes the context gets it from here, so no event can drift from the others.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 */

import { txAgeBucket, txAmountBucket } from "./buckets.ts";

/** What the screen holds about a row, as the list and the details already draw it. */
export interface TransactionFacts {
  /** `credit_debit_indicator`: `DBIT` is out, `CRDT` is in (AGENTS.md: never from a sign). */
  direction: "DBIT" | "CRDT";
  /** Unsigned, minor units of `currency`. */
  amountMinor: number;
  /** ISO-4217. */
  currency: string;
  /** The row's account colour slug (`AccountColour`): `manual` is a cash entry, `sosna` an uploaded
   * Sosna account, everything else a bank. */
  accountColour: string;
  pending: boolean;
  /** The colour group slug of the row's category, `null` when it has none. */
  colorGroup: string | null;
  /** `YYYY-MM-DD`: the row's resolved date. */
  resolvedDate: string;
  /** New to the signed-in member when the action began; absent where the screen does not know it (then
   * `tx_new` is left out rather than guessed). */
  isNew?: boolean;
}

export interface TransactionContext {
  tx_direction: "out" | "in";
  tx_amount?: string;
  tx_foreign: boolean;
  tx_group: string;
  tx_source: "bank" | "cash" | "sosna";
  tx_pending: boolean;
  tx_age_days?: string;
  tx_new?: boolean;
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Whole days from `from` to `to`, both `YYYY-MM-DD`; `null` when either is not a date. */
function daysBetween(from: string, to: string): number | null {
  const a = DATE.exec(from);
  const b = DATE.exec(to);
  if (a === null || b === null) return null;
  const day = (m: RegExpExecArray) => Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86_400_000;
  return Math.round(day(b) - day(a));
}

/**
 * The context of an action on `facts`, with `today` as Warsaw's `YYYY-MM-DD`. `tx_group` is the slug the
 * row's category carries, or `none` for a row with no category. A bucket the value cannot be placed in
 * is left out rather than guessed.
 */
export function transactionContext(facts: TransactionFacts, today: string): TransactionContext {
  const amount = txAmountBucket(facts.amountMinor);
  const age = daysBetween(facts.resolvedDate, today);
  const ageBucket = age === null ? null : txAgeBucket(age);
  return {
    tx_direction: facts.direction === "DBIT" ? "out" : "in",
    ...(amount === null ? {} : { tx_amount: amount }),
    tx_foreign: facts.currency !== "PLN",
    tx_group: facts.colorGroup ?? "none",
    tx_source: facts.accountColour === "manual" ? "cash" : facts.accountColour === "sosna" ? "sosna" : "bank",
    tx_pending: facts.pending,
    ...(ageBucket === null ? {} : { tx_age_days: ageBucket }),
    ...(facts.isNew === undefined ? {} : { tx_new: facts.isNew }),
  };
}

/**
 * The bank-agnostic shape a per-bank normaliser produces for one
 * transaction, the upsert column policy that AC31 requires, and — since
 * step 2.1 — the field readers and constants both lazur.ts (step 1.5) and
 * orbita.ts (step 2.1) share rather than each carrying its own copy.
 *
 * Deliberately not per-bank: Lazur's mapper (./lazur.ts, step 1.5) and
 * Orbita's mapper (./orbita.ts, step 2.1) both resolve their own bank's
 * fields into this one shape, using the primitives below wherever a
 * primitive does not differ per bank (D06, §7.2's own table: which date
 * field resolves transaction_date_resolved, how the merchant is chosen and
 * where the operation type comes from are the only things each mapper still
 * decides for itself; everything else here is identical at both banks
 * because it is Enable Banking's own normalised schema, not a bank's).
 * Nothing here decides *which* bank a page came from — that is
 * ./mapper.ts's job (step 2.1, decision D2.1-A), not this file's.
 *
 * Dependency-free per AGENTS.md's "Domain logic lives in
 * supabase/functions/_shared/": no fetch, no database call, no clock.
 */

/** AC7: the app's own history starts 2026-01-01, regardless of which bank a
 * transaction came from (§3 "Out of scope", §7.2). Moved here from
 * lazur.ts (step 1.5, where it was measured against 1810 real Lazur rows —
 * see lazur.ts's own history for that measurement) when orbita.ts (step
 * 2.1) needed the identical constant; re-exported from lazur.ts unchanged
 * so nothing importing it from there has to change. */
export const NORMALISED_WINDOW_START = "2026-01-01";

/** The context every per-bank page mapper needs, and nothing more: which
 * internal account this page's transactions belong to (the page itself
 * carries no account identifier — the endpoint is per-account), and which
 * stored raw_payloads row they were derived from. Shared so
 * normaliseLazurPage and normaliseOrbitaPage take the exact same
 * signature and are interchangeable (D06/§7.2: "adding a bank means adding
 * a column here and a mapper"). */
export interface PageContext {
  /** public.accounts.id */
  accountId: string;
  /** public.raw_payloads.id — the page that produced these rows. */
  rawPayloadId: string;
}

export interface PageNormaliseResult {
  /** Only transactions that pass the BOOK filter (AC42) and the window
   * filter (AC7) — everything else stays in raw_payloads only and is not
   * represented here at all. */
  transactions: NormalisedTransaction[];
  /** AC11: how many of the rows above have an empty merchant. */
  withoutMerchantCount: number;
}

/** AC42: only BOOK is ever normalised, at every bank; every other status
 * stays in raw_payloads only. A one-line predicate, kept as a function
 * because Decision 1 for step 2.1 names it explicitly as one of the parts
 * to reuse rather than restate per bank. */
export function isBookStatus(raw: Record<string, unknown>): boolean {
  return raw["status"] === "BOOK";
}

/** Missing key, non-object body (e.g. the `{ raw_text }` wrapper a
 * non-JSON response is stored as) or a non-array value all mean "nothing
 * to normalise on this page" — never thrown, because none of them is a
 * malformed *transaction*, they are pages that never had transactions on
 * them in the first place (an empty page, or a stored refusal). Identical
 * at both banks: Enable Banking pages every account's transactions
 * endpoint the same way regardless of which bank it belongs to. */
export function extractTransactionsArray(page: unknown): unknown[] {
  if (typeof page !== "object" || page === null) return [];
  const value = (page as Record<string, unknown>)["transactions"];
  return Array.isArray(value) ? value : [];
}

export function readDateString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** A counterparty name as the bank wrote it, or null when the party object
 * is absent or carries no usable name. Never trimmed or reshaped here —
 * AC10 stores the merchant as the bank wrote it, and only the derived key
 * is normalised. */
export function readPartyName(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return null;
  const name = (value as Record<string, unknown>)["name"];
  return typeof name === "string" && name.length > 0 ? name : null;
}

/** AC2/R02: "the only permitted values are DBIT and CRDT" — never inferred
 * from a sign, at either bank. `bankLabel` only shapes the thrown
 * message's own text for whoever reads a stack trace; it is never
 * persisted (AC28 governs what `bank_connections.last_error` may hold, not
 * this). */
export function readDirection(value: unknown, bankLabel: string): "DBIT" | "CRDT" {
  if (value !== "DBIT" && value !== "CRDT") {
    throw new Error(`${bankLabel} normalise: credit_debit_indicator is neither DBIT nor CRDT`);
  }
  return value;
}

/**
 * D1.5-B: money is parsed as text, never as a number. Measured on all 1810
 * real Lazur rows (lazur.ts's original comment, step 1.5):
 * `transaction_amount.amount` is a JSON string, matches
 * `^[0-9]+\.[0-9]{2}$` every time, never carries a sign, never has more
 * than two decimals. Minor units are the digits with the dot removed, read
 * as an integer — `parseInt` on an all-digit string, which does no
 * floating-point arithmetic and is neither `parseFloat` nor `Number()`.
 *
 * Reused for Orbita (step 2.1, D06/§7.2) because `transaction_amount.{
 * amount, currency}` is Enable Banking's own unified schema, not Lazur's —
 * the same field names AC9 already uses for Orbita's `creditor` and
 * `remittance_information`. Not measured against real Orbita data (none
 * exists on this machine — AGENTS.md's "Status"), so a payload outside
 * this exact shape still throws rather than guesses, at either bank.
 */
export function parseAmount(value: unknown, bankLabel: string): { amountMinor: number; currency: string } {
  if (typeof value !== "object" || value === null) {
    throw new Error(`${bankLabel} normalise: transaction_amount is missing`);
  }
  const amount = (value as Record<string, unknown>)["amount"];
  const currency = (value as Record<string, unknown>)["currency"];
  if (typeof amount !== "string" || !/^[0-9]+\.[0-9]{2}$/.test(amount)) {
    throw new Error(`${bankLabel} normalise: transaction_amount.amount is not in the expected shape`);
  }
  if (typeof currency !== "string" || currency.length === 0) {
    throw new Error(`${bankLabel} normalise: transaction_amount.currency is missing`);
  }
  const digitsOnly = amount.replace(".", "");
  const amountMinor = parseInt(digitsOnly, 10);
  // `amountMinor` is a JS number, and a JS number is a double: it holds
  // integers exactly only up to 2^53-1. Above that, `parseInt` rounds
  // silently. The column itself is `bigint`, so the database would have
  // stored the exact value — the loss happens on this side. Caught by the
  // verifier on 2026-09-19 (step 1.5).
  if (!Number.isSafeInteger(amountMinor)) {
    throw new Error(`${bankLabel} normalise: transaction_amount.amount exceeds exact integer range`);
  }
  return { amountMinor, currency };
}

/**
 * AC10: upper-case, then each *run* of digits to a single `#`, then
 * collapse whitespace runs to one space, then trim (D1.5-E — the trim is
 * `/cto`'s addition; AC10 does not itself say to trim, but without it a
 * leading space would split one merchant into two keys). Applies at every
 * bank: AC10 states the rule once, for "the" normalised lookup key, not
 * per bank.
 *
 * Order matters: digits are collapsed before whitespace, so "SKLEP  12345
 * WARSZAWA" becomes "SKLEP # WARSZAWA", not "SKLEP # WARSZAWA" with a
 * doubled space, and a run of any length collapses to exactly one `#`
 * rather than one `#` per digit.
 */
export function deriveMerchantKey(merchant: string): string {
  return merchant
    .toUpperCase()
    .replace(/\d+/g, "#")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * A transaction's **title key** (AC63, step 3.5a): its `description_raw`
 * under AC10's transform — upper-case, each run of digits to a single `#`,
 * whitespace runs to one space, trimmed. One definition, shared by the
 * seeding command (`scripts/seed-mixed-merchants/`) and, at step 3.5b, by
 * categorisation on arrival, so the two can never disagree about what makes
 * two transfers "the same title".
 *
 * Returns `null` for a null description, and for one that is blank — empty,
 * or only whitespace — because a key that would be `""` identifies nothing:
 * such a transaction has no title to key on. Never the empty string.
 */
export function deriveTitleKey(descriptionRaw: string | null): string | null {
  if (descriptionRaw === null) return null;
  const key = deriveMerchantKey(descriptionRaw);
  return key.length > 0 ? key : null;
}

/** Where a transaction's merchant came from (AC63): the counterparty name
 * (a **transfer**) or the description, `remittance_information[0]` (a
 * **card payment**), under AC8/AC9. Mirrors the `check` on
 * `public.transactions.merchant_source`
 * (supabase/migrations/20260929180000_merchant_source_and_settings.sql). */
export type MerchantSource = "counterparty" | "description";

/**
 * AC63: `null` when there is no merchant at all; otherwise `counterparty`
 * exactly when the mapper's counterparty candidate was the one chosen
 * (`fromCounterparty`), and `description` when it fell back to
 * `remittance_information[0]`. The mapper decides *which* candidate wins —
 * per bank, AC8 vs AC9 — and passes only that fact, so this stays one
 * definition of how the merchant's origin becomes the stored value.
 */
export function resolveMerchantSource(
  merchantDisplay: string | null,
  fromCounterparty: boolean,
): MerchantSource | null {
  if (merchantDisplay === null) return null;
  return fromCounterparty ? "counterparty" : "description";
}

/** AC10 applied uniformly: an empty or absent merchant is stored as null,
 * never as `""`, and the key is only ever derived from a non-empty display
 * value. Shared because both banks finalise a merchant the same way once
 * each has picked its own candidate string — AC8 and AC9 differ only in
 * *which* candidate (Lazur's direction-conditional counterparty vs
 * Orbita's unconditional `creditor.name`), never in how the chosen string
 * becomes `merchantDisplay`/`merchantKey`. */
export function finaliseMerchant(merchantRaw: string | null): {
  merchantDisplay: string | null;
  merchantKey: string | null;
} {
  const merchantDisplay = merchantRaw !== null && merchantRaw.length > 0 ? merchantRaw : null;
  const merchantKey = merchantDisplay === null ? null : deriveMerchantKey(merchantDisplay);
  return { merchantDisplay, merchantKey };
}

/** §6: "description_raw ... kept because the merchant is a guess derived
 * from it" — both remittance_information lines, in the order the bank
 * sent them, joined the same way at both banks. Not itself governed by a
 * numbered AC; an interpretation of the schema comment, as lazur.ts
 * originally flagged it (step 1.5's implementation report). */
export function joinRemittanceInformation(remittance: unknown[]): string | null {
  return (
    remittance.filter((entry): entry is string => typeof entry === "string").join(" / ") || null
  );
}

/** public.transactions columns this step is allowed to touch on an upsert
 * (AC31, D1.5-H). `category_id` and `category_source` are deliberately
 * absent from this type: a value that is never produced cannot be written,
 * so the upsert built from this shape can never overwrite a category a
 * human — or the import (phase 3) — has already set. Categorisation on
 * arrival (AC12–AC14) is a separate step and, per its own scope, is not
 * built here. */
export interface NormalisedTransaction {
  accountId: string;
  entryReference: string;
  /** The bank's own field, as received (AC6). Nullable here because the
   * mapper reads it off the payload without assuming it is present; the
   * database's own `not null` constraint
   * (supabase/migrations/20260918210515_initial_schema.sql) is the actual
   * enforcement for Lazur, where it is filled on every observed row. */
  bookingDate: string | null;
  /** The bank's own field, as received (AC6). Null when the bank did not
   * send it — the normal case at Lazur for `value_date`, and the case this
   * step's fallback exists for when `transaction_date` itself is absent. */
  transactionDate: string | null;
  valueDate: string | null;
  /** AC6: the app's own date, already resolved by the per-bank mapper. */
  transactionDateResolved: string;
  /** AC42, amended by job 5 §4.1: "BOOK" at every bank; "HOLD" only from
   * Lazur's mapper (a pending card operation). A mapper filters every other
   * status out before constructing this shape. */
  status: "BOOK" | "HOLD";
  /** Minor units, unsigned (AC1, AC2, R02) — never a float, and never
   * derived by multiplying a decimal amount. */
  amountMinor: number;
  currency: string;
  direction: "DBIT" | "CRDT";
  descriptionRaw: string | null;
  merchantDisplay: string | null;
  merchantKey: string | null;
  /** AC63 (step 3.5a): whether the merchant came from the counterparty name
   * (a transfer) or from the description (a card payment); `null` exactly
   * when `merchantDisplay` is `null`. Payload-derived, so an upsert writes
   * it (AC31 governs only the category columns). */
  merchantSource: MerchantSource | null;
  operationType: string | null;
  /** The counterparty's account number, normalised (`PL` + 26 digits or a
   * generic IBAN), or null. Lazur and Iskra (AC40, #157); Orbita sends none. Payload-
   * derived, so an upsert writes it. */
  counterpartyNumber: string | null;
  /** Which stored page this row came from (§6 "raw_payload_id"), so a
   * re-parse can find its source. */
  rawPayloadId: string;
}

/**
 * Builds the exact object `supabase/functions/sync/index.ts` sends to
 * `.from("transactions").upsert(rows, { onConflict: "account_id,entry_reference" })`.
 *
 * Column names match `public.transactions`
 * (supabase/migrations/20260918210515_initial_schema.sql:78-109). PostgREST's
 * merge-duplicates upsert generates `ON CONFLICT (...) DO UPDATE SET col =
 * excluded.col` only for the columns present in the request body — so the
 * fact that `category_id` and `category_source` are never keys on the
 * object this function returns is what makes AC31 true on every conflict,
 * not a runtime check. On a fresh insert the same two columns are simply
 * left at their column default, which is null (§6: "category_id nullable"),
 * matching this step's own scope: categorisation on arrival is a later
 * step and nothing here may set either column.
 */
export function toUpsertRow(row: NormalisedTransaction): Record<string, unknown> {
  return {
    account_id: row.accountId,
    entry_reference: row.entryReference,
    booking_date: row.bookingDate,
    transaction_date: row.transactionDate,
    value_date: row.valueDate,
    transaction_date_resolved: row.transactionDateResolved,
    status: row.status,
    amount_minor: row.amountMinor,
    currency: row.currency,
    direction: row.direction,
    description_raw: row.descriptionRaw,
    merchant_display: row.merchantDisplay,
    merchant_key: row.merchantKey,
    merchant_source: row.merchantSource,
    operation_type: row.operationType,
    counterparty_number: row.counterpartyNumber,
    raw_payload_id: row.rawPayloadId,
  };
}

/**
 * Normalises one Lazur `GET /accounts/{uid}/transactions` page body into
 * rows ready to be upserted into `public.transactions`.
 *
 * Step 1.5 of .ai/specs/2026-09-16-eb-sync-and-history-import.md
 * (AC3, AC6, AC7, AC8, AC10, AC11, AC31, AC42). Decisions D1.5-A..J are
 * `/cto`'s, recorded in `.ai/review/1.5-normalise-lazur.md`.
 *
 * D1.5-A: a pure mapper. One raw page body plus its account context in,
 * normalised rows out — no `fetch`, no database call, no clock of its own.
 * `supabase/functions/sync/index.ts` calls this after that page's raw row
 * has already been stored (see `storeRawPayload` there), so AC4's ordering
 * — persist verbatim before deriving anything — is unaffected by this file.
 *
 * Every numeric measurement in the comments below was taken against the
 * 19 real raw_payloads rows / 1810 real Lazur transactions on the local
 * stack on 2026-09-19 (re-derived independently of `.ai/review/
 * 1.5-normalise-lazur.md`, which reports the same figures) and against
 * `spike/eb/eb.py`'s field-name table (lines 59-78); no value from those
 * rows is used in code or comments, only shapes and counts.
 *
 * Step 2.1: the constant, the field readers, `deriveMerchantKey` and the
 * page/context/result shapes below moved to ./transaction.ts, unchanged in
 * behaviour, so orbita.ts's mapper can share them — see that file's own
 * header for which parts are bank-independent and why. What stays here,
 * because §7.2's table says it differs per bank: `transaction_date` (not
 * `value_date`) resolves the date, the merchant is the direction-conditional
 * counterparty (AC8), and the operation type is
 * `remittance_information[1]` (not `bank_transaction_code.code`).
 *
 * #157 Iskra-2: Iskra Bank sends Lazur's row shape with the counterparty
 * names missing (docs/bank-behaviour.md § Iskra → "Row layout"), so ./iskra.ts
 * applies these same rules through `normaliseLazurShapePage` below — the page
 * loop and the per-row function, parameterised only by the bank label in
 * thrown messages and by whether `HOLD` is accepted (Lazur only: job 5 §4.1
 * amended sync AC42 for "the Lazur mapper"). `normaliseLazurPage` passes
 * exactly what it passed before, so Lazur's output is unchanged.
 */
import { normaliseNumber } from "../pairs/number.ts";
import {
  deriveMerchantKey,
  extractTransactionsArray,
  finaliseMerchant,
  joinRemittanceInformation,
  NORMALISED_WINDOW_START,
  parseAmount,
  readDateString,
  readDirection,
  readPartyName,
  resolveMerchantSource,
  type NormalisedTransaction,
  type PageContext,
  type PageNormaliseResult,
} from "./transaction.ts";

export { deriveMerchantKey, NORMALISED_WINDOW_START };

/**
 * Normalises one page. Never throws for a shape this endpoint is known to
 * send in the ordinary course of paging or failing (an empty page, a page
 * whose `transactions` key is missing, a transaction of a status other than
 * `BOOK`, a transaction with no merchant). Throws only when a transaction
 * that would otherwise be kept (BOOK, in-window) is missing a field this
 * step cannot build a valid row without, or carries `transaction_amount` in
 * a shape other than the one measured on all 1810 real rows (D1.5-B) — the
 * page itself is already durable in `raw_payloads` by the time this runs,
 * so nothing is lost by refusing to guess.
 */
export function normaliseLazurPage(page: unknown, context: PageContext): PageNormaliseResult {
  return normaliseLazurShapePage(page, context, LAZUR_OPTIONS);
}

/**
 * What differs between the banks that share Lazur's row rules (#157). Only
 * these two things; every rule in `normaliseOne` is otherwise identical.
 */
export interface LazurShapeOptions {
  /** Shapes the thrown messages' own text only (`"<label> normalise: …"`);
   * never persisted — the same role `bankLabel` has in ./transaction.ts. */
  bankLabel: string;
  /** Job 5 §4.1 amended sync AC42 for the Lazur mapper alone: `true` keeps a
   * `HOLD` row, `false` keeps `BOOK` only (AC42 as written). */
  acceptHold: boolean;
  /** #157 round 2: `true` treats a `remittance_information[0]` that is blank
   * after trimming (empty or whitespace only) as absent, so the row has no
   * merchant (null display, key and source; counted by AC11) — Iskra's rule.
   * `false` keeps Lazur's output exactly as before this option existed. */
  blankRemittanceIsAbsent: boolean;
}

const LAZUR_OPTIONS: LazurShapeOptions = { bankLabel: "lazur", acceptHold: true, blankRemittanceIsAbsent: false };

/** Lazur's page rules (dedup, AC11's count, `normaliseOne`) under `options`.
 * `normaliseLazurPage` and ./iskra.ts's `normaliseIngPage` are its callers. */
export function normaliseLazurShapePage(
  page: unknown,
  context: PageContext,
  options: LazurShapeOptions,
): PageNormaliseResult {
  const rawTransactions = extractTransactionsArray(page);
  // AC3: keep exactly one row per entry_reference even before this page
  // reaches the database. Measured: 1810 distinct (account, entry_reference)
  // pairs across 1810 real rows, so a repeat inside one page is fixture-only
  // — but it matters more than most fixture-only paths, because
  // `.upsert(rows, { onConflict: "account_id,entry_reference" })` sends every
  // row in this array as one statement, and Postgres's own `ON CONFLICT DO
  // UPDATE` refuses outright to affect the same conflict target twice in a
  // single statement ("cardinality violation"). Deduplicating here, not only
  // relying on the table's unique constraint, is what keeps that case from
  // failing the whole run. Last occurrence wins: deterministic, and the
  // natural reading if the bank ever sent a correction within one page.
  const byEntryReference = new Map<string, NormalisedTransaction>();

  for (const raw of rawTransactions) {
    const row = normaliseOne(raw, context, options);
    if (row === null) continue;
    byEntryReference.set(row.entryReference, row);
  }

  const transactions = Array.from(byEntryReference.values());
  // AC11: computed from the final, deduplicated rows — a transaction later
  // overwritten by a same-page repeat must not be double-counted.
  const withoutMerchantCount = transactions.filter((row) => row.merchantDisplay === null).length;

  return { transactions, withoutMerchantCount };
}

function normaliseOne(
  raw: unknown,
  context: PageContext,
  options: LazurShapeOptions,
): NormalisedTransaction | null {
  if (typeof raw !== "object" || raw === null) return null;
  const t = raw as Record<string, unknown>;

  // AC42, amended by job 5 §4.1: BOOK and HOLD are normalised; every other
  // status (measured: none, on all 1810 real rows — this branch is
  // fixture-only) stays in raw_payloads only. Checked before anything else,
  // so a transaction this step will never store cannot also make it throw
  // over an unrelated shape problem. A HOLD has a null `booking_date` and
  // the real purchase date in `transaction_date` (docs/bank-behaviour.md):
  // the resolution below already gives it that date, and `bookingDate` stays
  // null for it. Orbita's mapper and `isBookStatus` stay BOOK-only, and so
  // does Iskra's (#157: `acceptHold: false`).
  const rawStatus = t["status"];
  let status: "BOOK" | "HOLD";
  if (rawStatus === "BOOK") status = "BOOK";
  else if (rawStatus === "HOLD" && options.acceptHold) status = "HOLD";
  else return null;

  const bookingDate = readDateString(t["booking_date"]);
  const transactionDate = readDateString(t["transaction_date"]);
  const valueDate = readDateString(t["value_date"]);
  // AC6, D1.5-C: Lazur resolves from transaction_date, falling back to
  // booking_date when absent. Measured: transaction_date is filled on
  // 1810/1810 real rows, so the fallback never fires on real data — proven
  // by fixture only, per the step's implementation report.
  const transactionDateResolved = transactionDate ?? bookingDate;
  if (transactionDateResolved === null) {
    throw new Error(
      `${options.bankLabel} normalise: transaction has neither transaction_date nor booking_date`,
    );
  }

  // AC7: the window filter, against the resolved date only, never a bank
  // field. Measured: 1239/1810 real rows are kept, 571 drop.
  if (transactionDateResolved < NORMALISED_WINDOW_START) return null;

  const entryReference = t["entry_reference"];
  if (typeof entryReference !== "string" || entryReference.length === 0) {
    // AC3's dedup key. Without it this row could never be upserted
    // idempotently, so a page missing it is treated the same as a
    // malformed amount (D1.5-B): stop rather than guess.
    throw new Error(`${options.bankLabel} normalise: transaction has no entry_reference`);
  }

  // AC2/R02: "the only permitted values are DBIT and CRDT" — never
  // inferred from a sign. Measured: 1683 DBIT, 127 CRDT on all 1810 real
  // rows; a third value is fixture-only.
  const direction = readDirection(t["credit_debit_indicator"], options.bankLabel);

  const { amountMinor, currency } = parseAmount(t["transaction_amount"], options.bankLabel);

  const remittance = Array.isArray(t["remittance_information"])
    ? (t["remittance_information"] as unknown[])
    : [];
  // AC8: merchant from element 0, operation type from element 1 when
  // present. Measured: two elements on 1789/1810 real rows, one element on
  // 21 — both branches are real, not fixture-only.
  // AC8, amended 2026-09-19 by the owner after reading his own data.
  //
  // The original criterion said the merchant is `remittance_information[0]`,
  // full stop. That is right for a card purchase and wrong for a transfer,
  // where element 0 is the *title the payer typed* and the counterparty sits
  // in its own field. It produced "11.10 O 14:30 UROCZYSTY OBIAD" as a
  // merchant name, and made every payment to one recipient a different
  // merchant whenever the title carried an invoice number.
  //
  // Measured over the 1239 in-window transactions of the first real sync:
  // the split is total and has no grey zone. Card purchases (874) carry no
  // counterparty name at all; transfers, BLIK and parking (316) carry one on
  // every single row. Among the 38 counterparties paid more than once, the
  // description yields 83 distinct keys and the counterparty yields 38 —
  // with two recipients producing 8 and 9 keys across 9 transactions each.
  //
  // This is the rule the spec already carried for Orbita (AC9), written for
  // the wrong bank. Direction decides which side is the counterparty, and it
  // decides it alone: on a debit the creditor is who was paid, on a credit the
  // debtor is who paid.
  //
  // There is deliberately **no** fallback to the other side. An earlier version
  // had one, added as harmless defence, and it was not harmless: on a debit
  // carrying only a debtor, the debtor is the *account holder* — so the
  // "merchant" would have become the owner's own name, which is worse than the
  // description it displaced. Caught by the verifier on 2026-09-19. When the
  // side that matters is absent, the description is the answer.
  //
  // Contrast with Orbita (orbita.ts, AC9, step 2.1): there is no
  // direction-conditional side there either, but for the opposite reason —
  // AC9 names only `creditor.name`, on either direction, with no debtor
  // fallback at all.
  const counterpartyRaw =
    direction === "DBIT" ? readPartyName(t["creditor"]) : readPartyName(t["debtor"]);
  // AC8, clarified 2026-09-29 (step 4.4): a counterparty name that is
  // empty or only whitespace is not "present" — mirrors orbita.ts's own
  // creditor.name check (AC9, step 2.1 round 1 verdict). Kept local here,
  // not moved into the shared readPartyName (transaction.ts), for the same
  // reason orbita.ts's own comment gives: readPartyName is untrimmed by
  // design (AC10: "stores the merchant as the bank wrote it"), and each
  // bank's own mapper decides what counts as "present" for its own
  // fallback rule (Lazur's is direction-conditional; Orbita's is not).
  const counterparty =
    counterpartyRaw !== null && counterpartyRaw.trim().length > 0 ? counterpartyRaw : null;
  const remittanceFirst = typeof remittance[0] === "string" ? remittance[0] : null;
  const description =
    options.blankRemittanceIsAbsent && remittanceFirst !== null && remittanceFirst.trim().length === 0
      ? null
      : remittanceFirst;
  const merchantRaw = counterparty ?? description;
  // AC11: an empty (or absent) merchant is stored as empty, not as "".
  // Measured: 0/1810 real rows have an empty remittance_information[0] —
  // this branch is fixture-only.
  const { merchantDisplay, merchantKey } = finaliseMerchant(merchantRaw);
  // AC63 (step 3.5a): a merchant taken from the counterparty is a transfer,
  // one taken from remittance_information[0] a card payment. `counterparty`
  // is non-null only when it is a non-blank name, so whenever it is non-null
  // it *is* the merchant chosen above.
  const merchantSource = resolveMerchantSource(merchantDisplay, counterparty !== null);
  const operationType =
    remittance.length > 1 && typeof remittance[1] === "string" ? (remittance[1] as string) : null;

  return {
    accountId: context.accountId,
    entryReference,
    bookingDate,
    transactionDate,
    valueDate,
    transactionDateResolved,
    status,
    amountMinor,
    currency,
    direction,
    // The bank's fuller text, kept distinct from merchantDisplay (§6:
    // "description_raw ... kept because the merchant is a guess derived
    // from it") — both remittance_information lines, in the order the bank
    // sent them. Not itself governed by a numbered AC; an interpretation of
    // the schema comment, flagged as such in the step's implementation
    // report.
    descriptionRaw: joinRemittanceInformation(remittance),
    merchantDisplay,
    merchantKey,
    merchantSource,
    operationType,
    counterpartyNumber: readCounterpartyNumber(
      direction === "DBIT" ? t["creditor_account"] : t["debtor_account"],
    ),
    rawPayloadId: context.rawPayloadId,
  };
}

/**
 * AC40: the counterparty's account number from the side `normaliseOne` picks
 * by direction (`creditor_account` on a DBIT, `debtor_account` on a CRDT) —
 * never the account holder's own side. Lazur sends a BBAN as
 * `{iban: null, other: {identification, ...}}` (docs/bank-behaviour.md,
 * "Account numbers"): a non-null `iban` wins, else `other.identification`.
 * Normalised with `normaliseNumber` (26 digits become `PL` + digits) and kept
 * only with an account-number shape, otherwise null.
 *
 * KEEP IN STEP WITH supabase/migrations/20261004180000_counterparty_backfill.sql,
 * which holds a one-off SQL copy of this rule for existing rows.
 */
function readCounterpartyNumber(account: unknown): string | null {
  if (typeof account !== "object" || account === null) return null;
  const a = account as Record<string, unknown>;
  const fromIban = typeof a["iban"] === "string" ? normaliseNumber(a["iban"]) : "";
  let value = fromIban;
  if (value.length === 0) {
    const other = a["other"];
    const id =
      typeof other === "object" && other !== null
        ? (other as Record<string, unknown>)["identification"]
        : undefined;
    value = typeof id === "string" ? normaliseNumber(id) : "";
  }
  if (/^PL[0-9]{26}$/.test(value) || /^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/.test(value)) return value;
  return null;
}

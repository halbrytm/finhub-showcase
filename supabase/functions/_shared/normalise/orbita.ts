/**
 * Normalises one Orbita `GET /accounts/{uid}/transactions` page body into
 * rows ready to be upserted into `public.transactions`.
 *
 * Step 2.1 of .ai/specs/2026-09-16-eb-sync-and-history-import.md
 * (AC6, AC9, AC10). Mirrors lazur.ts (step 1.5) exactly in shape and in
 * every part §7.2's table does not single out as per-bank: the `BOOK`-only
 * filter (AC42), the 2026-01-01 window (AC7), the unsigned-amount and
 * `credit_debit_indicator` parsing (AC1, AC2, R02), `deriveMerchantKey`
 * (AC10) and the upsert row shape (AC31) — all imported from
 * ./transaction.ts rather than re-implemented here, per this step's
 * decision D2.1-B not to copy what is bank-independent. See lazur.ts for
 * the fuller history of why each of those shapes what it does; nothing
 * about that history changes here.
 *
 * What §7.2 names as different at Orbita, and is therefore the only new
 * code in this file:
 *
 *  - **Date resolution (AC6).** `value_date`, falling back to
 *    `booking_date` when absent — the mirror of Lazur's
 *    `transaction_date`-first rule (R04: which date field is usable is per
 *    bank, not global). AGENTS.md, 2026-09-16: `value_date` is filled on
 *    100% of the 12 real Orbita transactions measured, `transaction_date`
 *    on 0% — the opposite of Lazur's own split.
 *  - **Merchant (AC9).** `creditor.name` when present — non-empty after
 *    trimming surrounding whitespace (step 2.1 round 1 verdict: a
 *    whitespace-only name is not "present") — else
 *    `remittance_information[0]`. Unlike Lazur's AC8, there is no
 *    direction-conditional side here at all: AC9 names only `creditor`, on
 *    either a debit or a credit, with no `debtor` fallback. Whatever
 *    Orbita sends as `creditor` on a credit transaction is taken exactly
 *    as sent (never trimmed for storage — only the presence check trims);
 *    nothing here second-guesses it, because AC9's own text does not.
 *  - **Operation type.** `bank_transaction_code.code` (§7.2), not
 *    `remittance_information[1]` — a nested object with its own `code`
 *    field, per AGENTS.md's "operation_type ... Orbita's
 *    bank_transaction_code.code."
 *
 * Field names (`creditor.name`, `remittance_information`,
 * `transaction_amount`, `credit_debit_indicator`, `entry_reference`,
 * `status`, `booking_date`, `value_date`, `bank_transaction_code.code`) are
 * Enable Banking's own normalised schema, common across ASPSPs — not
 * guessed for this step: AC9 and §7.2 already state Orbita's own column
 * values using the same field names AC6/AC8 established for Lazur, and
 * `spike/eb/eb.py`'s field-name candidate table (lines 55-80) lists the
 * same names without a per-bank qualifier. No raw Orbita response was
 * read to write this file — none exists on this machine
 * (`AGENTS.md`'s "Status": the owner's real data lives in production, not
 * here) — so a payload outside this exact shape throws rather than
 * guesses, exactly as lazur.ts already does for its own bank.
 */
import {
  deriveMerchantKey,
  extractTransactionsArray,
  finaliseMerchant,
  isBookStatus,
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
 * Normalises one page. Same never-throws / throws-only-on-a-kept-row
 * contract as normaliseLazurPage (see that file's own doc comment) — an
 * empty page, a missing `transactions` key, a non-`BOOK` status or a
 * transaction with no merchant are all handled without throwing; only a
 * `BOOK`, in-window transaction missing a field this step cannot build a
 * valid row without throws, because its page is already durable in
 * `raw_payloads` by the time this runs.
 */
export function normaliseOrbitaPage(page: unknown, context: PageContext): PageNormaliseResult {
  const rawTransactions = extractTransactionsArray(page);
  // AC3: keep exactly one row per entry_reference even before this page
  // reaches the database — see lazur.ts's identical comment for why this
  // matters beyond the table's own unique constraint (a same-page repeat
  // would otherwise make one upsert statement affect the same conflict
  // target twice).
  const byEntryReference = new Map<string, NormalisedTransaction>();

  for (const raw of rawTransactions) {
    const row = normaliseOne(raw, context);
    if (row === null) continue;
    byEntryReference.set(row.entryReference, row);
  }

  const transactions = Array.from(byEntryReference.values());
  // AC11: computed from the final, deduplicated rows.
  const withoutMerchantCount = transactions.filter((row) => row.merchantDisplay === null).length;

  return { transactions, withoutMerchantCount };
}

function normaliseOne(raw: unknown, context: PageContext): NormalisedTransaction | null {
  if (typeof raw !== "object" || raw === null) return null;
  const t = raw as Record<string, unknown>;

  // AC42: only BOOK is ever normalised, at either bank.
  if (!isBookStatus(t)) return null;

  const bookingDate = readDateString(t["booking_date"]);
  const transactionDate = readDateString(t["transaction_date"]);
  const valueDate = readDateString(t["value_date"]);
  // AC6, §7.2: Orbita resolves from value_date, falling back to
  // booking_date when absent — the mirror of Lazur's rule (R04).
  const transactionDateResolved = valueDate ?? bookingDate;
  if (transactionDateResolved === null) {
    throw new Error("orbita normalise: transaction has neither value_date nor booking_date");
  }

  // AC7: the window filter, against the resolved date only, never a bank
  // field.
  if (transactionDateResolved < NORMALISED_WINDOW_START) return null;

  const entryReference = t["entry_reference"];
  if (typeof entryReference !== "string" || entryReference.length === 0) {
    // AC3's dedup key at both banks (§6: "entry_reference — the dedup key,
    // unique per account ... Not transaction_id: 100% at Lazur, 0% at
    // Orbita" — transaction_id's own unreliability at Orbita is exactly
    // why entry_reference, not transaction_id, is the dedup key here too).
    // A page missing it is stopped rather than guessed, exactly as at
    // Lazur.
    throw new Error("orbita normalise: transaction has no entry_reference");
  }

  // AC2/R02: "the only permitted values are DBIT and CRDT" — never
  // inferred from a sign, at either bank.
  const direction = readDirection(t["credit_debit_indicator"], "orbita");

  const { amountMinor, currency } = parseAmount(t["transaction_amount"], "orbita");

  const remittance = Array.isArray(t["remittance_information"])
    ? (t["remittance_information"] as unknown[])
    : [];

  // AC9: merchant from creditor.name when present, else
  // remittance_information[0] — no direction-conditional side, unlike
  // Lazur's AC8 (see lazur.ts's own comment for the contrast).
  //
  // "Present" (step 2.1 round 1 verdict): a whitespace-only name (e.g.
  // " \t ") is not present — readPartyName only rejects an absent, empty
  // or non-string name, so a name that is merely whitespace still passes
  // it through unchanged, and this file additionally rejects it after
  // trimming, falling back to remittance_information[0] instead.
  //
  // This check stays local to orbita.ts rather than moving into the
  // shared readPartyName in transaction.ts: lazur.ts's own counterparty
  // resolution (AC8) currently keeps a whitespace-only creditor/debtor
  // name as-is (untested — no fixture exercises it — but a real,
  // observable difference: merchantDisplay would become that whitespace
  // string, not fall back to remittance_information[0]). Sharing this fix
  // would change that behaviour at Lazur without being asked to, so it
  // stays Orbita-only.
  const creditorName = readPartyName(t["creditor"]);
  const creditorPresent = creditorName !== null && creditorName.trim().length > 0;
  const merchantRaw = creditorPresent
    ? creditorName
    : typeof remittance[0] === "string"
      ? remittance[0]
      : null;
  // AC11: an empty (or absent) merchant is stored as empty, not as "".
  const { merchantDisplay, merchantKey } = finaliseMerchant(merchantRaw);
  // AC63 (step 3.5a): a merchant taken from creditor.name is a transfer, one
  // taken from remittance_information[0] a card payment.
  const merchantSource = resolveMerchantSource(merchantDisplay, creditorPresent);

  // §7.2 / AGENTS.md: Orbita's operation type is
  // bank_transaction_code.code, not remittance_information[1].
  const operationType = readOperationTypeCode(t["bank_transaction_code"]);

  return {
    accountId: context.accountId,
    entryReference,
    bookingDate,
    transactionDate,
    valueDate,
    transactionDateResolved,
    status: "BOOK",
    amountMinor,
    currency,
    direction,
    // §6: "description_raw ... kept because the merchant is a guess
    // derived from it" — the same convention as lazur.ts, both
    // remittance_information lines joined in the order the bank sent them.
    descriptionRaw: joinRemittanceInformation(remittance),
    merchantDisplay,
    merchantKey,
    merchantSource,
    operationType,
    // AC40: Orbita sends no account object (docs/bank-behaviour.md); never guessed.
    counterpartyNumber: null,
    rawPayloadId: context.rawPayloadId,
  };
}

/** `bank_transaction_code` is a nested object carrying its own `code`
 * field (§7.2, AGENTS.md) — absent, non-object, or a `code` that is not a
 * non-empty string all mean "no operation type", never a thrown error:
 * `operation_type` is "stored because it is cheap and descriptive" (§6),
 * never required to build a valid row. */
function readOperationTypeCode(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return null;
  const code = (value as Record<string, unknown>)["code"];
  return typeof code === "string" && code.length > 0 ? code : null;
}

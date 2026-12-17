/**
 * Normalises one Iskra Bank `GET /accounts/{uid}/transactions` page body
 * into rows ready to be upserted into `public.transactions`.
 *
 * #157 Iskra-2, spec .ai/specs/2026-10-25-iskra-sync.md AC2a and AC5; /cto's
 * decision in .ai/review/iskra-2-mapper-impl.md: Iskra's rows are Lazur's shape
 * with the counterparty names missing, so Iskra applies **Lazur's rules**
 * unchanged, through `normaliseLazurShapePage` (./lazur.ts) — not a copy.
 *
 * What that means on Iskra's measured layout (docs/bank-behaviour.md § Iskra Bank
 * Śląski → "Row layout", 2026-10-25: shapes and counts only):
 *
 *  - **Date (AC6, R04).** `transaction_date`, falling back to `booking_date`
 *    — both filled on 100% of Iskra's rows, `value_date` null on 100%.
 *  - **Merchant (AC8 rules, AC2a).** The direction-conditional counterparty
 *    name when present and non-blank; `creditor.name`/`debtor.name` are null
 *    on 100% of Iskra's rows, so every Iskra row takes `remittance_information[0]`
 *    (an array of exactly one string, measured) and `merchant_source`
 *    „description”. The key goes through `deriveMerchantKey` (each digit run
 *    to `#`): the measured DBIT shapes differ month to month in their digits
 *    only, so each recurring charge gets one key every month (AC2a).
 *    A `remittance_information[0]` that is blank after trimming counts as
 *    absent (#157 round 2): the row then has no merchant at all — null
 *    display, key and source — and AC11 counts it. Lazur's mapper keeps its
 *    own, unchanged behaviour for that input.
 *  - **Counterparty number (AC40).** `creditor_account` on a DBIT,
 *    `debtor_account` on a CRDT; Iskra sends `iban: null` and the number in
 *    `other.identification` on 100% of rows, which Lazur's
 *    `readCounterpartyNumber` already reads when `iban` is absent.
 *  - **Operation type.** `remittance_information[1]` when present — never on
 *    Iskra (one element on every row), so null.
 *  - **Status (AC42).** `BOOK` only. Job 5 §4.1 amended AC42 to accept `HOLD`
 *    for the Lazur mapper alone; Iskra's measured rows are all `BOOK` and the
 *    sync's hold stage runs for Lazur connections only
 *    (`_shared/eb/syncRun.ts`), so a `HOLD` here would never be expired.
 *
 * Pure and dependency-free, per AGENTS.md's `_shared` convention.
 */
import { normaliseLazurShapePage } from "./lazur.ts";
import type { PageContext, PageNormaliseResult } from "./transaction.ts";

export function normaliseIngPage(page: unknown, context: PageContext): PageNormaliseResult {
  return normaliseLazurShapePage(page, context, { bankLabel: "iskra", acceptHold: false, blankRemittanceIsAbsent: true });
}

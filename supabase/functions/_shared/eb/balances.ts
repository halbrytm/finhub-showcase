/**
 * The `GET /accounts/{uid}/balances` endpoint (step 1.6 of
 * .ai/specs/2026-09-16-eb-sync-and-history-import.md, AC33, AC34; AC4, AC15
 * and AC1 also bind here — see `.ai/review/1.6-balances.md`), its parser,
 * and the account-kind rule (D1.6-A through D1.6-H are `/cto`'s decisions,
 * recorded there).
 *
 * Dependency-free like the rest of `_shared/eb/` and `_shared/normalise/`:
 * one response body plus the account's already-stored `product` in, the
 * balances to keep and the account's kind out. No `fetch`, no database call,
 * no clock. `supabase/functions/sync/index.ts` supplies the real `fetch` and
 * the real database writes.
 *
 * Shape verified against `spike/eb/eb.py:815-817` (the request) and
 * `eb.py:89` / `eb.py:308-330` (the response is read structurally, under
 * `BALANCE_TYPE_CANDIDATES` / `BALANCE_AMOUNT_CANDIDATES`, as a list of
 * dicts each carrying a balance_type, a balance_amount and a reference
 * date). The exact field names below (`balances`, `balance_type`,
 * `balance_amount.amount`, `balance_amount.currency`, `reference_date`) are
 * `/cto`'s own measurement against three real responses, handed down in
 * `.ai/review/1.6-balances.md` — not independently re-derivable here, since
 * `spike/eb/raw/` is off limits to this step.
 */

/** The only two balance types this table is allowed to hold (D1.6-B; the
 * `balances.balance_type` check constraint,
 * supabase/migrations/20260918210515_initial_schema.sql:119, matches). Any
 * other type the bank sends is ignored here — not an error, and not a
 * reason to fail the run — because the raw payload retains it verbatim
 * regardless (AC4). */
export type BalanceType = "ITBD" | "ITAV";

export interface ParsedBalance {
  balanceType: BalanceType;
  /** Minor units, signed (D1.6-G) — unlike a transaction amount (AC2), a
   * balance is legitimately negative: an overdrawn current account, or a
   * card's ITBD. */
  amountMinor: number;
  currency: string;
  /** D1.6-A: the bank's own `reference_date`, stored verbatim when present
   * and null when the bank sent none — never substituted with today's date.
   * Measured: null on all four Lazur balances `/cto` observed, a date
   * string on Orbita's. */
  referenceDate: string | null;
}

export interface BalancesParseResult {
  /** Only `ITBD` and `ITAV` (D1.6-B), at most one row per type. Not
   * specified by any acceptance criterion: if the response ever repeated a
   * type, the last occurrence in array order wins — the same "last
   * occurrence wins, deterministic" rule already used for a repeated
   * `entry_reference` within one Lazur transactions page
   * (supabase/functions/_shared/normalise/lazur.ts), chosen for
   * consistency rather than mandated here. */
  balances: ParsedBalance[];
  /** D1.6-C, AC34: 'card' iff the response carries both an ITBD and an ITAV
   * balance AND the account's stored `product`, upper-cased, contains a
   * card-naming token; 'current' in every other case. Derived from the SAME
   * response `balances` was derived from (D1.6-H), so the two fields this
   * module returns can never disagree about what the bank actually sent. */
  kind: "card" | "current";
}

/** D1.6-C: a named, exported constant — not inlined — because it is
 * expected to grow. Derived from ONE measured product string: Lazur's card
 * account's `product` is `"MASTERCARD STANDARD"` (`.ai/review/
 * 1.6-balances.md`, "Ground /cto already measured", item 4), which is where
 * `CARD` comes from; `KARTA` is the Polish word for "card" and `VISA` the
 * other common card network name, added so a card product this project has
 * not yet observed is still more likely to be caught than missed. */
export const CARD_PRODUCT_TOKENS = ["CARD", "KARTA", "VISA"] as const;

/**
 * `endpoint` for `raw_payloads` and for a failure log (AC4, AC28, D1.6-E) —
 * the path only, mirroring `transactionsEndpoint` in `./transactions.ts`.
 */
export function balancesEndpoint(accountUid: string): string {
  return `/accounts/${accountUid}/balances`;
}

/** D1.6-C's own words: only when BOTH types are present AND the product
 * names a card. Every other combination, including one type with a
 * card-naming product, or both types with a product that names no card, is
 * 'current'. Re-evaluated every call — nothing here is sticky, so an
 * account already stored as 'card' whose next response carries only one
 * type goes back to 'current' (D1.6-C: "not sticky"). */
export function determineAccountKind(params: {
  hasITBD: boolean;
  hasITAV: boolean;
  product: string | null;
}): "card" | "current" {
  if (!params.hasITBD || !params.hasITAV) return "current";
  return productNamesCard(params.product) ? "card" : "current";
}

/** The product half of D1.6-C: the product, upper-cased, contains one of
 * `CARD_PRODUCT_TOKENS`. Exported so the bootstrap can tell the owner, before
 * the first sync, whether a new account's product names a card (Iskra spec,
 * issue #156) without printing the product text. */
export function productNamesCard(product: string | null): boolean {
  const upper = (product ?? "").toUpperCase();
  return CARD_PRODUCT_TOKENS.some((token) => upper.includes(token));
}

/**
 * Parses one `GET /accounts/{uid}/balances` response body into the rows
 * step 1.6 stores and the account's kind, together (D1.6-H).
 *
 * Never throws for a shape this endpoint is known to send in the ordinary
 * course of answering or failing: a missing `balances` key, an empty
 * `balances` array, or a balance of a type other than `ITBD`/`ITAV` (D1.6-B)
 * are all read as "nothing to keep from this entry", not an error. Throws
 * only when an `ITBD` or `ITAV` entry's `balance_amount` is not in the one
 * shape this parser accepts (D1.6-G) — the page itself is already durable in
 * `raw_payloads` by the time this runs (see `syncRun.ts`), so nothing is
 * lost by refusing to guess at a malformed amount.
 */
export function parseBalancesResponse(
  body: unknown,
  product: string | null,
): BalancesParseResult {
  const rawBalances = extractBalancesArray(body);
  const byType = new Map<BalanceType, ParsedBalance>();

  for (const raw of rawBalances) {
    if (typeof raw !== "object" || raw === null) continue;
    const entry = raw as Record<string, unknown>;
    const balanceType = entry["balance_type"];
    // D1.6-B: any type other than ITBD/ITAV is ignored, not an error — the
    // raw payload (stored before this function ever runs) retains it.
    if (balanceType !== "ITBD" && balanceType !== "ITAV") continue;

    const { amountMinor, currency } = parseBalanceAmount(entry["balance_amount"]);
    const referenceDate = readDateString(entry["reference_date"]);

    byType.set(balanceType, { balanceType, amountMinor, currency, referenceDate });
  }

  const balances = Array.from(byType.values());
  const kind = determineAccountKind({
    hasITBD: byType.has("ITBD"),
    hasITAV: byType.has("ITAV"),
    product,
  });

  return { balances, kind };
}

/** Missing key or a non-array value both mean "nothing to keep from this
 * response" — never thrown, because neither is a malformed *balance*, they
 * are responses that never had balances in them (an empty account, or a
 * stored refusal reaching this far, which `syncRun.ts` never lets happen —
 * see D1.6-E). */
function extractBalancesArray(body: unknown): unknown[] {
  if (typeof body !== "object" || body === null) return [];
  const value = (body as Record<string, unknown>)["balances"];
  return Array.isArray(value) ? value : [];
}

function readDateString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * D1.6-G: a balance needs its own amount parser — never `parseAmount` from
 * `../normalise/lazur.ts`, which rejects a leading `-` on purpose because a
 * transaction amount is unsigned (AC2, R02). A balance is signed by
 * explicit schema decision (an overdrawn current account and a card's ITBD
 * are legitimately negative — `balances.amount_minor` carries no
 * non-negative check,
 * supabase/migrations/20260918210515_initial_schema.sql:120-123), so this
 * parser accepts `^-?[0-9]+\.[0-9]{2}$`, builds minor units from the digits
 * with the dot removed and the sign re-applied, guards with
 * `Number.isSafeInteger`, and throws on any other shape. No `parseFloat`, no
 * `Number()` on the amount, ever.
 */
function parseBalanceAmount(value: unknown): { amountMinor: number; currency: string } {
  if (typeof value !== "object" || value === null) {
    throw new Error("balances normalise: balance_amount is missing");
  }
  const amount = (value as Record<string, unknown>)["amount"];
  const currency = (value as Record<string, unknown>)["currency"];
  if (typeof amount !== "string" || !/^-?[0-9]+\.[0-9]{2}$/.test(amount)) {
    throw new Error("balances normalise: balance_amount.amount is not in the expected shape");
  }
  if (typeof currency !== "string" || currency.length === 0) {
    throw new Error("balances normalise: balance_amount.currency is missing");
  }
  const negative = amount.startsWith("-");
  const digitsOnly = (negative ? amount.slice(1) : amount).replace(".", "");
  const magnitude = parseInt(digitsOnly, 10);
  // See the identical guard and comment in ../normalise/lazur.ts's
  // parseAmount: a JS number is a double, exact only up to 2^53-1, and the
  // column itself is `bigint` — so an unguarded amount above that range
  // would lose precision on this side, silently, before it ever reaches a
  // column that could have held it exactly.
  if (!Number.isSafeInteger(magnitude)) {
    throw new Error("balances normalise: balance_amount.amount exceeds exact integer range");
  }
  const amountMinor = negative ? -magnitude : magnitude;
  return { amountMinor, currency };
}

/** `fetchBalances`'s result shape, mirroring `FetchPageResult` in
 * `./pageChain.ts`: `body`/`httpStatus` are present whenever the bank
 * actually answered — even a refusal — because AC4 says "any response", not
 * only a successful one. Both are absent only for a transport failure (no
 * response reached this process at all). Kept as its own type rather than
 * reusing `FetchPageResult`: this endpoint has no page chain and no
 * continuation key, and the two types happening to share a shape today is
 * not a reason to couple them. */
export type FetchBalancesResult =
  | { ok: true; body: unknown; httpStatus: number }
  | { ok: false; errorCode: string; body?: unknown; httpStatus?: number };

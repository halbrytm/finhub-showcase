/**
 * Pure half of the Iskra measurement probe (#144 step 1,
 * `.ai/review/iskra-144-probe-impl.md`). No I/O, no clock of its own, no
 * network: every function takes a parsed response body (or argv, or an
 * injected `now`) and returns plain data, so it can be exercised on invented
 * payloads. `index.ts` beside it does the I/O.
 *
 * What it may print is the brief's §2e: shapes and counts, never a value.
 * Every gate is an allowlist (round 2, after the verifier showed that a
 * blocklist of "looks like a number / an address" lets a holder's name
 * through). A string read out of a bank response reaches the output only as:
 *   - `allowedCode` — a member of a closed list for its field (`DBIT`/`CRDT`,
 *                     Enable Banking's eight statuses, the ISO 20022 balance
 *                     and cash-account codes, `PRIV`/`ORGA`); anything else
 *                     prints as `(inna wartość)`, never as itself.
 *   - `safeCurrency` — only an ISO-4217-shaped `^[A-Z]{3}$`.
 *   - `productPresence` — never the product's text: `obecne (N znaków)` or
 *                     `(brak)`.
 *   - `safeKey`     — a JSON key name only if it matches `^[a-z][a-z_]{0,39}$`;
 *                     any other key is counted as `(inny klucz)`, never named.
 * ASPSP catalogue entries (`GET /aspsps`) are Enable Banking's public bank
 * list, identical for every customer, and carry no owner data; their bank
 * names, `psu_types` and `auth_methods` are printed as received (see
 * `describeAspsp`).
 *
 * Field names used here, and where each was read:
 *   - `transactions` array on a transactions page — scripts/pending-probe/index.ts:514-518.
 *   - `continuation_key` — supabase/functions/_shared/eb/transactions.ts:84-93 (used by index.ts).
 *   - `booking_date`, `value_date`, `transaction_date` — AGENTS.md "Conventions"; docs/bank-behaviour.md "Dates".
 *   - `credit_debit_indicator` (DBIT/CRDT), `status` — AGENTS.md; docs/bank-behaviour.md "Transaction status".
 *   - `creditor_account` on DBIT, `debtor_account` on CRDT, each `{iban, other: {identification, ...}}`,
 *     and "has a number must test `other.identification`" — docs/bank-behaviour.md "Merchant and counterparty".
 *   - `remittance_information` (an array of strings) — docs/decisions/2026-09-16-the-two-banks-share-almost-no-fields-normalisation-is-not-op.md.
 *   - `balances`, `balance_type`, `balance_amount.currency`, `reference_date` — supabase/functions/_shared/eb/balances.ts:121-178.
 *   - `session_id`, `accounts[].uid`, `product`, `currency` — supabase/functions/_shared/eb/session.ts:9-12, 50-66.
 *   - `access.valid_until`, `status` on `GET /sessions/{id}` — supabase/functions/_shared/eb/session.ts:11-12, 85-90.
 *   - `cash_account_type`; an account's IBAN at `iban` or `account_id.iban` — the removed spike,
 *     `git show 7b222bd^:spike/eb/eb.py` lines 96-102 (candidate paths, not measured shapes).
 *   - `usage` — named by the brief itself (§2e), not read in any response in this repository.
 *   - `maximum_consent_validity` (seconds) on a `GET /aspsps?country=PL` entry —
 *     docs/decisions/2026-09-16-advertised-consent-validity-is-not-a-promise.md.
 *   - `psu_types`, `auth_methods` on that entry, and the top-level `aspsps` array — NOT read anywhere
 *     in this repository (Enable Banking's API reference, unverified here). Every reader below that
 *     uses one of those three names reports its absence explicitly and lists the keys actually
 *     present instead of guessing (docs/decisions/2026-09-16-the-coverage-report-is-computed-from-observed-keys-not-expec.md).
 *
 * Because some names are unverified, the account, transaction and balance
 * summaries also carry a data-driven inventory of the key names actually
 * observed, with how many entries carry each — so a wrong name above shows
 * as "0 rows carry X" next to "N rows carry Y", never as a silent zero.
 */

// ---------------------------------------------------------------------------
// Value gates — the only way a bank-sourced string reaches the output
// ---------------------------------------------------------------------------

export const ABSENT = "(brak)";
export const OTHER_VALUE = "(inna wartość)";
export const OTHER_KEY = "(inny klucz)";

/** `credit_debit_indicator` — AGENTS.md ("Direction lives in `credit_debit_indicator` (DBIT/CRDT)"). */
export const CREDIT_DEBIT_CODES = ["DBIT", "CRDT"] as const;

/** Enable Banking's `TransactionStatus` — docs/bank-behaviour.md, "Transaction status" (API reference,
 * checked 2026-09-24); the same eight as scripts/pending-probe/index.ts:119. */
export const TRANSACTION_STATUS_CODES = ["BOOK", "PDNG", "HOLD", "CNCL", "RJCT", "SCHD", "OTHR", "INFO"] as const;

/** ISO 20022 balance type codes, as listed by /cto's round-2 brief for #144. The repository itself
 * cites only `ITBD` and `ITAV` (supabase/functions/_shared/eb/balances.ts:31) and holds no copy of
 * Enable Banking's documentation with a longer list, so nothing beyond /cto's list is added. */
export const BALANCE_TYPE_CODES = [
  "CLAV", "CLBD", "FWAV", "INFO", "ITAV", "ITBD", "OPAV", "OPBD", "OTHR", "PRCD", "VALU", "XPCD",
] as const;

/** ISO 20022 `ExternalCashAccountType1Code`, as listed by /cto's round-2 brief for #144. */
export const CASH_ACCOUNT_TYPE_CODES = [
  "CACC", "CARD", "CASH", "CHAR", "CISH", "COMM", "CPAC", "LLSV", "LOAN", "MGLD", "MOMA", "NFCA",
  "NREX", "ODFT", "ONDP", "OTHR", "SACC", "SLRY", "SVGS", "TAXE", "TRAN", "TRAS", "VACC",
] as const;

/** Account `usage`, as listed by /cto's round-2 brief for #144. */
export const USAGE_CODES = ["PRIV", "ORGA"] as const;

/** `GET /sessions/{id}` `status`: the only value this repository has observed
 * (supabase/functions/_shared/eb/session.ts:11, "observed `AUTHORIZED`"). */
export const SESSION_STATUS_CODES = ["AUTHORIZED"] as const;

/** A member of `allowed`, printed as itself; a missing, null or blank value
 * prints as `ABSENT`; anything else — any other string, a number, an object —
 * prints as `OTHER_VALUE`. */
export function allowedCode(value: unknown, allowed: readonly string[]): string {
  if (value === undefined || value === null) return ABSENT;
  if (typeof value === "string" && value.trim() === "") return ABSENT;
  return typeof value === "string" && allowed.includes(value) ? value : OTHER_VALUE;
}

/** Currencies a Polish household account can plausibly carry (ISO 4217); anything else — a
 * three-letter string is not proof of a currency — prints as the placeholder (verifier, round 2). */
export const CURRENCY_CODES = ["PLN", "EUR", "USD", "GBP", "CHF", "CZK", "SEK", "NOK", "DKK", "HUF"] as const;

export function safeCurrency(value: unknown): string {
  return allowedCode(value, CURRENCY_CODES);
}

/** The account's product: whether it is there and how long it is, never its
 * text. Length is of the trimmed string, in code points. A non-string value
 * prints as `OTHER_VALUE`. */
export function productPresence(value: unknown): string {
  if (value === undefined || value === null) return ABSENT;
  if (typeof value !== "string") return OTHER_VALUE;
  const trimmed = value.trim();
  if (trimmed === "") return ABSENT;
  return `obecne (${[...trimmed].length} znaków)`;
}

/** A JSON key name, printable only if it matches `^[a-z][a-z_]{0,39}$`. */
export function safeKey(key: string): string | null {
  return /^[a-z][a-z_]{0,39}$/.test(key) ? key : null;
}

// ---------------------------------------------------------------------------
// Small readers
// ---------------------------------------------------------------------------

export type JsonObject = Record<string, unknown>;

export function asObject(value: unknown): JsonObject | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as JsonObject) : null;
}

/** "Carries a value": not undefined, not null, not an empty or
 * whitespace-only string (known-traps.md #6 — a blank string is not text),
 * not an empty array, not an empty object. */
export function isFilled(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === "string") return value.trim() !== "";
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object") return Object.keys(value as JsonObject).length > 0;
  return true;
}

function isNonBlankString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

function increment(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

/** `n/N (p%)`, the percentage floored so a share strictly below a boundary
 * never prints as that boundary (known-traps.md #7). Integer arithmetic only. */
export function formatShare(count: number, total: number): string {
  if (total === 0) return `${count}/0`;
  return `${count}/${total} (${Math.floor((count * 100) / total)}%)`;
}

/** Sorted `KEY: n` pairs. */
export function formatCounts(map: ReadonlyMap<string, number>): string {
  if (map.size === 0) return "(brak)";
  return [...map.keys()]
    .sort()
    .map((key) => `${key}: ${map.get(key)}`)
    .join(", ");
}

// ---------------------------------------------------------------------------
// Key inventory (data-driven; key names only, never values)
// ---------------------------------------------------------------------------

export interface KeyInventory {
  /** Per printable key path, how many of the inspected objects carry a
   * filled value there; plus `OTHER_KEY`: how many objects carry at least
   * one key (at any inspected depth) that `safeKey` refuses to name. */
  filled: Map<string, number>;
}

/** Walks `object` to `depth` levels of nested objects (arrays are not
 * descended into) and records, per dotted key path, whether it is filled.
 * A key `safeKey` refuses is recorded as `OTHER_KEY` and not descended into. */
function collectKeyPaths(object: JsonObject, depth: number, prefix: string, into: Set<string>): void {
  for (const [rawKey, value] of Object.entries(object)) {
    const key = safeKey(rawKey);
    if (key === null) {
      into.add(OTHER_KEY);
      continue;
    }
    const path = prefix === "" ? key : `${prefix}.${key}`;
    const nested = asObject(value);
    if (nested !== null && depth > 1) {
      if (isFilled(nested)) into.add(path);
      collectKeyPaths(nested, depth - 1, path, into);
    } else if (isFilled(value)) {
      into.add(path);
    }
  }
}

export function inventoryKeys(objects: readonly unknown[], depth: number): KeyInventory {
  const filled = new Map<string, number>();
  for (const entry of objects) {
    const object = asObject(entry);
    if (object === null) continue;
    const paths = new Set<string>();
    collectKeyPaths(object, depth, "", paths);
    for (const path of paths) increment(filled, path);
  }
  return { filled };
}

// ---------------------------------------------------------------------------
// CLI arguments (pure; index.ts acts on the result)
// ---------------------------------------------------------------------------

export const USAGE = [
  "Użycie:",
  "  node scripts/iskra-probe/index.ts --list-only [--aspsp \"<dokładna nazwa>\"]",
  "  node scripts/iskra-probe/index.ts --redirect-url <adres> --valid-days <liczba dni> [--aspsp \"<dokładna nazwa>\"]",
  "  node scripts/iskra-probe/index.ts --help",
  "",
  "  --list-only     tylko GET /aspsps?country=PL: nazwy banków zawierające „Iskra”, maksymalna długość zgody,",
  "                  typy PSU i metody autoryzacji. Nie zużywa dostępu PSD2, nie otwiera logowania w banku.",
  "  --aspsp         dokładna nazwa banku z listy (potrzebna, gdy nazw z „Iskra” jest kilka).",
  "  --redirect-url  adres przekierowania zarejestrowany w aplikacji Enable Banking (ten sam co przy bootstrapie).",
  "  --valid-days    żądana długość zgody w dniach (access.valid_until); bez wartości domyślnej.",
  "",
  "Konfiguracja: ~/.config/finhub/eb.env (EB_APP_ID, EB_KEY_PATH), czytana tylko przez ścieżkę;",
  "  FINHUB_EB_ENV wskazuje inny plik. Surowe odpowiedzi: ~/.local/share/finhub/iskra-probe/<znacznik czasu>/;",
  "  FINHUB_ING_PROBE_DIR wskazuje inny katalog bazowy (zawsze poza repozytorium).",
].join("\n");

export type ParsedArgs =
  | { kind: "help" }
  | { kind: "list-only"; aspsp: string | null }
  | { kind: "full"; aspsp: string | null; redirectUrl: string; validDays: number }
  | { kind: "error"; message: string };

export function parseArgs(argv: readonly string[]): ParsedArgs {
  let listOnly = false;
  let aspsp: string | undefined;
  let redirectUrl: string | undefined;
  let validDaysRaw: string | undefined;

  const takeValue = (flag: string, index: number): string | { error: string } => {
    const value = argv[index];
    if (value === undefined || value.startsWith("--")) return { error: `${flag} wymaga wartości.` };
    return value;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === "--help" || arg === "-h") return { kind: "help" };
    if (arg === "--list-only") {
      listOnly = true;
      continue;
    }
    let flag: "--aspsp" | "--redirect-url" | "--valid-days" | null = null;
    let value: string | undefined;
    for (const candidate of ["--aspsp", "--redirect-url", "--valid-days"] as const) {
      if (arg === candidate) {
        const taken = takeValue(candidate, ++i);
        if (typeof taken !== "string") return { kind: "error", message: `${taken.error}\n${USAGE}` };
        flag = candidate;
        value = taken;
      } else if (arg.startsWith(`${candidate}=`)) {
        flag = candidate;
        value = arg.slice(candidate.length + 1);
      }
    }
    if (flag === null || value === undefined) {
      // Never echoed: an argument can be anything pasted, an IBAN included.
      return { kind: "error", message: `Nieznany argument (treść pominięta).\n${USAGE}` };
    }
    if (flag === "--aspsp") aspsp = value;
    else if (flag === "--redirect-url") redirectUrl = value;
    else validDaysRaw = value;
  }

  if (aspsp !== undefined && aspsp.trim() === "") {
    return { kind: "error", message: "--aspsp nie może być puste." };
  }
  const aspspName = aspsp === undefined ? null : aspsp;

  if (listOnly) {
    if (redirectUrl !== undefined || validDaysRaw !== undefined) {
      return { kind: "error", message: "--list-only nie przyjmuje --redirect-url ani --valid-days." };
    }
    return { kind: "list-only", aspsp: aspspName };
  }

  if (redirectUrl === undefined || validDaysRaw === undefined) {
    return { kind: "error", message: `Brak --redirect-url lub --valid-days.\n${USAGE}` };
  }

  const trimmedRedirect = redirectUrl.trim();
  let parsedRedirect: URL | null = null;
  try {
    parsedRedirect = new URL(trimmedRedirect);
  } catch {
    parsedRedirect = null;
  }
  if (parsedRedirect === null || (parsedRedirect.protocol !== "https:" && parsedRedirect.protocol !== "http:")) {
    return { kind: "error", message: "--redirect-url nie jest adresem http(s)." };
  }

  if (!/^[1-9][0-9]{0,3}$/.test(validDaysRaw)) {
    return { kind: "error", message: "--valid-days musi być dodatnią liczbą całkowitą dni (1–9999)." };
  }

  return { kind: "full", aspsp: aspspName, redirectUrl: trimmedRedirect, validDays: Number.parseInt(validDaysRaw, 10) };
}

// ---------------------------------------------------------------------------
// GET /aspsps?country=PL
// ---------------------------------------------------------------------------

/** The catalogue as an array: either the body itself, or its `aspsps`
 * array (that key is unverified in this repository — see the module
 * comment). `null` for any other shape; the caller then reports the
 * top-level keys it did find. */
export function extractAspspList(body: unknown): unknown[] | null {
  if (Array.isArray(body)) return body;
  const object = asObject(body);
  if (object === null) return null;
  const list = object["aspsps"];
  return Array.isArray(list) ? list : null;
}

export function topLevelKeys(body: unknown): string[] {
  const object = asObject(body);
  if (object === null) return [];
  const keys = Object.keys(object);
  const printable = keys
    .map(safeKey)
    .filter((key): key is string => key !== null)
    .sort();
  return printable.length < keys.length ? [...printable, OTHER_KEY] : printable;
}

function aspspName(entry: unknown): string | null {
  const name = asObject(entry)?.["name"];
  return typeof name === "string" ? name : null;
}

/** Every catalogue name containing „Iskra” (case-sensitive, as the brief
 * spells it), in catalogue order, de-duplicated. */
export function ingNames(list: readonly unknown[]): string[] {
  const names: string[] = [];
  for (const entry of list) {
    const name = aspspName(entry);
    if (name !== null && name.includes("Iskra") && !names.includes(name)) names.push(name);
  }
  return names;
}

export type AspspSelection =
  | { kind: "selected"; entry: JsonObject; name: string }
  | { kind: "no_ing" }
  | { kind: "ambiguous"; names: string[] }
  | { kind: "requested_not_found"; requested: string }
  | { kind: "requested_duplicate"; requested: string; count: number };

/** `--aspsp` given: exactly one catalogue entry with exactly that name.
 * Not given: exactly one name containing „Iskra”; several → the owner picks. */
export function selectAspsp(list: readonly unknown[], requested: string | null): AspspSelection {
  if (requested !== null) {
    const matches = list.filter((entry) => aspspName(entry) === requested);
    if (matches.length === 0) return { kind: "requested_not_found", requested };
    if (matches.length > 1) return { kind: "requested_duplicate", requested, count: matches.length };
    return { kind: "selected", entry: asObject(matches[0]) as JsonObject, name: requested };
  }
  const names = ingNames(list);
  if (names.length === 0) return { kind: "no_ing" };
  if (names.length > 1) return { kind: "ambiguous", names };
  const name = names[0] as string;
  const matches = list.filter((entry) => aspspName(entry) === name);
  if (matches.length > 1) return { kind: "requested_duplicate", requested: name, count: matches.length };
  return { kind: "selected", entry: asObject(matches[0]) as JsonObject, name };
}

export interface AspspDescription {
  /** `maximum_consent_validity`, seconds, when it is a non-negative integer. */
  maximumConsentSeconds: number | null;
  /** `psu_types` as compact JSON, or null when the key is absent. */
  psuTypesJson: string | null;
  /** True when `psu_types` is an array of strings that includes "personal" —
   * the `psu_type` this probe sends in `POST /auth`, as the bootstrap does
   * (scripts/bootstrap-connection/index.ts:342). `null` when it cannot tell. */
  supportsPersonal: boolean | null;
  /** `auth_methods` as compact JSON, one string per method, or null when absent. */
  authMethodsJson: string[] | null;
  /** Top-level keys of the entry, for the case where a name above is wrong. */
  keys: string[];
}

export function describeAspsp(entry: JsonObject): AspspDescription {
  const max = entry["maximum_consent_validity"];
  const maximumConsentSeconds = typeof max === "number" && Number.isSafeInteger(max) && max >= 0 ? max : null;

  const psuTypes = entry["psu_types"];
  const psuTypesJson = psuTypes === undefined ? null : JSON.stringify(psuTypes);
  const supportsPersonal =
    Array.isArray(psuTypes) && psuTypes.every((value) => typeof value === "string")
      ? psuTypes.includes("personal")
      : null;

  const authMethods = entry["auth_methods"];
  const authMethodsJson =
    authMethods === undefined
      ? null
      : Array.isArray(authMethods)
        ? authMethods.map((method) => JSON.stringify(method))
        : [JSON.stringify(authMethods)];

  return { maximumConsentSeconds, psuTypesJson, supportsPersonal, authMethodsJson, keys: topLevelKeys(entry) };
}

/** `15552000 s (180 dni)`; a remainder is shown in seconds, never as a fraction. */
export function formatSeconds(seconds: number): string {
  const days = Math.floor(seconds / 86_400);
  const rest = seconds % 86_400;
  return rest === 0 ? `${seconds} s (${days} dni)` : `${seconds} s (${days} dni i ${rest} s)`;
}

// ---------------------------------------------------------------------------
// POST /sessions and GET /sessions/{id}
// ---------------------------------------------------------------------------

export interface SessionAccounts {
  sessionId: string;
  /** Account objects that carry a non-blank `uid`, in response order. */
  accounts: { uid: string; object: JsonObject }[];
  /** Entries in `accounts` that were not objects with a non-blank `uid`. */
  skipped: number;
}

/** Lenient on purpose, unlike `_shared/eb/session.ts`'s
 * `mapSessionCreateResponse`, which refuses an account without a `name` or
 * `currency`: a measurement must not stop on exactly the difference it is
 * there to measure. Needs only `session_id` and each account's `uid`. */
export function readSessionCreate(body: unknown): SessionAccounts | null {
  const object = asObject(body);
  if (object === null) return null;
  const sessionId = object["session_id"];
  const rawAccounts = object["accounts"];
  if (!isNonBlankString(sessionId) || !Array.isArray(rawAccounts)) return null;
  const accounts: { uid: string; object: JsonObject }[] = [];
  let skipped = 0;
  for (const entry of rawAccounts) {
    const account = asObject(entry);
    const uid = account?.["uid"];
    if (account === null || !isNonBlankString(uid)) {
      skipped++;
      continue;
    }
    accounts.push({ uid, object: account });
  }
  return { sessionId, accounts, skipped };
}

export interface SessionStatus {
  /** `status`, through `allowedCode(…, SESSION_STATUS_CODES)`. */
  status: string;
  authorized: boolean;
  /** Whole days from `now` to `access.valid_until`, floored; null if absent or unparseable. */
  grantedDays: number | null;
}

/** `GET /sessions/{id}` lists `accounts` as bare uid strings (supabase/functions/_shared/eb/session.ts:12). A bank may
 * leave the POST's list empty and name the accounts only here (Iskra, 2026-10-24: POST gave 0 accounts after the owner
 * selected one), so the probe counts both and falls back to these uids. */
export function readSessionUids(body: unknown): string[] {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return [];
  const raw = (body as Record<string, unknown>)["accounts"];
  if (!Array.isArray(raw)) return [];
  return raw.filter((uid): uid is string => typeof uid === "string" && uid.trim() !== "");
}

export function readSessionStatus(body: unknown, now: Date): SessionStatus {
  const object = asObject(body);
  const rawStatus = object?.["status"];
  const validUntil = asObject(object?.["access"])?.["valid_until"];
  let grantedDays: number | null = null;
  if (isNonBlankString(validUntil)) {
    const until = Date.parse(validUntil);
    if (!Number.isNaN(until)) grantedDays = Math.floor((until - now.getTime()) / 86_400_000);
  }
  return { status: allowedCode(rawStatus, SESSION_STATUS_CODES), authorized: rawStatus === "AUTHORIZED", grantedDays };
}

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

export interface AccountSummary {
  cashAccountType: string;
  product: string;
  usage: string;
  currency: string;
  /** Which path carried an IBAN, or null for none. Never the number. */
  ibanAt: "iban" | "account_id.iban" | null;
  /** Filled key paths, two levels deep, names only; `(inny klucz)` stands in for any key `safeKey` refuses. */
  keys: string[];
}

export function summariseAccount(account: unknown): AccountSummary {
  const object = asObject(account) ?? {};
  const ibanAt = isNonBlankString(object["iban"])
    ? "iban"
    : isNonBlankString(asObject(object["account_id"])?.["iban"])
      ? "account_id.iban"
      : null;
  const inventory = inventoryKeys([object], 2);
  return {
    cashAccountType: allowedCode(object["cash_account_type"], CASH_ACCOUNT_TYPE_CODES),
    product: productPresence(object["product"]),
    usage: allowedCode(object["usage"], USAGE_CODES),
    currency: safeCurrency(object["currency"]),
    ibanAt,
    keys: [...inventory.filled.keys()].sort(),
  };
}

// ---------------------------------------------------------------------------
// Balances
// ---------------------------------------------------------------------------

export interface BalancesSummary {
  /** False when the body had no `balances` array at all. */
  hasBalancesArray: boolean;
  count: number;
  types: Map<string, number>;
  currencies: Map<string, number>;
  withReferenceDate: number;
  keys: Map<string, number>;
}

export function summariseBalances(body: unknown): BalancesSummary {
  const raw = asObject(body)?.["balances"];
  const entries = Array.isArray(raw) ? raw : [];
  const types = new Map<string, number>();
  const currencies = new Map<string, number>();
  let withReferenceDate = 0;
  for (const entry of entries) {
    const object = asObject(entry);
    if (object === null) {
      increment(types, OTHER_VALUE);
      continue;
    }
    increment(types, allowedCode(object["balance_type"], BALANCE_TYPE_CODES));
    increment(currencies, safeCurrency(asObject(object["balance_amount"])?.["currency"]));
    if (isFilled(object["reference_date"])) withReferenceDate++;
  }
  return {
    hasBalancesArray: Array.isArray(raw),
    count: entries.length,
    types,
    currencies,
    withReferenceDate,
    keys: inventoryKeys(entries, 1).filled,
  };
}

// ---------------------------------------------------------------------------
// Transactions
// ---------------------------------------------------------------------------

export const DATE_FIELDS = ["booking_date", "value_date", "transaction_date"] as const;
export type DateField = (typeof DATE_FIELDS)[number];

export interface DateFieldCounts {
  /** Rows on which the field carries a value. */
  present: number;
  /** Of those, how many are a bare `YYYY-MM-DD` (docs/bank-behaviour.md: "no time of day anywhere"). */
  dateOnly: number;
}

export interface TransactionsSummary {
  total: number;
  /** Entries in a `transactions` array that were not JSON objects. */
  nonObjectEntries: number;
  dates: Record<DateField, DateFieldCounts>;
  /** Rows whose counterparty account (creditor_account on DBIT, debtor_account on CRDT, either otherwise)
   * carries a non-blank `iban` or `other.identification`. */
  withCounterpartyAccount: number;
  /** Rows whose `remittance_information` holds at least one non-blank string. */
  withRemittanceText: number;
  creditDebit: Map<string, number>;
  statuses: Map<string, number>;
  /** Top-level key names and how many rows carry a filled value under each;
   * `(inny klucz)`: rows with at least one key `safeKey` refuses. */
  keys: Map<string, number>;
}

/** docs/bank-behaviour.md, "Account numbers": the object can exist with
 * `iban: null`, so a number means a non-blank `iban` or `other.identification`. */
export function hasAccountNumber(value: unknown): boolean {
  const object = asObject(value);
  if (object === null) return false;
  return isNonBlankString(object["iban"]) || isNonBlankString(asObject(object["other"])?.["identification"]);
}

function hasRemittanceText(value: unknown): boolean {
  if (typeof value === "string") return value.trim() !== "";
  return Array.isArray(value) && value.some(isNonBlankString);
}

/** Every page's `transactions` array, concatenated by the caller, in. */
export function summariseTransactions(entries: readonly unknown[]): TransactionsSummary {
  const dates = Object.fromEntries(DATE_FIELDS.map((field) => [field, { present: 0, dateOnly: 0 }])) as Record<
    DateField,
    DateFieldCounts
  >;
  const creditDebit = new Map<string, number>();
  const statuses = new Map<string, number>();
  let nonObjectEntries = 0;
  let withCounterpartyAccount = 0;
  let withRemittanceText = 0;

  for (const entry of entries) {
    const row = asObject(entry);
    if (row === null) {
      nonObjectEntries++;
      continue;
    }
    for (const field of DATE_FIELDS) {
      const value = row[field];
      if (!isFilled(value)) continue;
      dates[field].present++;
      if (typeof value === "string" && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)) dates[field].dateOnly++;
    }

    const indicator = row["credit_debit_indicator"];
    increment(creditDebit, allowedCode(indicator, CREDIT_DEBIT_CODES));
    increment(statuses, allowedCode(row["status"], TRANSACTION_STATUS_CODES));

    const counterpartyHasNumber =
      indicator === "DBIT"
        ? hasAccountNumber(row["creditor_account"])
        : indicator === "CRDT"
          ? hasAccountNumber(row["debtor_account"])
          : hasAccountNumber(row["creditor_account"]) || hasAccountNumber(row["debtor_account"]);
    if (counterpartyHasNumber) withCounterpartyAccount++;

    if (hasRemittanceText(row["remittance_information"])) withRemittanceText++;
  }

  const inventory = inventoryKeys(entries, 1);
  return {
    total: entries.length,
    nonObjectEntries,
    dates,
    withCounterpartyAccount,
    withRemittanceText,
    creditDebit,
    statuses,
    keys: inventory.filled,
  };
}

/** The `transactions` array of one page; anything else reads as no entries
 * (mirrors scripts/pending-probe/index.ts:514-518). */
export function extractTransactions(body: unknown): unknown[] {
  const value = asObject(body)?.["transactions"];
  return Array.isArray(value) ? value : [];
}

/** `date_from`, calendar days before `now` in UTC, `YYYY-MM-DD` (the same
 * arithmetic as scripts/pending-probe/index.ts:455-463). */
export function computeDateFrom(now: Date, days: number): string {
  const from = new Date(now.getTime());
  from.setUTCDate(from.getUTCDate() - days);
  return from.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Printing — lines only, built from the summaries above
// ---------------------------------------------------------------------------

export function formatAccountLines(source: string, summary: AccountSummary): string[] {
  return [
    `  ${source}:`,
    `    cash_account_type: ${summary.cashAccountType} · product: ${summary.product} · usage: ${summary.usage} · waluta: ${summary.currency}`,
    `    IBAN: ${summary.ibanAt === null ? "nie" : `tak (pole ${summary.ibanAt})`}`,
    `    pola z wartością: ${summary.keys.length > 0 ? summary.keys.join(", ") : "(brak)"}`,
  ];
}

export function formatBalancesLines(summary: BalancesSummary): string[] {
  if (!summary.hasBalancesArray) return ["  salda: odpowiedź bez tablicy balances"];
  return [
    `  salda: ${summary.count} · balance_type: ${formatCounts(summary.types)} · waluta: ${formatCounts(summary.currencies)}`,
    `    z reference_date: ${formatShare(summary.withReferenceDate, summary.count)}`,
    `    pola: ${formatCounts(summary.keys)}`,
  ];
}

export function formatTransactionsLines(summary: TransactionsSummary): string[] {
  const total = summary.total;
  const lines = [`  transakcje: ${total}` + (summary.nonObjectEntries > 0 ? ` (w tym ${summary.nonObjectEntries} nie-obiektów)` : "")];
  for (const field of DATE_FIELDS) {
    const counts = summary.dates[field];
    lines.push(`    ${field}: ${formatShare(counts.present, total)}, z tego w formacie RRRR-MM-DD: ${counts.dateOnly}`);
  }
  lines.push(`    z numerem rachunku kontrahenta: ${formatShare(summary.withCounterpartyAccount, total)}`);
  lines.push(`    z tekstem w remittance_information: ${formatShare(summary.withRemittanceText, total)}`);
  lines.push(`    credit_debit_indicator: ${formatCounts(summary.creditDebit)}`);
  lines.push(`    status: ${formatCounts(summary.statuses)}`);
  lines.push(`    pola (ile wierszy ma wartość): ${formatCounts(summary.keys)}`);
  return lines;
}

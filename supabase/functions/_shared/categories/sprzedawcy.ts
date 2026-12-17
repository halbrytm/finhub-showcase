/**
 * The rows, chips, words and error texts of the Sprzedawcy screen (job 4 step 2.2, spec §4.2, §8,
 * §9; AC9). Pure and dependency-free with no I/O (AGENTS.md: domain logic lives in `_shared/`):
 * the page reads pairs, settings, transactions and profiles, hands them to `buildRows`, and lays out
 * what comes back; the Server Actions call the step-2.1 RPCs and map a refusal with
 * `sprzedawcyErrorMessage`. The "{n}×" counts come from `../categorise/title-counts.ts`, the seed
 * of "Rozróżniaj po tytule" from `../categorise/set-mixed.ts`; neither is repeated here.
 */

import { indexTitleCounts, type MerchantTitleCounts } from "../categorise/title-counts.ts";
import { foldForSearch } from "../transactions/filter.ts";
import { polishPlural } from "../plural.ts";
import { compareNames } from "../text/names.ts";

/** A merchant's kind (§4.2): `counterparty` is Przelewy; anything else is Karta. */
export type MerchantKind = "karta" | "przelewy";

/** The chips, in the order shown. */
export type Chip = "wszyscy" | "karta" | "przelewy" | "twoje";

export const CHIPS: ReadonlyArray<readonly [chip: Chip, label: string]> = [
  ["wszyscy", "Wszyscy"],
  ["karta", "Karta"],
  ["przelewy", "Przelewy"],
  ["twoje", "Twoje"],
];

/** One `merchant_categories` row, as far as the screen reads it. */
export interface PairInput {
  id: string;
  merchantKey: string;
  titleKey: string | null;
  categoryId: string;
  origin: "import" | "user";
  /** `merchant_categories.updated_by`. */
  updatedBy: string | null;
}

/** One `merchant_settings` row. */
export interface SettingsInput {
  merchantKey: string;
  isMixed: boolean;
  alwaysAsk: boolean;
  mixedSource: "import" | "automatic" | "user" | null;
  /** `merchant_settings.updated_by`. */
  updatedBy: string | null;
}

/** What the latest visible transaction of a merchant says about it. */
export interface MerchantFacts {
  merchantKey: string;
  /** `transactions.merchant_display`, or `null`. */
  displayName: string | null;
  merchantSource: "counterparty" | "description" | null;
}

export interface CategoryInfo {
  id: string;
  name: string;
  colorGroup: string;
}

export interface BuildRowsInput {
  pairs: readonly PairInput[];
  settings: readonly SettingsInput[];
  merchants: readonly MerchantFacts[];
  counts: readonly MerchantTitleCounts[];
  categories: readonly CategoryInfo[];
  /** `user_id` to `display_name`, from `member_profiles`. */
  profiles: ReadonlyMap<string, string>;
  /** The signed-in member. */
  currentUserId: string | null;
}

export interface SprzedawcaRow {
  /** Unique on the screen: the pair's id, or `settings:{merchantKey}`. */
  key: string;
  /** `null` for a settings-only row. */
  pairId: string | null;
  merchantKey: string;
  /** `null` for a plain pair and for a settings-only row. */
  titleKey: string | null;
  displayName: string;
  kind: MerchantKind;
  /** `null` for a settings-only row. */
  categoryId: string | null;
  categoryName: string | null;
  categoryColorGroup: string | null;
  /** The merchant's `always_ask`. */
  alwaysAsk: boolean;
  /** The merchant's mixed flag, whoever set it. */
  isMixed: boolean;
  /** `user`: taught by a member (the "Twoje" chip). `import`: "z importu". */
  origin: "import" | "user";
  /** The line "z importu" / "Ty" / the other member's name. */
  taughtBy: string;
  /** "{n}×". */
  count: number;
}

/** Said when a pair was taught by a member whose profile cannot be read. */
const UNKNOWN_MEMBER = "druga osoba";

/** Who taught a merchant the app mixed by itself (job 1 AC24; owner, 2026-10-03). */
export const AUTOMATIC_TEXT = "automatycznie";

/** "z importu", "Ty" or the other member's display name (§4.2). */
export function taughtByText(
  origin: "import" | "user",
  updatedBy: string | null,
  currentUserId: string | null,
  profiles: ReadonlyMap<string, string>,
): string {
  if (origin === "import") return "z importu";
  if (updatedBy !== null && updatedBy === currentUserId) return "Ty";
  return (updatedBy !== null ? profiles.get(updatedBy) : undefined) ?? UNKNOWN_MEMBER;
}

/** §4.2: `counterparty` is Przelewy; `description`, null or no transactions is Karta. */
export function merchantKind(source: "counterparty" | "description" | null | undefined): MerchantKind {
  return source === "counterparty" ? "przelewy" : "karta";
}

/**
 * One row per pair and one per merchant that has a settings row (always-ask or mixed) and no pair
 * (§4.2). A settings row that is neither (a member's "no": `is_mixed = false, mixed_source =
 * 'user'`) is not memory and is not listed. Ordered by name (Polish collation), the plain pair
 * before its title pairs, then by title.
 */
export function buildRows(input: BuildRowsInput): SprzedawcaRow[] {
  const count = indexTitleCounts(input.counts);
  const categories = new Map(input.categories.map((category) => [category.id, category]));
  const merchants = new Map(input.merchants.map((merchant) => [merchant.merchantKey, merchant]));
  const settings = new Map(input.settings.map((row) => [row.merchantKey, row]));

  function common(merchantKey: string) {
    const facts = merchants.get(merchantKey);
    const setting = settings.get(merchantKey);
    const display = facts?.displayName?.trim();
    return {
      merchantKey,
      displayName: display !== undefined && display !== "" ? display : merchantKey,
      kind: merchantKind(facts?.merchantSource),
      alwaysAsk: setting?.alwaysAsk === true,
      isMixed: setting?.isMixed === true,
    };
  }

  const rows: SprzedawcaRow[] = [];
  const pairedKeys = new Set<string>();
  for (const pair of input.pairs) {
    pairedKeys.add(pair.merchantKey);
    const category = categories.get(pair.categoryId);
    rows.push({
      key: pair.id,
      pairId: pair.id,
      titleKey: pair.titleKey,
      categoryId: pair.categoryId,
      categoryName: category?.name ?? null,
      categoryColorGroup: category?.colorGroup ?? null,
      origin: pair.origin,
      taughtBy: taughtByText(pair.origin, pair.updatedBy, input.currentUserId, input.profiles),
      count: count(pair.merchantKey, pair.titleKey),
      ...common(pair.merchantKey),
    });
  }
  for (const setting of input.settings) {
    if (pairedKeys.has(setting.merchantKey)) continue;
    if (!setting.alwaysAsk && !setting.isMixed) continue;
    // A settings row a person wrote has an author; an import's has none. A merchant the app mixed by
    // itself (job 1 AC24) reads "automatycznie" and is not the member's own, even when a member later
    // turned "Zawsze pytaj" on: the label says where the mixing came from (owner, 2026-10-03).
    const automatic = setting.isMixed && setting.mixedSource === "automatic";
    // The chip "Twoje" follows who acted: a member who turned "Zawsze pytaj" on an automatic merchant
    // made the row theirs for filtering, though the label still says where the mixing came from.
    const origin = (!automatic || setting.alwaysAsk) && setting.updatedBy !== null ? "user" : "import";
    rows.push({
      key: `settings:${setting.merchantKey}`,
      pairId: null,
      titleKey: null,
      categoryId: null,
      categoryName: null,
      categoryColorGroup: null,
      origin,
      taughtBy: automatic
        ? AUTOMATIC_TEXT
        : taughtByText(origin, setting.updatedBy, input.currentUserId, input.profiles),
      count: count(setting.merchantKey, null),
      ...common(setting.merchantKey),
    });
  }

  return rows.sort((a, b) => {
    const byName = compareNames(a.displayName, b.displayName);
    if (byName !== 0) return byName;
    if (a.merchantKey !== b.merchantKey) return a.merchantKey < b.merchantKey ? -1 : 1;
    if ((a.titleKey === null) !== (b.titleKey === null)) return a.titleKey === null ? -1 : 1;
    return compareNames(a.titleKey ?? "", b.titleKey ?? "");
  });
}

function matchesChip(row: SprzedawcaRow, chip: Chip): boolean {
  switch (chip) {
    case "wszyscy":
      return true;
    case "karta":
      return row.kind === "karta";
    case "przelewy":
      return row.kind === "przelewy";
    case "twoje":
      return row.origin === "user";
  }
}

/** Whether a row answers the search: name, title key or category name, folded as the lists are. */
export function matchesQuery(row: SprzedawcaRow, query: string): boolean {
  const folded = foldForSearch(query.trim());
  if (folded === "") return true;
  return [row.displayName, row.titleKey ?? "", row.categoryName ?? ""].some((text) =>
    foldForSearch(text).includes(folded),
  );
}

/** The rows a chip shows under a search. */
export function filterRows(rows: readonly SprzedawcaRow[], chip: Chip, query: string): SprzedawcaRow[] {
  return rows.filter((row) => matchesQuery(row, query) && matchesChip(row, chip));
}

/**
 * The count each chip carries, over the rows the search leaves: so a chip's count is exactly the
 * number of rows `filterRows` returns for it (AC9).
 */
export function chipCounts(rows: readonly SprzedawcaRow[], query: string): Record<Chip, number> {
  const counts: Record<Chip, number> = { wszyscy: 0, karta: 0, przelewy: 0, twoje: 0 };
  for (const [chip] of CHIPS) counts[chip] = filterRows(rows, chip, query).length;
  return counts;
}

/** The chip's text: only "Wszyscy" carries its number on the face (§4.2). */
export function chipLabel(chip: Chip, label: string, count: number): string {
  return chip === "wszyscy" ? `${label} · ${count}` : label;
}

/** "{n}×". */
export function countText(count: number): string {
  return `${count}×`;
}

/** The line under the name of a title pair. */
export function titleLine(titleKey: string): string {
  return `tytuł: ${titleKey}`;
}

export const ALWAYS_ASK_TEXT = "— zawsze pytaj";
export const MIXED_TEXT = "mieszany";

/** Więcej's Sprzedawcy row (§9): "1 zapamiętany", "2 zapamiętane", "5 zapamiętanych". */
export function sprzedawcySummary(count: number): string {
  const word = polishPlural(count, { one: "zapamiętany", few: "zapamiętane", many: "zapamiętanych" });
  return `${count} ${word}`;
}

/**
 * How many rows the screen lists, from just the keys: every pair, plus every merchant with an
 * always-ask or mixed settings row and no pair. The same rule as `buildRows`, so Więcej's number is
 * the number of rows under "Wszyscy".
 */
export function countRows(
  pairs: readonly Pick<PairInput, "merchantKey">[],
  settings: readonly Pick<SettingsInput, "merchantKey" | "isMixed" | "alwaysAsk">[],
): number {
  const paired = new Set(pairs.map((pair) => pair.merchantKey));
  return pairs.length + settings.filter((s) => !paired.has(s.merchantKey) && (s.alwaysAsk || s.isMixed)).length;
}

/** The delete confirmation's title and explanation. */
export function forgetQuestion(row: Pick<SprzedawcaRow, "pairId" | "displayName" | "titleKey">): {
  title: string;
  body: string;
} {
  if (row.pairId === null) {
    return {
      title: `Wyczyścić ustawienia ${row.displayName}?`,
      body: "Aplikacja przestanie traktować tego sprzedawcę w szczególny sposób.",
    };
  }
  return {
    title:
      row.titleKey === null
        ? `Usunąć ${row.displayName} z pamięci?`
        : `Usunąć ${row.displayName} (tytuł: ${row.titleKey}) z pamięci?`,
    body: "Przy następnej synchronizacji aplikacja zapyta o nowe transakcje tego sprzedawcy. Istniejące transakcje się nie zmienią.",
  };
}

export type SprzedawcyOperation = "category" | "delete" | "alwaysAsk" | "mixed" | "forget";

/** Said when the database refused for a reason that has no better words. */
export const SPRZEDAWCY_SAVE_FAILED = "Nie udało się zapisać — spróbuj ponownie";

/**
 * Which rule failed, in words, from the SQLSTATE of the step-2.1 RPCs (migration
 * `20261003120000_job4_merchant_rpcs.sql`, "ERROR CODES"): FH007 the pair does not exist, FH008 the
 * category does not exist or is inactive, FH009 the seed is malformed, FH010 the merchant key is
 * empty. FH009 and FH010 are a request the screen cannot make, so they read as a failed save.
 */
export function sprzedawcyErrorMessage(code: string | undefined, operation: SprzedawcyOperation): string {
  switch (code) {
    case "FH007":
      return "Tego wpisu już nie ma — odśwież stronę";
    case "FH008":
      return operation === "category"
        ? "Ta kategoria jest nieaktywna lub nie istnieje — wybierz inną"
        : SPRZEDAWCY_SAVE_FAILED;
    default:
      return SPRZEDAWCY_SAVE_FAILED;
  }
}

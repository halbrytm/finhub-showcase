/**
 * Category folding and own-transfer marking for the history import
 * (step 3.1 of .ai/specs/2026-09-16-eb-sync-and-history-import.md, AC21, AC41).
 *
 * Pure, I/O-free: takes the `#Kategoria` values already extracted from every
 * `Lista transakcji YYYY` sheet (see workbook.ts) — with no filesystem or
 * database access of its own — and answers two questions: which distinct
 * category names exist once whitespace-and-case duplicates are folded
 * together (AC21), and which of the resulting names is one of the owner's
 * four own-transfer categories (AC41).
 *
 * Folding rule (the brief's decision 5, 2026-09-24): two spreadsheet spellings
 * are the same category when they are equal after trimming surrounding
 * whitespace and lower-casing with the locale-independent `String.toLowerCase`
 * — internal whitespace is deliberately left alone, because the criterion
 * does not ask for it to be collapsed. The name stored for a folded group is
 * whichever trimmed spelling occurs on the most rows; a tie is broken by the
 * spelling on the row with the latest `#Data operacji` (compared as the raw
 * Excel serial number — larger means later, so no serial-to-calendar
 * conversion is needed to answer "latest"); if still tied, the
 * lexicographically smallest spelling wins, so the output never depends on
 * row order.
 */

/** One `#Kategoria` cell that was not empty, plus the Excel serial from that
 * same row's `#Data operacji` cell — used only to break a folding tie. */
export interface CategoryOccurrence {
  /** The cell's text, already trimmed of surrounding whitespace. Never empty
   * — an empty or whitespace-only cell is not represented as an occurrence
   * at all (see workbook.ts's `emptyCategoryCount`). */
  name: string;
  /** The Excel serial number from the same row's `#Data operacji` column, or
   * `null` when that cell was missing or not numeric. `null` is treated as
   * older than every real date, so a row with a real date always wins a
   * tie against one without. */
  dateSerial: number | null;
}

export interface FoldedCategory {
  /** The stored, winning spelling for this fold-group. */
  name: string;
  /** AC41: true for exactly the four own-transfer categories, set by
   * `markOwnTransfers` below. `foldCategoryNames` always returns `false`
   * here — it has no opinion on own transfers. */
  isOwnTransfer: boolean;
}

export interface FoldCategoriesResult {
  /** One entry per distinct fold-key, in a fixed order (ascending by
   * fold-key) so the report and the write are deterministic. */
  categories: FoldedCategory[];
  /** Total number of distinct exact (trimmed) spellings seen, before
   * folding — e.g. "Paliwo" and "paliwo" count as two here. */
  distinctSpellingsCount: number;
  /** `distinctSpellingsCount - categories.length`: how many spellings were
   * folded away into another one's name. */
  foldedAwayCount: number;
}

/** The fold key: trimmed, then lower-cased with the locale-independent
 * `toLowerCase` (never `toLocaleLowerCase`, whose result can depend on the
 * runtime's configured locale) — Polish letters included. Exported so
 * `markOwnTransfers` and any caller can test membership without duplicating
 * the rule. */
export function categoryFoldKey(name: string): string {
  return name.trim().toLowerCase();
}

/**
 * The owner's decision, 2026-09-24, after a real dry run: this spreadsheet
 * category means "I could not work out what this was" and must behave as
 * *no* category at all for steps 3.3-3.4 — a joined row labelled with it
 * contributes no merchant->category pair (step 3.3) and gives its own
 * transaction no own-row category, leaving it eligible for pass 2 like any
 * other empty transaction (step 3.4). It is still created as a category
 * (AC21) and its rows still join exactly as any other row's would (AC22,
 * AC37) — only steps 3.3-3.4's *use* of a joined row's category changes.
 * Compared by fold key everywhere, never a raw string, so a spelling
 * variant in the spreadsheet (case, surrounding whitespace) still matches.
 */
export const NO_CATEGORY_LABEL = "Bez kategorii";
export const NO_CATEGORY_FOLD_KEY = categoryFoldKey(NO_CATEGORY_LABEL);

/** Plain `<`/`>` comparison on the strings' UTF-16 code units — the
 * lexicographic order the brief's tie-break asks for, deliberately not
 * `localeCompare`, whose ordering depends on the runtime's locale and would
 * make the "still tied" case non-deterministic across machines. */
function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

interface SpellingTally {
  count: number;
  /** The greatest `dateSerial` seen for this exact spelling; `null` dates
   * contribute `Number.NEGATIVE_INFINITY`, so they never win a tie against a
   * spelling that has any row with a real date. */
  latestDateSerial: number;
}

/**
 * Folds every occurrence into one category per fold-key (AC21: names that
 * differ only by surrounding whitespace or letter case are one category).
 * Aggregates across every occurrence handed to it regardless of which sheet
 * (year) it came from — the caller is responsible for gathering occurrences
 * from every `Lista transakcji YYYY` sheet before calling this, since AC21
 * asks for the category list to come from all five years regardless of date.
 */
export function foldCategoryNames(occurrences: readonly CategoryOccurrence[]): FoldCategoriesResult {
  // foldKey -> exact spelling -> tally for that spelling
  const groups = new Map<string, Map<string, SpellingTally>>();

  for (const occurrence of occurrences) {
    const foldKey = categoryFoldKey(occurrence.name);
    let spellings = groups.get(foldKey);
    if (!spellings) {
      spellings = new Map<string, SpellingTally>();
      groups.set(foldKey, spellings);
    }
    const dateSerial = occurrence.dateSerial ?? Number.NEGATIVE_INFINITY;
    const existing = spellings.get(occurrence.name);
    if (existing) {
      existing.count += 1;
      if (dateSerial > existing.latestDateSerial) existing.latestDateSerial = dateSerial;
    } else {
      spellings.set(occurrence.name, { count: 1, latestDateSerial: dateSerial });
    }
  }

  let distinctSpellingsCount = 0;
  const categories: FoldedCategory[] = [];
  // Ascending fold-key order: fixed regardless of the order rows were read
  // in, which is what makes the write and the printed report deterministic.
  const foldKeys = [...groups.keys()].sort(compareStrings);
  for (const foldKey of foldKeys) {
    const spellings = groups.get(foldKey);
    if (!spellings) continue; // unreachable: foldKeys comes from groups.keys()
    distinctSpellingsCount += spellings.size;
    categories.push({ name: chooseWinningSpelling(spellings), isOwnTransfer: false });
  }

  return {
    categories,
    distinctSpellingsCount,
    foldedAwayCount: distinctSpellingsCount - categories.length,
  };
}

/** Most rows wins; a tie goes to the latest `#Data operacji` (as a raw Excel
 * serial — larger is later, no calendar conversion needed); a further tie
 * goes to the lexicographically smallest spelling. */
function chooseWinningSpelling(spellings: ReadonlyMap<string, SpellingTally>): string {
  const candidates = [...spellings.entries()].map(([name, tally]) => ({ name, ...tally }));
  candidates.sort((a, b) => {
    if (a.count !== b.count) return b.count - a.count;
    if (a.latestDateSerial !== b.latestDateSerial) return b.latestDateSerial - a.latestDateSerial;
    return compareStrings(a.name, b.name);
  });
  const winner = candidates[0];
  if (!winner) throw new Error("chooseWinningSpelling: called with an empty group"); // unreachable
  return winner.name;
}

/** AC41's four own-transfer categories, exactly as the owner's taxonomy
 * names them. Compared against folded category names with the same
 * `categoryFoldKey` fold used above — never a raw `===` — so a spelling
 * variant of one of these four (different case or surrounding whitespace in
 * the spreadsheet) still matches. */
export const OWN_TRANSFER_CATEGORY_NAMES = [
  "Przelew własny",
  "Spłata karty kredytowej",
  "Regularne oszczędzanie",
  "Lokaty i konto oszcz.",
] as const;

/** Thrown when one or more of `OWN_TRANSFER_CATEGORY_NAMES` has no matching
 * folded category — the import refuses rather than silently treating a
 * changed taxonomy as "no own transfers". */
export class MissingOwnTransferCategoryError extends Error {
  // Not a TypeScript parameter property: Node's own type-stripping (used to
  // run this script directly, e.g. `node scripts/import-history/index.ts`)
  // does not support that syntax, only plain fields assigned in the body.
  readonly missing: readonly string[];

  constructor(missing: readonly string[]) {
    super(`Spreadsheet is missing these own-transfer categories: ${missing.join(", ")}`);
    this.missing = missing;
  }
}

/**
 * Returns a new array with `isOwnTransfer` set to `true` for exactly the
 * categories matching one of `OWN_TRANSFER_CATEGORY_NAMES` and `false` for
 * every other one. Throws `MissingOwnTransferCategoryError` (naming every
 * absent one) when any of the four is not present among `categories` —
 * checked before returning anything, so a caller cannot accidentally use a
 * partial result.
 */
export function markOwnTransfers(categories: readonly FoldedCategory[]): FoldedCategory[] {
  const presentFoldKeys = new Set(categories.map((category) => categoryFoldKey(category.name)));

  const missing = OWN_TRANSFER_CATEGORY_NAMES.filter((name) => !presentFoldKeys.has(categoryFoldKey(name)));
  if (missing.length > 0) {
    throw new MissingOwnTransferCategoryError(missing);
  }

  const ownTransferFoldKeys = new Set(OWN_TRANSFER_CATEGORY_NAMES.map(categoryFoldKey));
  return categories.map((category) => ({
    ...category,
    isOwnTransfer: ownTransferFoldKeys.has(categoryFoldKey(category.name)),
  }));
}

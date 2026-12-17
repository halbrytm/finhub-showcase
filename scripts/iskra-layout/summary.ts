/**
 * Pure half of the Iskra row-layout reader (#155, Iskra-0; spec
 * `.ai/specs/2026-10-25-iskra-sync.md` AC2a and §9). No I/O, no clock, no
 * network: every function takes file names or parsed response bodies and
 * returns plain data or lines. `index.ts` beside it does the reading.
 *
 * What it may print: shapes, never a value. A string read out of a bank
 * response reaches the output only as one of:
 *   - `safeKey`   — a key name matching `^[a-z][a-z_]{0,39}$` (../iskra-probe/summary.ts);
 *   - `keyMask`   — any other key, and `entry_reference` / `reference_number`:
 *                   upper-case letter → A, any other letter → a, digit → 9,
 *                   control or format character → �, everything else kept;
 *   - `textMask`  — `remittance_information` elements and counterparty names:
 *                   letter → a, digit → 9, a run of whitespace → one space,
 *                   control or format character → �, everything else kept;
 *   - `allowedCode(…, CREDIT_DEBIT_CODES)` — `DBIT`/`CRDT`, else a placeholder;
 *   - a JSON type name, a length, or a count.
 * Masks are taken after NFC normalisation and drop combining marks, so a
 * decomposed letter counts as one letter.
 *
 * Field names used here, and where each was read:
 *   - `transactions` array on a page, file names `acc-<n>-transactions-page-<p>.txt`,
 *     run directories named by `toISOString()` with `:` and `.` replaced by `-` —
 *     scripts/iskra-probe/index.ts:204, 389.
 *   - `credit_debit_indicator` (DBIT/CRDT) — AGENTS.md "Conventions".
 *   - `remittance_information`, `entry_reference`, `reference_number` — docs/bank-behaviour.md § Iskra.
 *   - `creditor.name` on DBIT, `debtor.name` on CRDT, any `*_name` key — the task brief
 *     (`.ai/cloud/iskra-0-layout.md`); not yet measured for Iskra, so each is reported with its
 *     presence, and a missing one shows as „0/N”, never as a silent gap.
 */
import {
  CREDIT_DEBIT_CODES,
  allowedCode,
  asObject,
  extractTransactions,
  formatShare,
  isFilled,
  safeKey,
} from "../iskra-probe/summary.ts";

// ---------------------------------------------------------------------------
// Masks — the only way a bank-sourced string reaches the output
// ---------------------------------------------------------------------------

const CONTROL = /[\p{Cc}\p{Cf}]/u;
const MARK = /\p{M}/gu;

/** Upper-case letter → A, any other letter → a, digit → 9, control or
 * format character → �, everything else (punctuation, spaces) kept. */
export function keyMask(value: string): string {
  return [...value.normalize("NFC").replace(MARK, "")]
    .map((ch) => (/\p{Lu}/u.test(ch) ? "A" : /\p{L}/u.test(ch) ? "a" : /\p{Nd}/u.test(ch) ? "9" : CONTROL.test(ch) ? "�" : ch))
    .join("");
}

/** Letter → a, digit → 9, a run of whitespace → one space, control or
 * format character → �, everything else (punctuation) kept. */
export function textMask(value: string): string {
  return [...value.normalize("NFC").replace(MARK, "").replace(/\s+/gu, " ")]
    .map((ch) => (/\p{L}/u.test(ch) ? "a" : /\p{Nd}/u.test(ch) ? "9" : CONTROL.test(ch) ? "�" : ch))
    .join("");
}

/** A printable key as itself; any other as `⟨mask, N zn.⟩`. */
export function keySegment(key: string): string {
  return safeKey(key) ?? `⟨${keyMask(key)}, ${[...key].length} zn.⟩`;
}

/** The JSON type of a value, in Polish; `brak` for an absent key. */
export function jsonType(value: unknown): string {
  if (value === undefined) return "brak";
  if (value === null) return "null";
  if (Array.isArray(value)) return "tablica";
  if (typeof value === "string") return "tekst";
  if (typeof value === "number") return "liczba";
  if (typeof value === "boolean") return "logiczna";
  return "obiekt";
}

/** A text value as its quoted mask; anything else as its type in brackets. */
function maskOrType(value: unknown): string {
  return typeof value === "string" ? `„${textMask(value)}”` : `(${jsonType(value)})`;
}

function increment<K>(map: Map<K, number>, key: K): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

// ---------------------------------------------------------------------------
// The probe's files (names only)
// ---------------------------------------------------------------------------

/** scripts/iskra-probe/index.ts:204 — `now.toISOString().replace(/[:.]/g, "-")`. */
export const RUN_DIR_PATTERN = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}-[0-9]{2}-[0-9]{2}-[0-9]{3}Z$/;

/** scripts/iskra-probe/index.ts:389 — `acc-${number}-transactions-page-${page}.txt`. */
const TRANSACTIONS_FILE_PATTERN = /^acc-([0-9]+)-transactions-page-([0-9]+)\.txt$/;

export interface TransactionsFile {
  name: string;
  account: number;
  page: number;
}

/** The transactions files among `names`, by account then page, numerically. */
export function transactionsFiles(names: readonly string[]): TransactionsFile[] {
  const files: TransactionsFile[] = [];
  for (const name of names) {
    const match = TRANSACTIONS_FILE_PATTERN.exec(name);
    if (match === null) continue;
    files.push({ name, account: Number(match[1]), page: Number(match[2]) });
  }
  return files.sort((a, b) => a.account - b.account || a.page - b.page);
}

/** The newest of `runNames` (run directory names that hold at least one
 * transactions file); the timestamp format sorts chronologically as text. */
export function newestRun(runNames: readonly string[]): string | null {
  const runs = runNames.filter((name) => RUN_DIR_PATTERN.test(name)).sort();
  return runs.length === 0 ? null : (runs[runs.length - 1] as string);
}

// ---------------------------------------------------------------------------
// Reading the pages
// ---------------------------------------------------------------------------

export interface PageRead {
  file: TransactionsFile;
  /** The parsed body, or `undefined` when the file is not JSON. */
  body: unknown;
}

export interface Rows {
  files: number;
  notJson: number;
  /** JSON files without a `transactions` array (an error body, say). */
  withoutArray: number;
  /** Per account number, rows read. */
  perAccount: Map<number, number>;
  /** Entries of a `transactions` array that were not objects. */
  nonObjects: number;
  rows: Record<string, unknown>[];
}

export function collectRows(pages: readonly PageRead[]): Rows {
  const result: Rows = { files: pages.length, notJson: 0, withoutArray: 0, perAccount: new Map(), nonObjects: 0, rows: [] };
  for (const page of pages) {
    if (page.body === undefined) {
      result.notJson++;
      continue;
    }
    if (!Array.isArray(asObject(page.body)?.["transactions"])) {
      result.withoutArray++;
      continue;
    }
    for (const entry of extractTransactions(page.body)) {
      const row = asObject(entry);
      if (row === null) {
        result.nonObjects++;
        continue;
      }
      result.rows.push(row);
      increment(result.perAccount, page.file.account);
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Key paths
// ---------------------------------------------------------------------------

export interface PathStats {
  /** Rows on which the path occurs at all (null and empty included). */
  present: number;
  /** Rows on which it carries a value (`isFilled`, ../iskra-probe/summary.ts). */
  filled: number;
  /** Per JSON type, rows on which it occurs with that type. */
  types: Map<string, number>;
}

/** Visits every key at any depth; an array's object elements are walked
 * under `<path>[]`. `visit` gets the printable path, the raw key and the value. */
function walk(
  object: Record<string, unknown>,
  prefix: string,
  visit: (path: string, rawKey: string, value: unknown) => void,
): void {
  for (const [rawKey, value] of Object.entries(object)) {
    const path = prefix === "" ? keySegment(rawKey) : `${prefix}.${keySegment(rawKey)}`;
    visit(path, rawKey, value);
    const nested = asObject(value);
    if (nested !== null) walk(nested, path, visit);
    else if (Array.isArray(value)) {
      for (const element of value) {
        const elementObject = asObject(element);
        if (elementObject !== null) walk(elementObject, `${path}[]`, visit);
      }
    }
  }
}

export function keyPaths(rows: readonly Record<string, unknown>[]): Map<string, PathStats> {
  const stats = new Map<string, PathStats>();
  for (const row of rows) {
    const seen = new Map<string, { filled: boolean; types: Set<string> }>();
    walk(row, "", (path, _rawKey, value) => {
      const entry = seen.get(path) ?? { filled: false, types: new Set<string>() };
      if (isFilled(value)) entry.filled = true;
      entry.types.add(jsonType(value));
      seen.set(path, entry);
    });
    for (const [path, entry] of seen) {
      const stat = stats.get(path) ?? { present: 0, filled: 0, types: new Map<string, number>() };
      stat.present++;
      if (entry.filled) stat.filled++;
      for (const type of entry.types) increment(stat.types, type);
      stats.set(path, stat);
    }
  }
  return stats;
}

// ---------------------------------------------------------------------------
// remittance_information, counterparty names, references
// ---------------------------------------------------------------------------

function indicatorOf(row: Record<string, unknown>): string {
  return allowedCode(row["credit_debit_indicator"], CREDIT_DEBIT_CODES);
}

export interface RemittanceStats {
  rows: number;
  types: Map<string, number>;
  /** Array length → rows. */
  lengths: Map<number, number>;
  /** Position label (`element 1`, …, or `tekst` for a bare string) → mask → count. */
  masks: Map<string, Map<string, number>>;
}

/** Per indicator (`DBIT`, `CRDT`, or the placeholders). */
export function remittance(rows: readonly Record<string, unknown>[]): Map<string, RemittanceStats> {
  const byIndicator = new Map<string, RemittanceStats>();
  for (const row of rows) {
    const indicator = indicatorOf(row);
    const stats = byIndicator.get(indicator) ?? { rows: 0, types: new Map(), lengths: new Map(), masks: new Map() };
    byIndicator.set(indicator, stats);
    stats.rows++;
    const value = row["remittance_information"];
    increment(stats.types, jsonType(value));
    const add = (position: string, element: unknown) => {
      const masks = stats.masks.get(position) ?? new Map<string, number>();
      stats.masks.set(position, masks);
      increment(masks, maskOrType(element));
    };
    if (Array.isArray(value)) {
      increment(stats.lengths, value.length);
      value.forEach((element, index) => add(`element ${index + 1}`, element));
    } else if (typeof value === "string") {
      add("tekst", value);
    }
  }
  return byIndicator;
}

export interface FieldMasks {
  /** What the field is and on which rows it was looked for. */
  label: string;
  rows: number;
  /** Rows on which the key occurs (null included). */
  present: number;
  masks: Map<string, number>;
}

/** `creditor.name` on DBIT rows, `debtor.name` on CRDT rows, and every key
 * ending in `_name` at any depth, per indicator. */
export function counterpartyNames(rows: readonly Record<string, unknown>[]): FieldMasks[] {
  const fixed: FieldMasks[] = [
    { label: "creditor.name na DBIT", rows: 0, present: 0, masks: new Map() },
    { label: "debtor.name na CRDT", rows: 0, present: 0, masks: new Map() },
  ];
  const suffixed = new Map<string, FieldMasks>();
  const suffixedIndicator = new Map<string, string>();
  const rowsPerIndicator = new Map<string, number>();

  for (const row of rows) {
    const indicator = indicatorOf(row);
    increment(rowsPerIndicator, indicator);
    const fixedField = indicator === "DBIT" ? fixed[0] : indicator === "CRDT" ? fixed[1] : undefined;
    if (fixedField !== undefined) {
      fixedField.rows++;
      const party = asObject(row[indicator === "DBIT" ? "creditor" : "debtor"]);
      if (party !== null && "name" in party) {
        fixedField.present++;
        increment(fixedField.masks, maskOrType(party["name"]));
      }
    }

    const seenHere = new Set<string>();
    walk(row, "", (path, rawKey, value) => {
      if (!rawKey.endsWith("_name")) return;
      const label = `${path} na ${indicator}`;
      const field = suffixed.get(label) ?? { label, rows: 0, present: 0, masks: new Map<string, number>() };
      suffixed.set(label, field);
      suffixedIndicator.set(label, indicator);
      if (!seenHere.has(label)) field.present++;
      seenHere.add(label);
      increment(field.masks, maskOrType(value));
    });
  }

  for (const [label, field] of suffixed) field.rows = rowsPerIndicator.get(suffixedIndicator.get(label) as string) ?? 0;
  return [...fixed, ...[...suffixed.values()].sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0))];
}

export const REFERENCE_FIELDS = ["entry_reference", "reference_number"] as const;

export interface ReferenceStats {
  field: string;
  rows: number;
  types: Map<string, number>;
  /** `keyMask` of each text value → rows (the mask carries the length). */
  masks: Map<string, number>;
}

export function references(rows: readonly Record<string, unknown>[]): ReferenceStats[] {
  return REFERENCE_FIELDS.map((field) => {
    const stats: ReferenceStats = { field, rows: rows.length, types: new Map(), masks: new Map() };
    for (const row of rows) {
      const value = row[field];
      increment(stats.types, jsonType(value));
      if (typeof value === "string") increment(stats.masks, keyMask(value));
    }
    return stats;
  });
}

// ---------------------------------------------------------------------------
// Printing
// ---------------------------------------------------------------------------

/** Most frequent first, then by text. */
function byCount<K>(map: ReadonlyMap<K, number>): [K, number][] {
  return [...map.entries()].sort((a, b) => b[1] - a[1] || (String(a[0]) < String(b[0]) ? -1 : String(a[0]) > String(b[0]) ? 1 : 0));
}

function formatTypes(types: ReadonlyMap<string, number>): string {
  return byCount(types)
    .map(([type, count]) => `${type} ${count}`)
    .join(", ");
}

function maskLines(masks: ReadonlyMap<string, number>, indent: string): string[] {
  if (masks.size === 0) return [`${indent}(brak)`];
  return byCount(masks).map(([mask, count]) => `${indent}${count}× ${mask}`);
}

export const LEGEND = [
  "Maski: litera → a (w kluczach i referencjach wielka → A), cyfra → 9, ciąg białych znaków → jedna spacja",
  "  (tylko w tekstach), znak sterujący → �, reszta bez zmian. Klucz spoza ^[a-z][a-z_]{0,39}$ jako ⟨maska, długość⟩.",
];

export function formatLayout(collected: Rows): string[] {
  const rows = collected.rows;
  const total = rows.length;
  const lines: string[] = [];

  lines.push(
    `Pliki transakcji: ${collected.files} (nie JSON: ${collected.notJson}, bez tablicy transactions: ${collected.withoutArray}).`,
  );
  lines.push(
    `Wiersze: ${total}` +
      (collected.nonObjects > 0 ? ` (pominięte wpisy niebędące obiektami: ${collected.nonObjects})` : "") +
      ` · na konto: ${[...collected.perAccount.entries()].map(([account, count]) => `konto ${account}: ${count}`).join(", ") || "(brak)"}.`,
  );
  const indicators = new Map<string, number>();
  for (const row of rows) increment(indicators, indicatorOf(row));
  lines.push(`credit_debit_indicator: ${formatTypes(indicators) || "(brak)"}.`);
  lines.push(...LEGEND);

  lines.push("", "1. Ścieżki kluczy (obecna · z wartością · typy):");
  const paths = keyPaths(rows);
  if (paths.size === 0) lines.push("   (brak)");
  for (const path of [...paths.keys()].sort()) {
    const stat = paths.get(path) as PathStats;
    lines.push(
      `   ${path}: ${formatShare(stat.present, total)} · ${formatShare(stat.filled, total)} · ${formatTypes(stat.types)}`,
    );
  }

  lines.push("", "2. remittance_information, osobno DBIT i CRDT:");
  const byIndicator = remittance(rows);
  if (byIndicator.size === 0) lines.push("   (brak wierszy)");
  for (const indicator of [...byIndicator.keys()].sort()) {
    const stats = byIndicator.get(indicator) as RemittanceStats;
    lines.push(`   ${indicator} (wierszy: ${stats.rows}) · typ: ${formatTypes(stats.types)}`);
    if (stats.lengths.size > 0) {
      lines.push(
        `     długość tablicy: ${[...stats.lengths.entries()]
          .sort((a, b) => a[0] - b[0])
          .map(([length, count]) => `${length} el.: ${count}`)
          .join(", ")}`,
      );
    }
    for (const position of [...stats.masks.keys()].sort((a, b) => a.localeCompare(b, "pl", { numeric: true }))) {
      lines.push(`     ${position}:`);
      lines.push(...maskLines(stats.masks.get(position) as Map<string, number>, "       "));
    }
  }

  lines.push("", "3. Nazwy kontrahenta:");
  for (const field of counterpartyNames(rows)) {
    lines.push(`   ${field.label}: klucz obecny ${formatShare(field.present, field.rows)}`);
    if (field.present > 0) lines.push(...maskLines(field.masks, "     "));
  }

  lines.push("", "4. Referencje (długość i maska):");
  for (const stats of references(rows)) {
    lines.push(`   ${stats.field}: typ: ${formatTypes(stats.types) || "(brak)"}`);
    if (stats.masks.size > 0) {
      for (const [mask, count] of byCount(stats.masks)) {
        lines.push(`     ${count}× ${[...mask].length} zn. „${mask}”`);
      }
    }
  }
  return lines;
}

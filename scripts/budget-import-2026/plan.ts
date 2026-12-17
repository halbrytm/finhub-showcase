/** B6: pure input parsing, piece matching and the 2026 line amounts. No I/O.
 * Contracts: implementation brief #131 and its round-2 brief (.ai/review/budget-b6.round2-impl.md:
 * Markdown outer pipes decided by the header row; refund rows with a negative zl); spec §7 steps 1–7.
 * The brief's grouped P items supersede §7's older one-item-per-row text.
 */
import { isMixedCurrencies } from "../../supabase/functions/_shared/month/net.ts";
import {
  baseNetsOfYear, countedPiecesOfYear, exactSum, type Piece,
} from "../../supabase/functions/_shared/budget/pieces.ts";
import {
  DROBNE_THRESHOLD_MINOR, roundToStep,
} from "../../supabase/functions/_shared/budget/prefill.ts";
import type { PieceInput, Side } from "../../supabase/functions/_shared/budget/types.ts";

export const YEAR = 2026;
export const COLUMNS = ["nr", "data", "kategoria", "kto", "opis", "komentarz", "zl", "tag", "nazwa"] as const;
const MONTHS = [
  "styczeń", "luty", "marzec", "kwiecień", "maj", "czerwiec",
  "lipiec", "sierpień", "wrzesień", "październik", "listopad", "grudzień",
];

/** Only controlled messages may reach the terminal; never interpolate row values. */
export class ImportRefusal extends Error {}

export interface ImportRow {
  /** Physical file line, independent of the owner's `nr` column. */
  line: number;
  date: string;
  category: string;
  /** Whole złoty as typed: positive matches a DBIT piece, negative (a refund row) a CRDT piece. */
  zloty: bigint;
  tag: "P" | "J" | "Z";
  /** Trimmed typed name, or the generated, at-most-80-character fallback. */
  name: string;
}

function refuseLine(line: number, reason: string): never {
  throw new ImportRefusal(`Wiersz ${line}: ${reason}. Import nie rozpoczął się.`);
}

function checkHeader(cells: readonly string[], line: number): void {
  if (cells.length !== COLUMNS.length || cells.some((cell, i) => cell !== COLUMNS[i])) {
    refuseLine(line, "nieprawidłowy nagłówek; wymagane kolumny: nr data kategoria kto opis komentarz zl tag nazwa");
  }
}

function validDate(value: string): boolean {
  if (!/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(value)) return false;
  const day = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === value;
}

function parseRow(cells: readonly string[], line: number): ImportRow {
  if (cells.length !== COLUMNS.length) refuseLine(line, "nieprawidłowa liczba kolumn (wymagane 9)");
  const date = cells[1]!.trim();
  const category = cells[2]!.trim();
  const amount = cells[6]!.trim();
  const tag = cells[7]!.trim();
  if (!validDate(date)) refuseLine(line, "nieprawidłowa data (wymagane YYYY-MM-DD)");
  // Whole złoty; a single leading minus marks a refund row. "-0" (any all-zero magnitude) is refused.
  if (!/^-?\d+$/.test(amount) || /^-0+$/.test(amount)) {
    refuseLine(line, "nieprawidłowa kwota (wymagane całe złote; minus tylko przed niezerową kwotą zwrotu)");
  }
  if (tag !== "P" && tag !== "J" && tag !== "Z") refuseLine(line, "nieprawidłowy tag (wymagane P, J lub Z)");
  const typed = cells[8]!.trim();
  const generated = `${category} · ${MONTHS[Number(date.slice(5, 7)) - 1]}`;
  return {
    line, date, category, zloty: BigInt(amount), tag,
    name: typed || Array.from(generated).slice(0, 80).join("").trim(),
  };
}

/** Lenient split, used only to find the separator row; tableCells then checks its pipe mode. */
function pipeCells(line: string): string[] {
  return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
}

/** Splits one table line by the table's outer-pipe mode, decided once from its header row.
 * With outer pipes every line must start and end with `|`, and exactly one of each is stripped.
 * Without them no line may start with `|`, and nothing is stripped, so a trailing `|` separates
 * an empty last cell. A line that disagrees with the header is refused with its line number. */
function tableCells(text: string, line: number, outerPipes: boolean): string[] {
  const trimmed = text.trim();
  if (outerPipes) {
    if (trimmed.length < 2 || !trimmed.startsWith("|") || !trimmed.endsWith("|")) {
      refuseLine(line, "wiersz niezgodny z nagłówkiem tabeli");
    }
    return trimmed.slice(1, -1).split("|").map((cell) => cell.trim());
  }
  if (trimmed.startsWith("|")) refuseLine(line, "wiersz niezgodny z nagłówkiem tabeli");
  return trimmed.split("|").map((cell) => cell.trim());
}

/** TSV: literal tabs, one physical line per row, exact header. Markdown: the header immediately
 * before a separator, then table rows; prose outside that table is ignored. No CSV quoting. */
export function parseImport(text: string, extension: ".tsv" | ".md"): ImportRow[] {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const rows: ImportRow[] = [];
  if (extension === ".tsv") {
    checkHeader(lines[0]!.split("\t"), 1);
    for (let i = 1; i < lines.length; i += 1) {
      if (lines[i]!.trim() === "") continue;
      rows.push(parseRow(lines[i]!.split("\t"), i + 1));
    }
    return rows;
  }
  const separator = lines.findIndex((line) => {
    const cells = pipeCells(line);
    return cells.length > 1 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
  });
  if (separator < 1) refuseLine(1, "brak tabeli Markdown z nagłówkiem i separatorem");
  const headerLine = lines[separator - 1]!;
  const outerPipes = headerLine.trim().startsWith("|");
  checkHeader(tableCells(headerLine, separator, outerPipes), separator);
  // The separator was found leniently; it must still obey the header's outer-pipe mode.
  tableCells(lines[separator]!, separator + 1, outerPipes);
  for (let i = separator + 1; i < lines.length; i += 1) {
    if (!lines[i]!.includes("|")) break;
    rows.push(parseRow(tableCells(lines[i]!, i + 1, outerPipes), i + 1));
  }
  return rows;
}

export interface Category {
  id: string;
  name: string;
  colorGroup: string;
  isOwnTransfer: boolean;
}

export interface SkippedRow { line: number; reason: string }
export interface MatchedRow { row: ImportRow; piece: Piece }
export interface ImportItem {
  name: string;
  categoryId: string;
  /** DBIT rows: each produces one payment and one pin, even within the same month. */
  rows: MatchedRow[];
  /** Refund rows (negative zl, CRDT piece): each produces one item refund and one pin. */
  refunds: MatchedRow[];
}
export interface Matches {
  flags: MatchedRow[];
  items: ImportItem[];
  skipped: SkippedRow[];
  ordinaryCount: number;
}

/** SQL round(unsigned grosze / 100.0), including an exact half, without a float. */
export function wholeZloty(amountMinor: number): bigint {
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 0) {
    throw new ImportRefusal("Kwota kawałka nie jest bezpieczną, nieujemną liczbą całkowitą groszy.");
  }
  return (BigInt(amountMinor) + 50n) / 100n;
}

// SQL lower(btrim(name)): default btrim removes U+0020 only (sides.ts uses the same rule).
const foldedName = (name: string): string => name.replace(/^ +| +$/g, "").toLowerCase();

/** A refund row: a negative `zl` (round-2 brief §2). */
export const isRefund = (row: ImportRow): boolean => row.zloty < 0n;

/** Matching uses the shared counted pieces, then BOOK and PLN. A positive `zl` matches a DBIT piece
 * and a negative `zl` (refund row, round-2 brief §2) a CRDT piece by |zl|. Neither has an amount
 * floor: the query lists DBIT pieces of 500 zł and more, but the owner adds rows by hand (a smaller
 * payment of an item, a refund), and date + category + whole złoty still name one piece or report
 * the row (/cto, 2026-10-24). Category names are compared as exported. */
export function matchRows(
  rows: readonly ImportRow[], categories: readonly Category[], input: PieceInput,
  bookedTransactionIds: ReadonlySet<string>,
): Matches {
  const names = new Map(categories.map((c) => [c.id, c.name]));
  const candidates = countedPiecesOfYear(input, YEAR).flat().filter((piece) =>
    bookedTransactionIds.has(piece.transactionId) && piece.row.currency === "PLN" &&
    (piece.row.direction === "CRDT" || piece.row.direction === "DBIT"),
  );
  // The key carries the direction; a credit's amount is keyed negative, as its refund row types it.
  const key = (date: string, category: string, signedZloty: bigint) => JSON.stringify([date, category, String(signedZloty)]);
  const byKey = new Map<string, Piece[]>();
  for (const piece of candidates) {
    const category = piece.row.categoryId === null ? "(bez kategorii)" : names.get(piece.row.categoryId)!;
    const zloty = wholeZloty(piece.row.amountMinor);
    if (piece.row.direction === "CRDT" && zloty === 0n) continue; // "-0" is refused at parsing
    const k = key(piece.row.resolvedDate, category, piece.row.direction === "CRDT" ? -zloty : zloty);
    const group = byKey.get(k) ?? [];
    group.push(piece);
    byKey.set(k, group);
  }
  const skipped = new Map<number, string>();
  const matched: MatchedRow[] = [];
  const byPiece = new Map<string, MatchedRow[]>();
  for (const row of rows) {
    if (row.tag === "Z") continue;
    const found = byKey.get(key(row.date, row.category, row.zloty)) ?? [];
    if (found.length !== 1) {
      skipped.set(row.line, found.length === 0 ? "brak pasującego kawałka" : "więcej niż jeden pasujący kawałek");
      continue;
    }
    const match = { row, piece: found[0]! };
    matched.push(match);
    const group = byPiece.get(match.piece.key) ?? [];
    group.push(match);
    byPiece.set(match.piece.key, group);
  }
  for (const group of byPiece.values()) {
    if (group.length > 1) for (const m of group) skipped.set(m.row.line, "kilka wierszy wskazuje ten sam kawałek");
  }
  // Form groups before discarding unpinnable or overlong rows: a cross-category name must
  // never partially apply just because one of its rows also has another reason to skip.
  const byName = new Map<string, MatchedRow[]>();
  for (const m of matched) {
    if (m.row.tag !== "P") continue;
    const key = foldedName(m.row.name);
    const group = byName.get(key) ?? [];
    group.push(m);
    byName.set(key, group);
  }
  for (const group of byName.values()) {
    if (new Set(group.map((m) => m.piece.row.categoryId)).size > 1) {
      for (const m of group) skipped.set(m.row.line, "wspólna nazwa pozycji wskazuje różne kategorie");
    }
  }
  for (const m of matched) {
    if (skipped.has(m.row.line)) continue;
    if (m.piece.side === null || m.piece.side === "poza_planem") {
      skipped.set(m.row.line, "kawałek bez kategorii lub poza planem nie może otrzymać przypięcia ani flagi");
    } else if (m.row.tag === "P" && Array.from(m.row.name).length > 80) {
      skipped.set(m.row.line, "nazwa pozycji przekracza 80 znaków");
    }
  }
  // An item needs a payment (BU009) and a refund needs its item: a refund P row is applied only
  // when its name keeps at least one applied DBIT P row, decided after every other skip above.
  for (const group of byName.values()) {
    if (group.some((m) => !isRefund(m.row) && !skipped.has(m.row.line))) continue;
    for (const m of group) {
      if (isRefund(m.row) && !skipped.has(m.row.line)) skipped.set(m.row.line, "zwrot bez wydatku o tej nazwie");
    }
  }
  return {
    flags: matched.filter((m) => m.row.tag === "J" && !skipped.has(m.row.line)),
    items: [...byName.values()].flatMap((group) => {
      const accepted = group.filter((m) => !skipped.has(m.row.line));
      if (accepted.length === 0) return [];
      return [{
        name: group[0]!.row.name, categoryId: accepted[0]!.piece.row.categoryId!,
        rows: accepted.filter((m) => !isRefund(m.row)), refunds: accepted.filter((m) => isRefund(m.row)),
      }];
    }),
    skipped: [...skipped].sort(([a], [b]) => a - b).map(([line, reason]) => ({ line, reason })),
    ordinaryCount: rows.filter((row) => row.tag === "Z").length,
  };
}

/** Dry-run projection only; apply re-reads the marks actually inserted by step 3. */
export function projectedMarks(input: PieceInput, matches: Matches): PieceInput {
  return {
    ...input,
    flags: [...input.flags, ...matches.flags.map(({ piece }) => ({ transactionId: piece.transactionId, part: piece.part }))],
    pins: [...input.pins, ...matches.items.flatMap((item, i) => [...item.rows, ...item.refunds].map(({ piece }) => ({
      transactionId: piece.transactionId, part: piece.part, itemId: `import-item-${i}`, itemKind: "wydatek" as const,
    })))],
  };
}

export interface ImportLine { categoryId: string | null; amounts: number[] }
export interface Lines { lines: ImportLine[]; drobneMembers: string[] }

/** §7 steps 4–6: ten exact base-net months, two rounded averages, then the strict annual
 * Drobne threshold over those twelve filled amounts. All categories, including retired ones. */
export function planLines(categories: readonly Category[], input: PieceInput): Lines {
  const nets = baseNetsOfYear(input, YEAR).slice(0, 10);
  if (nets.some(isMixedCurrencies)) {
    throw new ImportRefusal("Brak kwot planu: miesiąc styczeń–październik zawiera liczoną walutę inną niż PLN.");
  }
  const lines: ImportLine[] = [];
  const drobne: ImportLine[] = [];
  for (const category of [...categories].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) {
    const side: Side | undefined = input.sides.get(category.id);
    if (side === undefined) throw new ImportRefusal("Kategoria nie ma strony w planie.");
    if (side === "poza_planem") continue;
    const actual = nets.map((net) => {
      if (isMixedCurrencies(net)) throw new ImportRefusal("Brak kwot planu: waluta inna niż PLN.");
      return net.get(category.id)?.netMinor ?? 0;
    });
    const total = actual.reduce((sum, amount) => sum + BigInt(amount), 0n);
    const average = roundToStep(total, 10n);
    const line = { categoryId: category.id, amounts: [...actual, average, average] };
    if (side === "wydatki" && exactSum(line.amounts) < DROBNE_THRESHOLD_MINOR) drobne.push(line);
    else lines.push(line);
  }
  if (drobne.length > 0) {
    lines.push({ categoryId: null, amounts: Array.from({ length: 12 }, (_, i) => exactSum(drobne.map((line) => line.amounts[i]!))) });
  }
  return { lines, drobneMembers: drobne.map((line) => line.categoryId!) };
}

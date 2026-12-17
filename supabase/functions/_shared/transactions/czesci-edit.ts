/**
 * What the CZĘŚCI editor computes while a member edits a split in the details card
 * (.ai/specs/2026-11-09-czesci-card-in-details.md §4.2, §7 "The editor's save"; step 3.1: amounts, categories and rows;
 * step 3.2: each row's comment and budget place; step 3.3: the parts removed with „×” that had a comment): the remainder on every keystroke, „Maksymalnie X zł”, whether
 * anything differs from the state when edit mode opened, whether „Zapisz” is on, and the `p_save` payload of
 * `public.save_czesci`. The card draws what this returns and decides nothing.
 *
 * The database is the law (`save_czesci`, migration 20261109200400): it validates everything again, SP001–SP012 and the
 * marks' guard BU010–BU019, and refuses what this file calls "off". This file only keeps the editor from offering what
 * the database would refuse.
 *
 * It is a new function beside `evaluateSplit` (split-edit.ts), not an edit of it (spec §3): „something changed” here is
 * decided by a row's identity (`from`), so a swap of two categories between rows counts, which `evaluateSplit`'s
 * by-category comparison cannot see; and it also counts comments and budget places (AC28).
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/"). Integer grosze
 * throughout, never a float.
 */

import { evaluateSplit, type PartAmount, type PartEntry } from "./split-edit.ts";

/** Where a piece sits in the budget (spec §4.2): in its category's line, pinned to an item, or one-off. */
export type BudgetPlace = "line" | "pin" | "one_off";

/** What a part comment may hold, counted after trimming (spec §6: `transaction_part_comments.body`). */
export const PART_COMMENT_LIMIT = 500;

// The database trims exactly these four characters (`btrim(body, E' \t\r\n')`, save_czesci step 5).
const TRIM = /^[ \t\r\n]+|[ \t\r\n]+$/g;

/** A comment as the database would store it: trimmed of the four characters it trims. */
export function trimPartComment(text: string): string {
  return text.replace(TRIM, "");
}

/** Characters as Postgres's `char_length` counts them: code points, not UTF-16 units. */
export function partCommentLength(text: string): number {
  return Array.from(trimPartComment(text)).length;
}

/** A piece (one extra part, or the remainder) as it was stored when edit mode opened. */
export interface StoredPiece {
  /** The part's comment with the version the editor saw; `null` for none. */
  comment: { body: string; updatedAt: string } | null;
  /** `line` when it carries no mark. */
  place: BudgetPlace;
  /** The pinned item; `null` unless `place` is `pin`. */
  itemId: string | null;
  /** The pinned item's name and plan year, for the marker of an item the picker's list does not hold. Display only. */
  itemName?: string;
  planYear?: number;
}

/** What a member has made of a piece's comment and budget place. */
export interface PieceDraft {
  /** The comment as typed. */
  comment: string;
  place: BudgetPlace;
  /** The chosen item. Kept while another place is chosen, so choosing `pin` again returns to it; read only for `pin`. */
  itemId: string | null;
}

/**
 * One extra part as it is edited. `from` is the row's category when edit mode opened, `null` for a row added since:
 * the database moves the marks and comments of `from` to `categoryId` (§7). `text` is the amount as typed. The draft
 * fields are optional: a row without them is the stored piece of its `from`, untouched.
 */
export interface EditorRow extends Partial<PieceDraft> {
  key: string;
  from: string | null;
  categoryId: string;
  text: string;
}

/** The transaction as it was stored when edit mode opened. */
export interface EditorOrigin {
  /** The transaction's whole amount, unsigned: the save's `expectedAmountMinor`. */
  amountMinor: number;
  /** The transaction's own category: the remainder's. `null` while it has none. */
  remainderCategoryId: string | null;
  /** The stored extra parts. */
  parts: readonly PartAmount[];
  /** The remainder's comment and mark. On an unsplit transaction the whole transaction's pin or one-off flag (AC48). */
  remainderPiece?: StoredPiece;
  /** The extra parts' comments and marks, by category. A part not listed carries none. */
  pieces?: Readonly<Record<string, StoredPiece>>;
}

/**
 * A part removed with „×” that had a stored comment, with the answer to sheet CZ8 (step 3.3, spec §7 `removed`).
 * `part` is the part's category when edit mode opened (the row's `from`); `seenUpdatedAt` is the comment's `updated_at`
 * as the editor saw it, the stored string untouched, so a `delete` of a comment another member changed meanwhile is
 * folded instead of lost.
 */
export interface RemovedPart {
  part: string;
  comment: "append" | "delete";
  seenUpdatedAt: string;
}

/** What the member has made of it. */
export interface EditorState {
  remainderCategoryId: string | null;
  /** The remainder's comment and budget place; absent = as stored. */
  remainder?: Partial<PieceDraft>;
  rows: readonly EditorRow[];
  /** Parts removed with „×” that had a stored comment, with their CZ8 answers. A part without one is simply not a row. */
  removed?: readonly RemovedPart[];
  /**
   * The text of a removed part to add to the whole comment when CZ8's answer was „Dopisz” and the comment the member saw
   * is not the stored one (typed in this edit, or the part had no stored comment). `part` is the removed row's category;
   * the part is gone after the save, so `save_czesci` appends the text (§6 step 6).
   */
  appended?: readonly { part: string; body: string }[];
}

/**
 * What decides whether a piece can be in the budget (display only; `guard_budget_piece`, migration
 * 20261030190000, is the law and a mismatch surfaces as a refused save, never as a wrong mark).
 */
export interface BudgetContext {
  /** The transaction's calendar year. */
  year: number;
  /** Whether that year has a plan: without one a pin may still go to another year's item, a one-off may not (BU015). */
  hasPlan: boolean;
  /** The transaction is outside every total: excluded by hand, or one side of a pair (BU014). */
  outsideTotals: boolean;
  /** The year's plan: the side of each category (`przychody`, `wydatki`, `poza_planem`, …). Empty without a plan. */
  sides: Readonly<Record<string, string>>;
  /** Every category the editor knows. */
  categories: Readonly<Record<string, { isOwnTransfer: boolean; countsInTotals: boolean }>>;
}

/** Why a piece cannot be in the budget; the words are the UI's (`pieceRefusal`: BU013, BU014, BU016/BU017). */
export type PieceBlock = "no_category" | "outside_totals" | "outside_plan";

/** `guard_budget_piece` for a piece whose category is `categoryId`, minus the checks that need the item (BU018, BU019). */
export function pieceBlock(categoryId: string | null, budget: BudgetContext): PieceBlock | null {
  if (categoryId === null) return "no_category";
  const category = budget.categories[categoryId];
  if (budget.outsideTotals || category === undefined || category.isOwnTransfer || !category.countsInTotals) {
    return "outside_totals";
  }
  if (budget.hasPlan) {
    const side = budget.sides[categoryId];
    if (side === undefined || side === "poza_planem") return "outside_plan";
  }
  return null;
}

const NO_PIECE: StoredPiece = { comment: null, place: "line", itemId: null };

/** One piece, evaluated: what it was, what it is, and what of that is to be saved. */
export interface PieceEvaluation {
  /** The comment as it will be stored (trimmed). */
  comment: string;
  /** The comment's length after trimming, for the n/500 counter. */
  commentLength: number;
  commentTooLong: boolean;
  /** The comment differs from the stored one. */
  commentChanged: boolean;
  /** The place in effect: the member's choice, or the stored one while the piece cannot be in the budget. */
  place: BudgetPlace;
  itemId: string | null;
  /** The place differs from the stored one. */
  placeChanged: boolean;
  /** `pin` chosen with no item (AC31). */
  pinMissing: boolean;
  /** Why the piece cannot be in the budget (AC27); `null` when it can, or when the editor was given no budget. */
  block: PieceBlock | null;
}

function evaluatePiece(
  stored: StoredPiece,
  draft: Partial<PieceDraft>,
  categoryId: string | null,
  /** The piece's category when edit mode opened; `null` for a row added since. */
  originCategoryId: string | null,
  budget: BudgetContext | undefined,
): PieceEvaluation {
  const comment = trimPartComment(draft.comment ?? stored.comment?.body ?? "");
  const length = partCommentLength(comment);
  const block = budget === undefined ? null : pieceBlock(categoryId, budget);
  // A piece that cannot be in the budget offers no choice. A mark it already carried before the edit stays shown as
  // stored (/pm-cpo, 2026-11-09). But when the block comes from a category chosen in this edit, the mark is dropped by
  // the database at Zapisz (M3), so none is shown: the editor shows what Zapisz will store.
  const chosen = block === null && budget !== undefined;
  const blockedByThisEdit = block !== null && categoryId !== originCategoryId;
  const place = chosen ? (draft.place ?? stored.place) : blockedByThisEdit ? "line" : stored.place;
  const itemId = chosen
    ? (draft.itemId ?? (stored.place === "pin" ? stored.itemId : null))
    : blockedByThisEdit
      ? null
      : stored.itemId;
  const placeChanged = chosen && (place !== stored.place || (place === "pin" && itemId !== stored.itemId));
  return {
    comment,
    commentLength: length,
    commentTooLong: length > PART_COMMENT_LIMIT,
    commentChanged: comment !== (stored.comment?.body ?? ""),
    place,
    itemId: place === "pin" ? itemId : null,
    placeChanged,
    pinMissing: chosen && place === "pin" && itemId === null,
    block,
  };
}

export interface EditorEvaluation {
  /** One per row, in the order of `EditorState.rows`. */
  entries: PartEntry[];
  /** The transaction's amount minus the amounts that read as amounts; 0 or negative means no remainder (AC29). */
  remainderMinor: number;
  /** One per row: what that row may be at most, the others held (AC32). Never below 0. */
  maxMinor: number[];
  /** An amount, a category or a row differs from the state when edit mode opened. */
  structureChanged: boolean;
  /** The remainder's comment and place. */
  remainderPiece: PieceEvaluation;
  /** One per row, in the order of `EditorState.rows`. */
  pieces: PieceEvaluation[];
  /** How many parts' comments (the remainder's included) differ from the stored ones: `part_comments` of `flow_ended`. */
  commentsChanged: number;
  /** Anything differs from the state when edit mode opened (AC28). */
  changed: boolean;
  /** „Zapisz” is on: something changed and every entry is valid (AC28–AC31). */
  canSave: boolean;
}

export function evaluateCzesci(state: EditorState, origin: EditorOrigin, budget?: BudgetContext): EditorEvaluation {
  const { entries, remainderMinor, maxMinor } = evaluateSplit(
    { amountMinor: origin.amountMinor, remainderCategoryId: state.remainderCategoryId, parts: state.rows },
    { remainderCategoryId: origin.remainderCategoryId, parts: origin.parts },
  );
  const stored = new Map(origin.parts.map((part) => [part.categoryId, part.amountMinor]));
  const structureChanged =
    (state.removed?.length ?? 0) > 0 ||
    state.remainderCategoryId !== origin.remainderCategoryId ||
    state.rows.length !== origin.parts.length ||
    state.rows.some((row, index) => {
      const entry = entries[index];
      return (
        row.from === null ||
        row.from !== row.categoryId ||
        entry === undefined ||
        entry.kind !== "amount" ||
        stored.get(row.from) !== entry.minor
      );
    });

  // A row's comment and budget place are compared with those of its `from`: they follow the row when its category
  // changes (§4.2 "Row identity"). An added row has none.
  const remainderPiece = evaluatePiece(
    origin.remainderPiece ?? NO_PIECE,
    state.remainder ?? {},
    state.remainderCategoryId,
    origin.remainderCategoryId,
    budget,
  );
  const pieces = state.rows.map((row) =>
    evaluatePiece(
      row.from === null ? NO_PIECE : (origin.pieces?.[row.from] ?? NO_PIECE),
      row,
      row.categoryId,
      row.from,
      budget,
    ),
  );
  // With no extra part the remainder is the whole transaction and its line is not offered (CZ7); its place can change
  // nowhere, and a place would be dropped by the database after such a save.
  const remainderPlaceChanged = state.rows.length > 0 && remainderPiece.placeChanged;
  const all = [remainderPiece, ...pieces];
  // A stored part comment deleted with „×” → „Usuń komentarz” is a changed part comment of that save.
  const deletedComments = (state.removed ?? []).filter((entry) => entry.comment === "delete").length;
  const commentsChanged = all.filter((piece) => piece.commentChanged).length + deletedComments;
  // A text kept with CZ8 „Dopisz” (typed in this edit, so on no row any more) is a change too: it is saved, and leaving
  // without saving would lose it (§4.3).
  const appendedText = (state.appended ?? []).length > 0;
  const pieceChanged =
    commentsChanged > 0 || appendedText || remainderPlaceChanged || pieces.some((piece) => piece.placeChanged);
  const changed = structureChanged || pieceChanged;
  // CZ7 (§4.2): on a transaction that is not split yet, Zapisz needs at least one extra part; the remainder's category
  // alone is a recategorisation, which the category drawer does, not this editor.
  const splitsNothing = origin.parts.length === 0 && state.rows.length === 0;
  const canSave =
    changed &&
    !splitsNothing &&
    state.remainderCategoryId !== null &&
    remainderMinor > 0 &&
    entries.every((entry) => entry.kind === "amount") &&
    all.every((piece) => !piece.commentTooLong) &&
    !pieces.some((piece) => piece.pinMissing) &&
    !(state.rows.length > 0 && remainderPiece.pinMissing);
  return {
    entries,
    remainderMinor,
    maxMinor,
    structureChanged,
    remainderPiece,
    pieces,
    commentsChanged,
    changed,
    canSave,
  };
}

/** `structure` of the save (spec §7): present only when amounts, categories or rows changed. */
export interface SaveStructure {
  expectedAmountMinor: number;
  remainderCategoryId: string;
  parts: { categoryId: string; from: string | null; amountMinor: number }[];
}

/** `p_save` of `public.save_czesci`: exactly its key sets (migration 20261109200400, §7). */
export interface CzesciSave {
  structure: SaveStructure | null;
  comments: { part: string | null; body: string }[];
  budget: { part: string | null; place: BudgetPlace; itemId: string | null }[];
  removed: { part: string; comment: "append" | "delete"; seenUpdatedAt: string }[];
}

/**
 * The payload of an enabled „Zapisz”, or `null` when the state cannot be saved (`canSave` is off). Only what changed
 * goes (spec §4.4): the structure if any amount, category or row changed, and a comment or a budget place only for the
 * piece where it changed. `comments[].part` and `budget[].part` name the category after this save, `null` the
 * remainder. Every uuid goes through as it was given.
 */
export function buildCzesciSave(state: EditorState, origin: EditorOrigin, budget?: BudgetContext): CzesciSave | null {
  const evaluation = evaluateCzesci(state, origin, budget);
  if (!evaluation.canSave || state.remainderCategoryId === null) return null;
  const structure: SaveStructure | null = evaluation.structureChanged
    ? {
        expectedAmountMinor: origin.amountMinor,
        remainderCategoryId: state.remainderCategoryId,
        parts: state.rows.map((row, index) => {
          const entry = evaluation.entries[index];
          return {
            categoryId: row.categoryId,
            from: row.from,
            amountMinor: entry?.kind === "amount" ? entry.minor : 0,
          };
        }),
      }
    : null;

  const comments: CzesciSave["comments"] = [];
  const places: CzesciSave["budget"] = [];
  const pieceEntries = (part: string | null, piece: PieceEvaluation, withPlace: boolean) => {
    if (piece.commentChanged) comments.push({ part, body: piece.comment });
    if (withPlace && piece.placeChanged) {
      places.push({ part, place: piece.place, itemId: piece.place === "pin" ? piece.itemId : null });
    }
  };
  pieceEntries(null, evaluation.remainderPiece, state.rows.length > 0);
  state.rows.forEach((row, index) => {
    const piece = evaluation.pieces[index];
    if (piece !== undefined) pieceEntries(row.categoryId, piece, true);
  });
  const removed: CzesciSave["removed"] = (state.removed ?? []).map((entry) => ({
    part: entry.part,
    comment: entry.comment,
    seenUpdatedAt: entry.seenUpdatedAt,
  }));
  for (const entry of state.appended ?? []) comments.push({ part: entry.part, body: trimPartComment(entry.body) });
  return { structure, comments, budget: places, removed };
}

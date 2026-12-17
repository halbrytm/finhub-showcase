"use server";

import { purgeClientCache } from "@/lib/cache/purge";
import { requireMember } from "@/lib/auth/session";
import { performBreakPair, performLinkPair, type PairOutcome } from "@/lib/pairs/write";
import { performReadComment } from "@/lib/comments/current";
import { performMarkSeen, performUndoSeen, type MarkSeenOutcome, type UndoSeenOutcome } from "@/lib/seen/swipe";
import { performDeleteComment, performSaveComment } from "@/lib/comments/save";
import type { CommentOutcome } from "@/lib/comments/view";
import { performDeleteCash, performEditCash } from "@/lib/transakcje/cash";
import { performAddCashWithComment } from "@/lib/transakcje/cash-comment";
import { performRenameCash } from "@/lib/transakcje/cash-rename";
import { performSetExcluded } from "@/lib/transakcje/exclude";
import {
  CASH_GONE,
  type CashOutcome,
  type ExcludeOutcome,
  type PickOutcome,
  type RenameOutcome,
  type UndoOutcome,
  UNDO_AFTER_SPLIT,
} from "@/lib/transakcje/outcome";
import {
  performBulkPick,
  performMarkOwnTransfer,
  performPick,
  performUndo,
} from "@/lib/transakcje/pick";

// The writes of the category drawers (spec §4.4, §4.5): a pick, a bulk pick, "Oznacz jako przelew
// własny", and Cofnij, which undoes any of them (one prior state, whatever the action changed).
// Server Actions, not route handlers: Next runs them one at a time, so a pick and the undo that follows
// it cannot overtake each other, and the page re-renders in the same round trip (`refresh`). The
// reads — a page of rows, the drawer's data — are GET route handlers beside this file, so they
// never wait behind a write (see `transaction-list.tsx`).
//
// An action is a public POST endpoint, reachable without the screen: each one checks the session
// itself, as a route handler does, and `requireMember` redirects a caller who is signed out or
// not a member. What the pick may then write is decided by the database, not by anything here —
// among it, nothing about a month being closed: a closed month is edited like any other (soft close).
//
// The cash sheet's three writes (spec §4.6) are at the end. They take `unknown`, not the form's type:
// what arrives is whatever the caller posted, and `performAddCash` and its two siblings read it as
// untrusted and validate it again (AC30).

export async function pickCategory(input: {
  transactionId: string;
  categoryId: string;
  remember: boolean;
}): Promise<PickOutcome> {
  await requireMember();
  const outcome = await performPick(input);
  // The counters and the by-category groups are server-rendered; a failed pick changed nothing.
  if (outcome.ok) purgeClientCache();
  return outcome;
}

export async function undoPick(prior: unknown): Promise<UndoOutcome> {
  await requireMember();
  const outcome = await performUndo(prior);
  // A refused undo changed nothing, but its reason is that a row is split now: the page must stop
  // showing it as the pick left it.
  if (outcome.ok || outcome.error === UNDO_AFTER_SPLIT) purgeClientCache();
  return outcome;
}

export async function pickCategoryBulk(input: {
  transactionIds: string[];
  categoryId: string;
  remember: boolean;
}): Promise<PickOutcome> {
  await requireMember();
  const outcome = await performBulkPick(input);
  if (outcome.ok) purgeClientCache();
  return outcome;
}

export async function markOwnTransfer(input: { transactionIds: string[] }): Promise<PickOutcome> {
  await requireMember();
  const outcome = await performMarkOwnTransfer(input);
  if (outcome.ok) purgeClientCache();
  return outcome;
}

/** Adds a cash entry (§4.6, AC29): `{amount, direction, date, categoryId, note}`, all text, and an
 * optional `comment`, saved as the entry's comment (#143, G2). */
export async function addCashEntry(input: unknown): Promise<CashOutcome> {
  await requireMember();
  const outcome = await performAddCashWithComment(input);
  // The month's totals, the list and the by-category groups are server-rendered. An entry saved
  // without its comment is saved all the same.
  if (outcome.ok || outcome.savedWithoutComment) purgeClientCache();
  return outcome;
}

/** Edits a cash entry: the same fields plus `id`. */
export async function editCashEntry(input: unknown): Promise<CashOutcome> {
  await requireMember();
  const outcome = await performEditCash(input);
  // An entry that is gone was deleted by the other member: the page must stop showing it too.
  if (outcome.ok || outcome.error === CASH_GONE) purgeClientCache();
  return outcome;
}

/** Renames a cash entry from its details screen: `{id, name}` (#143, G1). The details, the lists and
 * Home draw the name the server renders. */
export async function renameCashEntry(input: unknown): Promise<RenameOutcome> {
  await requireMember();
  const outcome = await performRenameCash(input);
  if (outcome.ok || outcome.error === CASH_GONE) purgeClientCache();
  return outcome;
}

/** Deletes a cash entry: `{id}`. The sheet asks for confirmation first; the server does not. */
export async function deleteCashEntry(input: unknown): Promise<CashOutcome> {
  await requireMember();
  const outcome = await performDeleteCash(input);
  if (outcome.ok || outcome.error === CASH_GONE) purgeClientCache();
  return outcome;
}

/** Saves a comment: `{transactionId, body, expectedUpdatedAt}`; empty text deletes it (AC18). A comment
 * changes no total, but it shows on Transakcje rows and in the details, so a saved one drops the cached
 * screens (#116); the screen still draws the outcome itself (`provider.tsx`). */
export async function saveComment(input: unknown): Promise<CommentOutcome> {
  await requireMember();
  const outcome = await performSaveComment(input);
  if (outcome.ok) purgeClientCache();
  return outcome;
}

/** Reads the comment a transaction has now: `{transactionId}` (#180 S3). The screen asks after a save
 * was refused because the comment changed, and draws the answer as it draws a saved comment. */
export async function readComment(input: unknown): Promise<CommentOutcome> {
  await requireMember();
  return performReadComment(input);
}

/** Deletes the comment of a transaction: `{transactionId}`. */
export async function deleteComment(input: unknown): Promise<CommentOutcome> {
  await requireMember();
  const outcome = await performDeleteComment(input);
  if (outcome.ok) purgeClientCache();
  return outcome;
}

/** Turns "Ignoruj w rozliczeniach" on or off for a transaction: `{transactionId, excluded}` (job 2,
 * AC25). Every total, day net and Miesiąc figure changes with it, so the whole app's cached
 * screens are dropped as well as the one that sent it. */
export async function setExcluded(input: unknown): Promise<ExcludeOutcome> {
  await requireMember();
  const outcome = await performSetExcluded(input);
  if (outcome.ok) {
    purgeClientCache();
  }
  return outcome;
}

/** „Rozłącz" on a paired row: `{transactionId}` (sosna spec AC32, S16). Every total changes with it,
 * so the whole app's cached screens are dropped as well as the one that sent it. */
export async function breakPair(input: unknown): Promise<PairOutcome> {
  await requireMember();
  const outcome = await performBreakPair(input);
  if (outcome.ok) {
    purgeClientCache();
  }
  return outcome;
}

/** „Połącz" and „Cofnij" of a break: `{transactionId, otherId}` (sosna spec AC33, S16). */
export async function linkPair(input: unknown): Promise<PairOutcome> {
  await requireMember();
  const outcome = await performLinkPair(input);
  if (outcome.ok) {
    purgeClientCache();
  }
  return outcome;
}

/** „Widziane" by a right swipe: `{transactionId}`. Marks the row seen for the signed-in member only and
 * answers with the token Cofnij needs (`null` when the member had a mark already). Refreshed so the
 * counters that count „new" rows follow. */
export async function markSeen(input: unknown): Promise<MarkSeenOutcome> {
  await requireMember();
  const outcome = await performMarkSeen(input);
  if (outcome.ok) purgeClientCache();
  return outcome;
}

/** Cofnij of a swipe: `{transactionId, token}`. Takes back only the mark that swipe made. */
export async function undoSeen(input: unknown): Promise<UndoSeenOutcome> {
  await requireMember();
  const outcome = await performUndoSeen(input);
  if (outcome.ok) purgeClientCache();
  return outcome;
}

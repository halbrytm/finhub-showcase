import { deleteComment, readComment, saveComment } from "@/app/(app)/transakcje/actions";
import {
  COMMENT_CHANGED,
  COMMENT_MAX,
  commentLength,
  type CommentOutcome,
  type CommentView,
} from "@/lib/comments/view";
import { SAVE_FAILED } from "@/lib/transakcje/outcome";

// How the client saves a comment (job 2, spec §4.3, AC18, AC20) — one copy for the comment drawer
// and for the card edited in place on the details screen (smooth-fixes spec §4.4). It holds what
// both used to decide on their own: that a rejected call (the network, a thrown action) is the
// ordinary "could not save" outcome, how long the text counts, and which call saves and which
// deletes. The rules themselves stay where they were: the trim, the 2000-character limit and the
// "empty text deletes" are the database's (`save_comment`), reached through `lib/comments/save.ts`.

/** Runs one of the comment calls; a call that throws is the same outcome as one that failed. */
export async function settleComment(action: () => Promise<CommentOutcome>): Promise<CommentOutcome> {
  try {
    return await action();
  } catch {
    return { ok: false, error: SAVE_FAILED };
  }
}

/** Saves the text as the transaction's comment; empty text deletes it (AC18). */
export function saveCommentText(
  transactionId: string,
  text: string,
  expectedUpdatedAt: string | null,
): Promise<CommentOutcome> {
  return settleComment(() => saveComment({ transactionId, body: text, expectedUpdatedAt }));
}

/** What a refused save leaves to do (#180 S3): when the refusal is "the comment changed", the comment
 * the transaction has now, `null` for none, to be drawn as a saved one is; `undefined` when there is
 * nothing to bring (another failure, or the read failed: the refusal then stands as it was). */
export async function storedAfterRefusal(
  transactionId: string,
  outcome: CommentOutcome,
): Promise<CommentView | null | undefined> {
  if (outcome.ok || outcome.error !== COMMENT_CHANGED) return undefined;
  const stored = await settleComment(() => readComment({ transactionId }));
  return stored.ok ? stored.comment : undefined;
}

/** Deletes the transaction's comment. */
export function deleteCommentOf(transactionId: string): Promise<CommentOutcome> {
  return settleComment(() => deleteComment({ transactionId }));
}

/** What the text counts and whether it is over the limit; nothing is sent over it (AC20). */
export function checkComment(text: string): { length: number; tooLong: boolean } {
  const length = commentLength(text);
  return { length, tooLong: length > COMMENT_MAX };
}

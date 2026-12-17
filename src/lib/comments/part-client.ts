import { savePartComment } from "@/app/(app)/transakcje/part-comment-actions";
import { settleComment } from "@/components/comment-drawer/submit";
import { PART_COMMENT_MAX, commentLength, type CommentOutcome } from "./view";

// How the client saves a part comment (CZĘŚCI spec 2026-11-09 §4.1, AC9–AC11): the whole comment's way
// (`components/comment-drawer/submit.ts`), at 500 characters. The rules themselves — the trim, the 500 check, empty
// text deletes — are the database's (`save_part_comment`), reached through `lib/comments/part.ts`.

/** Saves the text as the part's comment; empty text deletes it (AC10). `part` is the category, `null` for the remainder. */
export function savePartCommentText(
  transactionId: string,
  part: string | null,
  text: string,
  expectedUpdatedAt: string | null,
): Promise<CommentOutcome> {
  return settleComment(() => savePartComment({ transactionId, part, body: text, expectedUpdatedAt }));
}

/** What the text counts and whether it is over the limit; nothing is sent over it (AC11). */
export function checkPartComment(text: string): { length: number; tooLong: boolean } {
  const length = commentLength(text);
  return { length, tooLong: length > PART_COMMENT_MAX };
}

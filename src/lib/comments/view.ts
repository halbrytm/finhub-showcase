// What a row and the comment drawer know about a comment (job 2, spec §4.2, §4.3). Types and pure
// helpers only, nothing that reads a session: the drawer (a client component) imports this, and
// `read.ts` and `save.ts`, which run on the server, must not be pulled into the browser with it.

/** A transaction's comment as drawn, plus its exact version for editing. */
export interface CommentView {
  body: string;
  /** "Ty" for the caller, the other member's `display_name`, or "Druga osoba" (spec §6.3). */
  author: string;
  /** `28 wrz, 19:42`, Warsaw time of the last edit. */
  stamp: string;
  /** Exact database `updated_at`, kept intact for the save's version check (#180 S3). */
  updatedAt: string;
}

/** The most a whole-transaction comment may hold, counted after trimming (`transaction_comments.body`: 500 by AC20, 2000 since CZĘŚCI §4.7, AC66). */
export const COMMENT_MAX = 2000;

/** The most a part comment may hold, counted after trimming (`transaction_part_comments.body`, CZĘŚCI spec 2026-11-09 §6, AC11). */
export const PART_COMMENT_MAX = 500;

export const COMMENT_TOO_LONG = `Komentarz może mieć najwyżej ${COMMENT_MAX} znaków`;
export const COMMENT_CHANGED = "Ktoś zmienił ten komentarz — zamknij i otwórz ponownie";

/** The author the caller sees on their own comment. */
export const SELF_AUTHOR = "Ty";
/** The author shown when the other member has no `member_profiles` row (spec §6.3). */
export const OTHER_AUTHOR = "Druga osoba";

export type CommentOutcome =
  | {
      ok: true;
      /** The saved comment; `null` when the call left the transaction with none (AC18). */
      comment: CommentView | null;
    }
  | { ok: false; error: string };

// The database trims exactly these four characters before it counts and stores (migration
// 20261002120000, `save_comment`), so the count here trims the same ones.
const TRIM = /^[ \t\r\n]+|[ \t\r\n]+$/g;

export function trimComment(text: string): string {
  return text.replace(TRIM, "");
}

/** Characters as Postgres's `char_length` counts them: code points, not UTF-16 units. */
export function commentLength(text: string): number {
  return Array.from(trimComment(text)).length;
}

/** The first line of a comment, which is all a row shows (AC17). */
export function firstLine(body: string): string {
  return body.split(/\r\n|\r|\n/, 1)[0] ?? "";
}

import { createClient } from "@/lib/supabase/server";
import { commentStamp } from "./read";
import { COMMENT_CHANGED, SELF_AUTHOR, type CommentOutcome } from "./view";
import { SAVE_FAILED } from "@/lib/transakcje/outcome";

// The write of a part comment in the details' CZĘŚCI card (CZĘŚCI spec 2026-11-09 §7, AC9–AC12, AC79), as the
// Server Action in `transakcje/part-comment-actions.ts` runs it. It is `public.save_part_comment`, under the
// signed-in member's own session: the database trims, deletes on empty text, answers FH013 to a stale version,
// appends the text to the whole comment when the part has vanished (AC79) and clears "new" for the caller. Nothing
// here trims, counts or decides any of that.
//
// A part comment cannot be written any other way (§6: the table grants select only). Not held by the month lock.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const failed = (): CommentOutcome => ({ ok: false, error: SAVE_FAILED });

function field(value: unknown, key: string): unknown {
  return (value as Record<string, unknown> | null)?.[key];
}

/** What `save_part_comment` returns: the `transaction_part_comments` row, or NULL. */
interface SavedPartRow {
  body: string | null;
  updated_at: string | null;
}

/**
 * `{transactionId, part, body, expectedUpdatedAt}`: `part` is the part's category, `null` for the remainder.
 * `ok` with `comment: null` means no part comment is left on that part: it was deleted by empty text, or its
 * part had vanished and the text went to the whole comment (AC79). The screen draws what is stored either way.
 * A 23514 (a part comment over 500, a client bug: AC11 keeps it from being sent) is the save-failed text (§8).
 */
export async function performSavePartComment(input: unknown): Promise<CommentOutcome> {
  const transactionId = field(input, "transactionId");
  const part = field(input, "part");
  const body = field(input, "body");
  const expectedUpdatedAt = field(input, "expectedUpdatedAt");
  if (typeof transactionId !== "string" || !UUID.test(transactionId) || typeof body !== "string") return failed();
  // `null` names the remainder; a missing `part` is not the remainder.
  if (part !== null && (typeof part !== "string" || !UUID.test(part))) return failed();
  if (expectedUpdatedAt !== null && (typeof expectedUpdatedAt !== "string"
      || !Number.isFinite(Date.parse(expectedUpdatedAt)))) return failed();

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("save_part_comment", {
    p_transaction_id: transactionId,
    p_part: part,
    p_body: body,
    p_expected_updated_at: expectedUpdatedAt,
  });
  if (error) {
    if (error.code === "FH013") return { ok: false, error: COMMENT_CHANGED };
    // Only a code is logged: an error's message can quote the comment.
    console.error("save_part_comment failed", error.code ?? "no code");
    return failed();
  }
  const row = data as SavedPartRow | null;
  if (row === null || row.body === null || row.body === undefined || row.updated_at === null) {
    return { ok: true, comment: null };
  }
  // The caller is the author of what they just saved.
  return {
    ok: true,
    comment: { body: row.body, author: SELF_AUTHOR, stamp: commentStamp(row.updated_at), updatedAt: row.updated_at },
  };
}

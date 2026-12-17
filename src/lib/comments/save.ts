import { createClient } from "@/lib/supabase/server";
import { commentStamp } from "./read";
import { COMMENT_CHANGED, COMMENT_TOO_LONG, SELF_AUTHOR, type CommentOutcome } from "./view";
import { SAVE_FAILED } from "@/lib/transakcje/outcome";

// The writes of the comment drawer (spec §4.3, AC17, AC18, AC20), as the Server Actions in
// `transakcje/actions.ts` run them. Everything is `save_comment` and `delete_comment`
// (migration 20261002120000), under the signed-in member's own session: RLS applies, the trigger
// that clears "new" for the caller runs, the activity log is written by its own trigger. Nothing
// here trims or counts; the database's 2000-character limit (23514) and unseen-version refusal
// (FH013, #180 S3) are answered in Polish.
//
// Not held by the month lock (S7): a comment in a closed month is saved like any other.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHECK_VIOLATION = "23514";

const failed = (): CommentOutcome => ({ ok: false, error: SAVE_FAILED });

// Only a code is logged: an error's message can quote the comment.
function logFailure(what: string, error: { code?: string }): void {
  console.error(`${what} failed`, error.code ?? "no code");
}

function field(value: unknown, key: string): unknown {
  return (value as Record<string, unknown> | null)?.[key];
}

interface SavedRow {
  body: string;
  updated_at: string;
}

export async function performSaveComment(input: unknown): Promise<CommentOutcome> {
  const transactionId = field(input, "transactionId");
  const body = field(input, "body");
  const expectedUpdatedAt = field(input, "expectedUpdatedAt");
  if (typeof transactionId !== "string" || !UUID.test(transactionId) || typeof body !== "string") {
    return failed();
  }
  if (expectedUpdatedAt !== null && (typeof expectedUpdatedAt !== "string"
      || !Number.isFinite(Date.parse(expectedUpdatedAt)))) return failed();

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("save_comment", {
    transaction_id: transactionId,
    body,
    p_expected_updated_at: expectedUpdatedAt,
  });
  if (error) {
    if (error.code === CHECK_VIOLATION) return { ok: false, error: COMMENT_TOO_LONG };
    if (error.code === "FH013") return { ok: false, error: COMMENT_CHANGED };
    logFailure("save_comment", error);
    return failed();
  }
  // `null`: the text was empty after trimming, so the call deleted the comment (AC18).
  const row = data as SavedRow | null;
  if (row === null || row.body === null || row.body === undefined) return { ok: true, comment: null };
  // The caller is the author of what they just saved.
  return {
    ok: true,
    comment: { body: row.body, author: SELF_AUTHOR, stamp: commentStamp(row.updated_at), updatedAt: row.updated_at },
  };
}

export async function performDeleteComment(input: unknown): Promise<CommentOutcome> {
  const transactionId = field(input, "transactionId");
  if (typeof transactionId !== "string" || !UUID.test(transactionId)) return failed();

  const supabase = await createClient();
  const { error } = await supabase.rpc("delete_comment", { transaction_id: transactionId });
  if (error) {
    logFailure("delete_comment", error);
    return failed();
  }
  return { ok: true, comment: null };
}

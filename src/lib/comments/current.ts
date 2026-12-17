import { createClient } from "@/lib/supabase/server";
import { commentsOf, type CommentRecord } from "./read";
import type { CommentOutcome } from "./view";
import { SAVE_FAILED } from "@/lib/transakcje/outcome";

// The comment a transaction has in the database right now, drawn for the caller (#180 S3, round 2).
// A save refused because the comment changed underneath (FH013) leaves the screen holding the old
// text and the old version; the screen asks for this and draws it the way it draws a saved comment
// (`rememberComment`), so that closing and opening again shows what is stored and a save from there
// is not refused. A read, through the signed-in member's own session: RLS applies, nothing is
// written. It is a separate call, not a field of the refused save, so the save's answer is unchanged.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function performReadComment(input: unknown): Promise<CommentOutcome> {
  const transactionId = (input as Record<string, unknown> | null)?.transactionId;
  if (typeof transactionId !== "string" || !UUID.test(transactionId)) return { ok: false, error: SAVE_FAILED };

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("transaction_comments")
    .select("body, updated_by, updated_at")
    .eq("transaction_id", transactionId)
    .maybeSingle();
  if (error) {
    // Only a code is logged: an error's message can quote the comment.
    console.error("read comment failed", error.code ?? "no code");
    return { ok: false, error: SAVE_FAILED };
  }
  // `null`: the comment is gone (the other member deleted it).
  const stored = data as CommentRecord | null;
  const found = await commentsOf(supabase, [{ id: transactionId, transaction_comments: stored }]);
  return { ok: true, comment: found[transactionId] ?? null };
}

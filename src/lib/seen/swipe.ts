import { createClient } from "@/lib/supabase/server";
import { SAVE_FAILED } from "@/lib/transakcje/outcome";

// „Widziane" by a right swipe on a row, and its Cofnij (card #230, frame HM4,
// `.ai/design/hm4-swipe-seen.md`). The mark is the one opening a transaction's details leaves
// (`clear-on-open.ts`): one `transaction_cleared` row for the signed-in member, through the member's own
// session and `transaction_cleared_insert_own`, the ignore-duplicates form. The rule for „new" stays
// `_shared/seen/rule.ts`; nothing here decides it.
//
// The insert asks for the row back. PostgREST returns only a row that was actually inserted, so `token`
// is the `cleared_at` of the mark THIS swipe made, or `null` when the member already had a mark (cleared
// in another tab, say) and the swipe added none: then there is nothing for Cofnij to take back, and it
// must not take back a mark that is not this swipe's. The token stays a string: it is handed back to
// `undo_seen_mark` unparsed, so that microseconds are not lost through a JavaScript Date.
//
// Cofnij is `public.undo_seen_mark(p_transaction_id, p_cleared_at)` (migration 20261106100000): it deletes
// the caller's mark on that transaction with exactly that `cleared_at`, and the delete policy allows it
// for marks under a minute old only. Both are untrusted input here, like every Server Action's.
//
// A failure is reported to the caller, who draws it (the toast); only an error's code is logged, since a
// message can quote a row.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// What PostgREST returns for a timestamptz, e.g. 2026-11-06T10:00:00.123456+00:00.
const INSTANT = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}(:?\d{2})?)$/;

export type MarkSeenOutcome = { ok: true; token: string | null } | { ok: false; error: string };
export type UndoSeenOutcome = { ok: true } | { ok: false; error: string };

function field(value: unknown, key: string): string {
  const found = (value as Record<string, unknown> | null)?.[key];
  return typeof found === "string" ? found : "";
}

/** Marks a transaction seen for the signed-in member: `{transactionId}`. */
export async function performMarkSeen(input: unknown): Promise<MarkSeenOutcome> {
  const transactionId = field(input, "transactionId");
  if (!UUID.test(transactionId)) return { ok: false, error: SAVE_FAILED };
  try {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("transaction_cleared")
      .upsert(
        { transaction_id: transactionId },
        { onConflict: "user_id,transaction_id", ignoreDuplicates: true },
      )
      .select("cleared_at");
    if (error) {
      console.error("transaction_cleared on swipe failed", error.code ?? "no code");
      return { ok: false, error: SAVE_FAILED };
    }
    const added = (data as { cleared_at?: unknown }[] | null)?.[0]?.cleared_at;
    return { ok: true, token: typeof added === "string" ? added : null };
  } catch {
    console.error("transaction_cleared on swipe failed", "threw");
    return { ok: false, error: SAVE_FAILED };
  }
}

/** Takes back the mark one swipe made: `{transactionId, token}`, the token `performMarkSeen` returned. */
export async function performUndoSeen(input: unknown): Promise<UndoSeenOutcome> {
  const transactionId = field(input, "transactionId");
  const token = field(input, "token");
  if (!UUID.test(transactionId) || !INSTANT.test(token)) return { ok: false, error: SAVE_FAILED };
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("undo_seen_mark", {
      p_transaction_id: transactionId,
      p_cleared_at: token,
    });
    if (error) {
      console.error("undo of a seen swipe failed", error.code ?? "no code");
      return { ok: false, error: SAVE_FAILED };
    }
    // false: no such mark any more (already undone elsewhere): the row is new again either way, so this is the
    // undo the member asked for, not an error (brief: „no error shown”). „Older than the minute the policy allows”
    // also reads false, but the toast that offers Cofnij lasts 4 s.
    void data;
    return { ok: true };
  } catch {
    console.error("undo of a seen swipe failed", "threw");
    return { ok: false, error: SAVE_FAILED };
  }
}

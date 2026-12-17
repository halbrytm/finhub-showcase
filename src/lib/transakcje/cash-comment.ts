import { performSaveComment } from "@/lib/comments/save";
import { COMMENT_MAX, COMMENT_TOO_LONG, commentLength } from "@/lib/comments/view";
import { performAddCash, performDeleteCash } from "./cash";
import { CASH_SAVED_WITHOUT_COMMENT, type CashOutcome } from "./outcome";

// A new cash entry with the add form's optional Komentarz (#143, G2), as the `addCashEntry` Server
// Action runs it. The comment is saved through the comment's own write path — `performSaveComment`,
// `save_comment`, the one the details screen and the comment drawer use — so it is the same comment,
// with its author and time, logged by its own trigger. It is saved in the same action call, right
// after the entry is inserted: the new id never travels to the browser and back, and the member cannot
// leave between the two writes. The entry itself is `performAddCash`'s, unchanged.
//
// The comment's limit is checked before anything is written, so a comment that is too long is named
// under its field and nothing is saved. A comment that fails after the insert — the database or the
// connection, nothing the member typed — removes the entry again, so the request writes nothing, as
// every other refusal of the form does, and the same form can be saved again. Only when that removal
// fails too — the member's access lost meanwhile, the connection gone — is the entry left without its
// comment, and the outcome says exactly that (`savedWithoutComment`): neither a success, because the
// comment the member typed is not saved, nor a plain failure, because a second save would add the entry
// twice.
//
// Not one database transaction: the insert is PostgREST's and the comment is `save_comment`, two
// requests. Making them one would take a new SQL function that does both — a migration.

function text(value: unknown, key: string): string {
  const field = (value as Record<string, unknown> | null)?.[key];
  return typeof field === "string" ? field : "";
}

export async function performAddCashWithComment(input: unknown): Promise<CashOutcome> {
  const comment = text(input, "comment");
  if (commentLength(comment) > COMMENT_MAX) {
    return { ok: false, fields: { comment: COMMENT_TOO_LONG }, error: null };
  }

  const added = await performAddCash(input);
  // Blank after the database's own trim: no comment, as an empty comment is none (job 2 AC18).
  if (!added.ok || added.patch === null || commentLength(comment) === 0) return added;

  const id = added.patch.transactionId;
  const saved = await performSaveComment({ transactionId: id, body: comment, expectedUpdatedAt: null });
  if (saved.ok) return added;

  const removed = await performDeleteCash({ id });
  if (!removed.ok) {
    console.error("remove cash after its comment failed");
    return { ok: false, savedWithoutComment: true, patch: added.patch, fields: {}, error: CASH_SAVED_WITHOUT_COMMENT };
  }
  return { ok: false, fields: {}, error: saved.error };
}

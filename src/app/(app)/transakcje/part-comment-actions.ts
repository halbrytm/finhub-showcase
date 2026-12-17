"use server";

import { purgeClientCache } from "@/lib/cache/purge";
import { requireMember } from "@/lib/auth/session";
import { performSavePartComment } from "@/lib/comments/part";
import { COMMENT_CHANGED, type CommentOutcome } from "@/lib/comments/view";

// The part comment of the details' CZĘŚCI card (CZĘŚCI spec 2026-11-09 §4.1, §7). A public POST endpoint: it checks
// the session itself, then `performSavePartComment` validates the input again as untrusted.
//
// Unlike the whole comment, a part comment is drawn from the server render (the row's marker, the panel), so the
// screen is drawn again after a save and after a refusal because the comment changed (AC12: the stored comment is
// shown), and the lists' cached renders are dropped with it, since search and a row listed under a category read
// part comments. A save that was refused for any other reason changes nothing and redraws nothing.

/** `{transactionId, part, body, expectedUpdatedAt}`; `part` is the category, `null` for the remainder; empty text deletes it (AC10). */
export async function savePartComment(input: unknown): Promise<CommentOutcome> {
  await requireMember();
  const outcome = await performSavePartComment(input);
  if (outcome.ok || outcome.error === COMMENT_CHANGED) {
    purgeClientCache();
  }
  return outcome;
}

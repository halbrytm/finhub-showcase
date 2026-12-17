"use server";

import { purgeClientCache } from "@/lib/cache/purge";
import { requireMember } from "@/lib/auth/session";
import { performClose, performUnlock } from "@/lib/month-lock/closing";
import type { CloseOutcome, UnlockOutcome } from "@/lib/month-lock/outcome";

// Closing a month and unlocking it (spec §4.7). Server Actions, as `transakcje/actions.ts`: an
// action is a public POST endpoint, reachable without the screen, so each one checks the session
// itself (`requireMember` redirects a caller who is signed out or not a member) and treats what it
// receives as untrusted. What a member may then write is decided by the database: the policies of
// `closed_months`, the trigger that refuses a month that is not over yet, and the lock on
// `transactions` that a row of that table turns on.
//
// Both refresh the page and drop the client cache (#116) on success, so that the padlock, the banner, the buttons and the lists all
// draw the month's new state in the same round trip. They also refresh on `ok` when the other
// member got there first, which is what the screen that sent the request was out of date about.

/** Closes a month: `{month: 'YYYY-MM', confirmed?: boolean}`. Without `confirmed`, a month with
 * something missing is not closed: the answer lists what is missing (AC34). */
export async function closeMonth(input: unknown): Promise<CloseOutcome> {
  await requireMember();
  const outcome = await performClose(input, new Date());
  if (outcome.ok) purgeClientCache();
  return outcome;
}

/** Unlocks a month: `{month: 'YYYY-MM'}`. The sheet asks for confirmation first; the server does
 * not (as the cash sheet's delete). */
export async function unlockMonth(input: unknown): Promise<UnlockOutcome> {
  await requireMember();
  const outcome = await performUnlock(input);
  if (outcome.ok) purgeClientCache();
  return outcome;
}

"use server";

import { purgeClientCache } from "@/lib/cache/purge";
import { requireMember } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import {
  performFlag,
  performFlagBulk,
  performPin,
  performPinBulk,
  performUnflag,
  performUnpin,
} from "@/lib/budget/pins";
import type { BulkPinOutcome, PinOutcome } from "@/lib/budget/pin-outcome";

// „Przypnij do pozycji” and „Jednorazowy” (E3, spec §4.5, §4.6, §7: server actions behind
// requireMember() for every edit). Each is a public POST endpoint: it checks the session itself, then
// hands the caller's own client to a perform* function that validates the input again as untrusted.
// A pin or a flag changes the budget screens' figures and nothing outside them (AC41), but the budget
// month and the planning grid are other routes' cached renders: the whole app's are dropped, as
// `budzet/actions.ts` does, and the screen that sent it is drawn again.

function after(outcome: { ok: boolean }): void {
  if (!outcome.ok) return;
  purgeClientCache();
}

/** `{transactionId, part, itemId}`: pins the piece, moving a pin from another item, clearing a flag. */
export async function pinPiece(input: unknown): Promise<PinOutcome> {
  await requireMember();
  const outcome = await performPin(await createClient(), input);
  after(outcome);
  return outcome;
}

/** `{transactionId, part}`: „Odepnij”. */
export async function unpinPiece(input: unknown): Promise<PinOutcome> {
  await requireMember();
  const outcome = await performUnpin(await createClient(), input);
  after(outcome);
  return outcome;
}

/** `{transactionId, part}`: „Jednorazowy” on. */
export async function flagPiece(input: unknown): Promise<PinOutcome> {
  await requireMember();
  const outcome = await performFlag(await createClient(), input);
  after(outcome);
  return outcome;
}

/** `{transactionId, part}`: „Jednorazowy” off, „Zdejmij”. */
export async function unflagPiece(input: unknown): Promise<PinOutcome> {
  await requireMember();
  const outcome = await performUnflag(await createClient(), input);
  after(outcome);
  return outcome;
}

/** `{transactionIds, itemId}`: the bulk drawer's „Pozycja” mode (AC31). */
export async function pinBulk(input: unknown): Promise<BulkPinOutcome> {
  await requireMember();
  const outcome = await performPinBulk(await createClient(), input);
  after(outcome);
  return outcome;
}

/** `{transactionIds}`: the bulk drawer's „Jednorazowe” mode. */
export async function flagBulk(input: unknown): Promise<BulkPinOutcome> {
  await requireMember();
  const outcome = await performFlagBulk(await createClient(), input);
  after(outcome);
  return outcome;
}

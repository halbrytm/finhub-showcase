"use server";

import { purgeClientCache } from "@/lib/cache/purge";
import { requireMember } from "@/lib/auth/session";
import { performApprovePlan, type ApproveOutcome } from "@/lib/budget/approve";
import { performSaveLineMonths, type LineOutcome } from "@/lib/budget/edit";
import { createClient } from "@/lib/supabase/server";

// The planning grid's own writes: approval (task E5, below), and (task E4; spec §4.9 „Fill along a row”, „Undo”): several
// months of one line in one transaction — a drag of a cell's handle (AC57b), and the undo and redo of
// any line edit, which put back the hand-edit flags too. Every other grid write is the budget's
// built action (`src/app/(app)/budzet/actions.ts`). A public POST endpoint: it checks the session
// itself, then hands the caller's own client to `performSaveLineMonths`, which validates the input
// again as untrusted.

/** Months of one line, each with its hand-edit flag. */
export async function saveLineMonths(input: {
  lineId: string;
  amounts?: { month: number; amountMinor: number; edited: boolean }[];
  refunds?: { month: number; refundMinor: number; refundEdited: boolean }[];
}): Promise<LineOutcome> {
  await requireMember();
  const outcome = await performSaveLineMonths(await createClient(), input);
  // Both the phone and planning route groups descend from the root layout (§4.9), as the budget's
  // other actions revalidate.
  if (outcome.ok) purgeClientCache();
  return outcome;
}

/** Approves a draft (task E5, frames W3/W3b): B2's `budget_approve` with the number of suggestions
 * the member confirmed would be discarded (AC7). Approval is final (AC6). */
export async function approvePlan(input: {
  planId: string;
  expectedDiscarded: number;
  confirmed: { id: string; name: string }[];
}): Promise<ApproveOutcome> {
  await requireMember();
  const outcome = await performApprovePlan(await createClient(), input);
  // An approval refused because the plan already is approved still changes what the screen shows.
  if (outcome.ok || outcome.reason === "already-approved") purgeClientCache();
  return outcome;
}

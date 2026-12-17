"use server";

import { purgeClientCache } from "@/lib/cache/purge";
import { requireMember } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { performCreatePlan, type CreatePlanOutcome } from "@/lib/budget/create";
import {
  performMoveDrobne,
  performSaveLineAmount,
  performSaveLineRefund,
  performSetLineRefunded,
  performSetLineRefundSettings,
  performSetSide,
  performSwitchLineMode,
  readLineOverwrites,
  type LineOutcome,
  type MoveOutcome,
  type SideOutcome,
} from "@/lib/budget/edit";
import {
  performDeleteItem,
  performKeepSuggestion,
  performSaveItem,
  performSetItemRealised,
  type ItemOutcome,
  type ItemWriteOutcome,
} from "@/lib/budget/items";
import type { Supabase } from "@/lib/transakcje/data";
import type { ItemKind, LineMode, Side } from "@shared/budget/types.ts";

// The budget's writes (spec §7: server actions behind requireMember() for every edit in §4). Each is a
// public POST endpoint: it checks the session itself, then hands the caller's own client to a perform*
// function that validates the input again as untrusted. A draft and an approved plan are edited
// through the same actions (AC5); none of them touches the baseline (B2: immutable).

/** Both the phone and planning route groups descend from the root layout (§4.9). */
function revalidateBudget(outcome: { ok: boolean }): void {
  if (outcome.ok) purgeClientCache();
}

/** A re-prefill refused because the number of hand-edited months changed before it was sent
 * ("overwrites-changed") names the months the database counts now, read again with the count from
 * one row, so that the confirmation shown again (W4, task E5; note `ingvZ`) names them and carries
 * their number. Any other outcome, or a read that fails, is returned as it was. */
async function namingOverwrites(
  supabase: Supabase, input: { lineId: string }, outcome: LineOutcome,
): Promise<LineOutcome> {
  if (outcome.ok || outcome.reason !== "overwrites-changed") return outcome;
  // `readLineOverwrites` checks the id again: this is a public endpoint's input.
  const now = await readLineOverwrites(supabase, (input as { lineId?: unknown } | null)?.lineId);
  return now === null ? outcome : { ...outcome, overwrites: now.overwrites, months: now.months };
}

export async function createPlan(input: { year: number }): Promise<CreatePlanOutcome> {
  await requireMember();
  const outcome = await performCreatePlan(await createClient(), input);
  revalidateBudget(outcome);
  return outcome;
}

/** One month's amount of a line, hand-edited. */
export async function saveLineAmount(input: {
  lineId: string; month: number; amountMinor: number;
}): Promise<LineOutcome> {
  await requireMember();
  const outcome = await performSaveLineAmount(await createClient(), input);
  revalidateBudget(outcome);
  return outcome;
}

/** One month's refund of a refunded line, hand-edited (`refund_edited`). */
export async function saveLineRefund(input: {
  lineId: string; month: number; refundMinor: number;
}): Promise<LineOutcome> {
  await requireMember();
  const outcome = await performSaveLineRefund(await createClient(), input);
  revalidateBudget(outcome);
  return outcome;
}

/** p and n of a refunded line. */
export async function setLineRefundSettings(input: {
  lineId: string; percent: number; delay: number;
}): Promise<LineOutcome> {
  await requireMember();
  const outcome = await performSetLineRefundSettings(await createClient(), input);
  revalidateBudget(outcome);
  return outcome;
}

/** A line's mode. Without `confirmedOverwrites` it only answers how many hand-edited months the
 * switch would overwrite (`reason: "confirm"`); with it, it switches. */
export async function switchLineMode(input: {
  lineId: string; mode: LineMode; confirmedOverwrites?: number;
}): Promise<LineOutcome> {
  await requireMember();
  const supabase = await createClient();
  const outcome = await namingOverwrites(supabase, input, await performSwitchLineMode(supabase, input));
  revalidateBudget(outcome);
  return outcome;
}

/** *Refundowana* on (`percent`, `delay`; two calls, as `switchLineMode`) or off. */
export async function setLineRefunded(input: {
  lineId: string; refunded: boolean; percent?: number; delay?: number; confirmedOverwrites?: number;
}): Promise<LineOutcome> {
  await requireMember();
  const supabase = await createClient();
  const outcome = await namingOverwrites(supabase, input, await performSetLineRefunded(supabase, input));
  revalidateBudget(outcome);
  return outcome;
}

/** Moves a category into or out of „Drobne wydatki”. */
export async function moveDrobne(input: {
  planId: string; categoryId: string; direction: "in" | "out";
}): Promise<MoveOutcome> {
  await requireMember();
  const outcome = await performMoveDrobne(await createClient(), input);
  revalidateBudget(outcome);
  return outcome;
}

/** A category's side in a plan. */
export async function setCategorySide(input: {
  planId: string; categoryId: string; side: Side;
}): Promise<SideOutcome> {
  await requireMember();
  const outcome = await performSetSide(await createClient(), input);
  revalidateBudget(outcome);
  return outcome;
}

/** Inserts (no `id`, with `planId`) or replaces an item with its payments and refunds. */
export async function saveItem(input: {
  id?: string | null; planId?: string; name: string; kind: ItemKind; categoryId: string;
  suggestion?: boolean;
  payments: { month: number; amountMinor: number }[];
  /** yearOffset 1: the refund's month is of the next year (AC30); absent: the plan's year. */
  refunds?: { month: number; amountMinor: number; yearOffset?: 0 | 1 }[];
}): Promise<ItemOutcome> {
  await requireMember();
  const outcome = await performSaveItem(await createClient(), input);
  revalidateBudget(outcome);
  return outcome;
}

/** Keeps a suggestion: it counts in the plan from now on. */
export async function keepSuggestion(input: { itemId: string }): Promise<ItemWriteOutcome> {
  await requireMember();
  const outcome = await performKeepSuggestion(await createClient(), input);
  revalidateBudget(outcome);
  return outcome;
}

/** Deletes an item, its payments, refunds and pins. */
export async function deleteItem(input: { itemId: string }): Promise<ItemWriteOutcome> {
  await requireMember();
  const outcome = await performDeleteItem(await createClient(), input);
  revalidateBudget(outcome);
  return outcome;
}

/** Marks an item *zrealizowana* by hand (`realised` true) or removes the mark (package 6 AC13, AC14). */
export async function setItemRealised(input: { itemId: string; realised: boolean }): Promise<ItemWriteOutcome> {
  await requireMember();
  const outcome = await performSetItemRealised(await createClient(), input);
  revalidateBudget(outcome);
  return outcome;
}

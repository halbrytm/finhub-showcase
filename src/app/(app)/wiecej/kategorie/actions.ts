"use server";

import { purgeClientCache } from "@/lib/cache/purge";
import { requireMember } from "@/lib/auth/session";
import { performAdd, performDeactivate, performRename, performRestore } from "@/lib/categories/manage";
import type { CategoryOutcome } from "@/lib/categories/outcome";

// Kategorie's writes (job 4 step 1.2, spec §4.1). Server Actions are public POST endpoints, so each
// checks the session itself (`requireMember`) and treats its input as untrusted; what a member may
// write is decided by the database (the RPCs of migration 20261003110000 and RLS). Each refreshes
// the page on success so the list, counts and Więcej's summary draw the new state together.

/** `{name, colorGroup}` */
export async function addCategory(input: unknown): Promise<CategoryOutcome> {
  await requireMember();
  const outcome = await performAdd(input);
  if (outcome.ok) purgeClientCache();
  return outcome;
}

/** `{id, name}` */
export async function renameCategory(input: unknown): Promise<CategoryOutcome> {
  await requireMember();
  const outcome = await performRename(input);
  if (outcome.ok) purgeClientCache();
  return outcome;
}

/** `{id, moveTo: uuid | null, forget, expectedPairCount}`. */
export async function deactivateCategory(input: unknown): Promise<CategoryOutcome> {
  await requireMember();
  const outcome = await performDeactivate(input);
  // Also on a refusal: FH011/FH012 mean the list the sheet was opened from is stale.
  purgeClientCache();
  return outcome;
}

/** `{id}` */
export async function restoreCategory(input: unknown): Promise<CategoryOutcome> {
  await requireMember();
  const outcome = await performRestore(input);
  if (outcome.ok) purgeClientCache();
  return outcome;
}

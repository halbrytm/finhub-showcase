"use server";

import { purgeClientCache } from "@/lib/cache/purge";
import { requireMember } from "@/lib/auth/session";
import type { ManualOutcome, ManualRestoreOutcome, ManualWriteOutcome } from "@/lib/manual/form";
import {
  performAddItem,
  performArchiveItem,
  performDeleteBalance,
  performEditBalance,
  performRenameItem,
  performRestoreBalances,
  performSaveBalance,
} from "@/lib/manual/save";

// The writes of the manual balances' screens ("Aktualizacja salda") (manual-balances spec §4.1, §4.2). Server Actions, as
// `transakcje/actions.ts`: an action is a public POST endpoint, so each one checks the session
// itself (`requireMember` redirects a caller who is signed out or not a member), takes `unknown`
// and validates again. What may be written is decided by the database. Nothing here asks whether a
// month is closed (soft close). The screens are server-rendered, so a success refreshes them.

export async function addManualItem(input: unknown): Promise<ManualOutcome> {
  await requireMember();
  const outcome = await performAddItem(input);
  if (outcome.ok) purgeClientCache();
  return outcome;
}

export async function saveManualBalance(input: unknown): Promise<ManualWriteOutcome> {
  await requireMember();
  const outcome = await performSaveBalance(input);
  if (outcome.ok) purgeClientCache();
  return outcome;
}

// Edit, delete and Cofnij of an entry (edit-delete-undo spec §7). A write answers with the changes it
// made (the toast's input). A refusal that means "the screen's copy of the entries is out of date" (an
// entry gone, a target changed) also refreshes, so that the screen reloads what is there now.

export async function editManualBalance(input: unknown): Promise<ManualWriteOutcome> {
  await requireMember();
  const outcome = await performEditBalance(input);
  if (outcome.ok || outcome.stale) purgeClientCache();
  return outcome;
}

export async function deleteManualBalance(input: unknown): Promise<ManualWriteOutcome> {
  await requireMember();
  const outcome = await performDeleteBalance(input);
  if (outcome.ok || outcome.stale) purgeClientCache();
  return outcome;
}

export async function restoreManualBalances(input: unknown): Promise<ManualRestoreOutcome> {
  await requireMember();
  const outcome = await performRestoreBalances(input);
  if (outcome.ok || outcome.reason === "changed") purgeClientCache();
  return outcome;
}

export async function renameManualItem(input: unknown): Promise<ManualOutcome> {
  await requireMember();
  const outcome = await performRenameItem(input);
  if (outcome.ok) purgeClientCache();
  return outcome;
}

export async function archiveManualItem(input: unknown): Promise<ManualOutcome> {
  await requireMember();
  const outcome = await performArchiveItem(input);
  // Archiving twice is a no-op in the database, and a gone item is not on Home either.
  if (outcome.ok) purgeClientCache();
  return outcome;
}

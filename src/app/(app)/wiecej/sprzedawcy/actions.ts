"use server";

import { purgeClientCache } from "@/lib/cache/purge";
import { requireMember } from "@/lib/auth/session";
import {
  performDeletePair,
  performForget,
  performSetAlwaysAsk,
  performSetCategory,
  performSetMixed,
} from "@/lib/sprzedawcy/manage";
import type { SprzedawcyOutcome } from "@/lib/sprzedawcy/outcome";

// Sprzedawcy's writes (job 4 step 2.2, spec §4.2). Server Actions are public POST endpoints, so
// each checks the session itself (`requireMember`) and treats its input as untrusted; what a
// member may write is decided by the database (the RPCs of migration 20261003120000 and RLS).
// Each refreshes the page on success so the rows, chips and Więcej's count draw the new state
// together.

/** `{pairId, categoryId}` */
export async function setPairCategory(input: unknown): Promise<SprzedawcyOutcome> {
  await requireMember();
  const outcome = await performSetCategory(input);
  if (outcome.ok) purgeClientCache();
  return outcome;
}

/** `{pairId}` */
export async function deletePair(input: unknown): Promise<SprzedawcyOutcome> {
  await requireMember();
  const outcome = await performDeletePair(input);
  if (outcome.ok) purgeClientCache();
  return outcome;
}

/** `{merchantKey, on}` */
export async function setAlwaysAsk(input: unknown): Promise<SprzedawcyOutcome> {
  await requireMember();
  const outcome = await performSetAlwaysAsk(input);
  if (outcome.ok) purgeClientCache();
  return outcome;
}

/** `{merchantKey, on}` */
export async function setMixed(input: unknown): Promise<SprzedawcyOutcome> {
  await requireMember();
  const outcome = await performSetMixed(input);
  if (outcome.ok) purgeClientCache();
  return outcome;
}

/** `{merchantKey}` */
export async function forgetMerchant(input: unknown): Promise<SprzedawcyOutcome> {
  await requireMember();
  const outcome = await performForget(input);
  if (outcome.ok) purgeClientCache();
  return outcome;
}

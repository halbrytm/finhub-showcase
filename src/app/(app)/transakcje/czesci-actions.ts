"use server";

import { purgeClientCache } from "@/lib/cache/purge";
import { requireMember } from "@/lib/auth/session";
import { performSaveCzesci } from "@/lib/transakcje/czesci";
import type { SplitOutcome } from "@/lib/transakcje/czesci-view";

// „Zapisz" in the details' CZĘŚCI editor (CZĘŚCI spec 2026-11-09 §4.2, §7, AC33): `{transactionId, save}`. A Server
// Action, as every write of the app. It checks the session itself; what the save may write is the database's.
//
// A split changes every per-category figure and the badges of the row in Home and Transakcje, so the whole app's
// cached screens are dropped (as `saveSplit` did) as well as the one that sent it.

export async function saveCzesci(input: unknown): Promise<SplitOutcome> {
  await requireMember();
  const outcome = await performSaveCzesci(input);
  if (outcome.ok) {
    purgeClientCache();
  }
  return outcome;
}

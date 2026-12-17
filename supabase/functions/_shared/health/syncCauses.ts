/**
 * The causes and severity tiers of a sync banner (sync errors told apart, .ai/specs/2026-11-06-sync-errors-told-apart.md,
 * §4.4 and §4.5; task SE1). One table, so that every screen and the push read a cause from one
 * place (§7). These replace job 3's `ERROR_CLASS` labels wherever a cause is shown; `errorClass.ts`
 * itself is untouched in this task.
 *
 * A code is read as a whole, never as a prefix: `http_4290` is not `http_429` (as in `errorClass.ts`).
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 */

import { TIME_BUDGET_ERROR_CODE } from "../eb/deadline.ts";
import { NO_ACCOUNTS_ERROR_CODE } from "./errorClass.ts";

/** /cto's ids from the proposal (spec §4.4). P5 does not exist in the spec's table. */
export type SyncCauseId = "P1" | "P2" | "P3" | "P4" | "P6" | "P7";

/** §4.4's cause texts. */
export const SYNC_CAUSE_TEXT: Readonly<Record<SyncCauseId, string>> = {
  P1: "Bank zgłosił błąd",
  P2: "Bank nie odpowiedział",
  P3: "Dzienny limit zapytań do banku wyczerpany",
  P4: "Synchronizacja nie zdążyła się zakończyć",
  P6: "Bank nie udostępnił żadnych kont",
  P7: "Nieznany błąd",
};

const HTTP_CODE = /^http_(\d{3})$/;

/**
 * The cause of a stored failure code (§4.4). `null` is "no code": a run that failed before reaching
 * any connection (§4.4's last P7 clause), so it reads P7 like every unlisted code.
 */
export function syncCauseOf(code: string | null): SyncCauseId {
  if (code === null) return "P7";
  if (code === NO_ACCOUNTS_ERROR_CODE) return "P6";
  if (code === "network_error") return "P2";
  if (code === TIME_BUDGET_ERROR_CODE) return "P4";
  const http = HTTP_CODE.exec(code);
  if (http) {
    const status = Number(http[1]);
    if (status === 429) return "P3";
    if (status === 400 || (status >= 500 && status <= 599)) return "P1";
  }
  return "P7";
}

/** §4.5: what the banner tells the reader to do. */
export type SyncTier = "nothing" | "check" | "act";

/** §4.5's three sentences. The two short ones never split across lines on a screen (AC34). */
export const SYNC_TIER_TEXT: Readonly<Record<SyncTier, string>> = {
  nothing: "Nic nie musisz robić.",
  check: "Zgłoś do sprawdzenia.",
  act: "Połącz konta w panelu Enable Banking, potem odnów zgodę na laptopie.",
};

/** §4.5: P1–P4 become "check" from this streak (a full day at three runs a day). */
export const CHECK_FROM_STREAK = 3;

/** §4.3's detail shows `{N}. nieudana próba z rzędu` from this streak. */
export const SHOW_STREAK_FROM = 2;

/** The tier of a part with this cause and streak N (§4.5), before the dead-schedule override (§4.2). */
export function syncTierOf(cause: SyncCauseId, streak: number): SyncTier {
  if (cause === "P6") return "act";
  if (cause === "P7") return "check";
  return streak >= CHECK_FROM_STREAK ? "check" : "nothing";
}

/** Higher is more serious: act, then check, then nothing (§4.3, headline part). */
export function syncTierRank(tier: SyncTier): number {
  return tier === "act" ? 2 : tier === "check" ? 1 : 0;
}

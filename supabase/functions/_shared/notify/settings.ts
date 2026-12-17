/**
 * A member's notification settings, as the pure decisions and the senders read them (#149/#150;
 * .ai/specs/2026-10-24-push-notifications.md §4.1, §6 `notification_settings`, AC8, AC18).
 *
 * AC8's defaults are NOT here. They exist once, in the database (`notification_settings_defaults()`,
 * 20261025150000), and a sender reads every member's effective settings — their row, or those
 * defaults — from `notification_settings_effective()` (service_role only). `memberFromEffectiveRow`
 * maps one of its rows; the decisions in `decide.ts` take the result as given. (#150 P4 removed the
 * TypeScript copy of the defaults the cloud task had put here, so the two could never disagree.)
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 */
import { timestampMicrosOrNull } from "./instant.ts";
import { isNewRowsMode } from "./screen.ts";

/** The five kinds of §4.2, as `notification_sent.kind` stores them (20261025110000's check). */
export const NOTIFICATION_KINDS = [
  "new_rows",
  "broken",
  "deadline",
  "large_spend",
  "month_ready",
] as const;

export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/** (a)'s mode (§4.1): „po każdej synchronizacji” / „raz dziennie po 20:00”. */
export type NewRowsMode = "per_sync" | "daily";

export interface NotificationSettings {
  /** One switch per kind (§4.1). */
  enabled: Record<NotificationKind, boolean>;
  newRowsMode: NewRowsMode;
  /** (e)'s threshold, integer grosze (§6: "threshold in grosze"). */
  largeSpendThresholdMinor: number;
}

/**
 * A household member with the settings that apply to them: their own row, or AC8's defaults when
 * they have none — already resolved by `notification_settings_effective()`.
 */
export interface Member {
  /** `household_members.user_id`. */
  userId: string;
  settings: NotificationSettings;
  /**
   * AC17c: the instant from which (e) is active for this member — `notification_settings_effective()`'s
   * `large_spend_since` (20261025180000): the latest of the global switch's last turning on, the member
   * turning (e) on and the member last lowering the threshold. A `timestamptz` as PostgREST writes it.
   * `null` when the database knows no such instant, or sent one that does not read as a timestamp: (e)
   * is then sent to nobody through this member (`decide.ts` `decideLargeSpend`), never guessed.
   * Required, not optional, so no reader can leave it out silently (docs/decisions.md, 2026-09-20).
   */
  largeSpendSince: string | null;
}

/** AC18: a kind the member switched off is never sent to them. */
export function isKindOn(settings: NotificationSettings, kind: NotificationKind): boolean {
  return settings.enabled[kind];
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/**
 * One row of `public.notification_settings_effective()` (20261025110000, re-created over the
 * defaults by 20261025150000): `user_id`, the five booleans, `new_rows_mode`,
 * `large_spend_threshold_minor` (bigint; a number or a numeric string, as a driver may return it)
 * and `currency`. Refuses — throws — any other shape, so a sender never decides on a value the
 * database could not hold. The message names the column, never a value.
 *
 * `large_spend_since` (20261025180000, AC17c) is the exception: it is read for (e) alone, so a
 * missing or unreadable value does not refuse the row — that would stop every other kind for the
 * member, notify-checks' (b), (c), (a) daily and (f) included — but becomes `null`, which sends no
 * (e) to the member.
 */
export function memberFromEffectiveRow(row: unknown): Member {
  if (!isRecord(row)) throw new Error("notification_settings_effective: a row is not an object");
  const userId = row["user_id"];
  if (typeof userId !== "string" || userId.trim() === "") {
    throw new Error("notification_settings_effective: unexpected user_id");
  }
  const enabled = {} as Record<NotificationKind, boolean>;
  for (const kind of NOTIFICATION_KINDS) {
    const value = row[kind];
    if (typeof value !== "boolean") throw new Error(`notification_settings_effective: unexpected ${kind}`);
    enabled[kind] = value;
  }
  const mode = row["new_rows_mode"];
  if (!isNewRowsMode(mode)) throw new Error("notification_settings_effective: unexpected new_rows_mode");
  const rawThreshold = row["large_spend_threshold_minor"];
  const threshold =
    typeof rawThreshold === "number" ? rawThreshold : typeof rawThreshold === "string" ? Number(rawThreshold) : NaN;
  if (!Number.isSafeInteger(threshold) || threshold <= 0) {
    throw new Error("notification_settings_effective: unexpected large_spend_threshold_minor");
  }
  // The threshold is in zł (§4.1); 20261025110000 allows only PLN. Anything else is not a threshold
  // `decide.ts` can compare with.
  if (row["currency"] !== "PLN") throw new Error("notification_settings_effective: unexpected currency");
  const rawSince = row["large_spend_since"];
  const largeSpendSince = timestampMicrosOrNull(rawSince) === null ? null : (rawSince as string);
  return { userId, settings: { enabled, newRowsMode: mode, largeSpendThresholdMinor: threshold }, largeSpendSince };
}

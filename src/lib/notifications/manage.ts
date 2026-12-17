import { NOTIFICATION_KINDS, type NotificationKind, type NotificationSettings } from "@shared/notify/settings.ts";
import { isNewRowsMode, isStorableEndpoint, isThresholdMinor, parseSubscription } from "@shared/notify/screen.ts";
import { createClient } from "@/lib/supabase/server";
import type { DeviceOutcome, SettingChange, SettingOutcome } from "./outcome";

// Powiadomienia's reads and writes (#148 P2; spec .ai/specs/2026-10-24-push-notifications.md §4.1,
// AC3, AC5, AC7, AC8), each under the member's own session: P1's RLS (20261025110000) is what limits
// every one of them to the member's own rows, and nothing here repeats it. Input from a Server Action
// is untrusted, so shapes are checked first. Only error codes are logged — an endpoint identifies a
// device (spec §6) and never reaches a log.
//
// AC8's defaults are read from the database (`my_notification_settings()`, 20261025150000) and
// nowhere else: a member with no row gets them from there, and the first change writes a full row
// whose untouched values are the ones that function returned.

type Supabase = Awaited<ReturnType<typeof createClient>>;

interface SettingsRow {
  new_rows: boolean;
  broken: boolean;
  deadline: boolean;
  large_spend: boolean;
  month_ready: boolean;
  new_rows_mode: string;
  large_spend_threshold_minor: number | string;
  currency: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

function toSettings(row: SettingsRow): NotificationSettings {
  const threshold = Number(row.large_spend_threshold_minor);
  if (!isNewRowsMode(row.new_rows_mode) || !Number.isSafeInteger(threshold) || threshold <= 0) {
    throw new Error("notification settings: unexpected row shape");
  }
  return {
    enabled: {
      new_rows: row.new_rows,
      broken: row.broken,
      deadline: row.deadline,
      large_spend: row.large_spend,
      month_ready: row.month_ready,
    },
    newRowsMode: row.new_rows_mode,
    largeSpendThresholdMinor: threshold,
  };
}

/** The member's settings: their row, or AC8's defaults (both from `my_notification_settings()`). */
export async function readMySettings(supabase: Supabase): Promise<NotificationSettings> {
  const { data, error } = await supabase.rpc("my_notification_settings");
  if (error) throw new Error(`my_notification_settings: ${error.code ?? "no code"}`);
  const rows = (data ?? []) as SettingsRow[];
  if (rows.length !== 1) throw new Error(`my_notification_settings: ${rows.length} rows`);
  return toSettings(rows[0]!);
}

/** The setting columns of `notification_settings` (20261025110000); `user_id` takes `auth.uid()`. */
interface SettingsColumns {
  new_rows: boolean;
  broken: boolean;
  deadline: boolean;
  large_spend: boolean;
  month_ready: boolean;
  new_rows_mode: string;
  large_spend_threshold_minor: number;
}

/** The columns of `notification_settings` that one change writes. */
function patchOf(change: SettingChange): Partial<SettingsColumns> {
  if ("kind" in change) return { [change.kind]: change.on } as Partial<SettingsColumns>;
  if ("newRowsMode" in change) return { new_rows_mode: change.newRowsMode };
  return { large_spend_threshold_minor: change.thresholdMinor };
}

/** Every setting column of a full row, from settings. */
function rowOf(settings: NotificationSettings): SettingsColumns {
  return {
    ...settings.enabled,
    new_rows_mode: settings.newRowsMode,
    large_spend_threshold_minor: settings.largeSpendThresholdMinor,
  };
}

export function parseSettingChange(input: unknown): SettingChange | null {
  if (!isRecord(input)) return null;
  const keys = Object.keys(input);
  if (keys.length === 2 && NOTIFICATION_KINDS.includes(input.kind as NotificationKind) && typeof input.on === "boolean") {
    return { kind: input.kind as NotificationKind, on: input.on };
  }
  if (keys.length === 1 && isNewRowsMode(input.newRowsMode)) return { newRowsMode: input.newRowsMode };
  if (keys.length === 1 && isThresholdMinor(input.thresholdMinor)) return { thresholdMinor: input.thresholdMinor };
  return null;
}

/**
 * One change of the member's own settings (§4.1). The member's row is updated in that one column,
 * so two changes made close together never overwrite each other. A member with no row yet gets one:
 * AC8's defaults from the database with the change applied (P1 gives the table no column defaults,
 * so a row states every value). If a concurrent first change inserted the row in between (23505),
 * the column is updated instead. Answers with the settings as stored afterwards.
 */
export async function performSettingChange(input: unknown): Promise<SettingOutcome> {
  const change = parseSettingChange(input);
  if (change === null) return { ok: false };
  const supabase = await createClient();
  const { data: claims } = await supabase.auth.getClaims();
  const userId = claims?.claims?.sub;
  if (typeof userId !== "string") return { ok: false };
  const patch = patchOf(change);

  const update = () =>
    supabase.from("notification_settings").update(patch).eq("user_id", userId).select("user_id");

  let updated = await update();
  if (updated.error) return refusal("update", updated.error);
  if ((updated.data ?? []).length === 0) {
    const current = await readMySettings(supabase);
    const inserted = await supabase.from("notification_settings").insert({ ...rowOf(current), ...patch });
    if (inserted.error?.code === "23505") {
      updated = await update();
      if (updated.error || (updated.data ?? []).length !== 1) return refusal("update", updated.error ?? {});
    } else if (inserted.error) {
      return refusal("insert", inserted.error);
    }
  }
  return { ok: true, settings: await readMySettings(supabase) };
}

function refusal(operation: string, error: { code?: string }): { ok: false } {
  console.error(`notification settings ${operation} failed`, error.code ?? "no code");
  return { ok: false };
}

function deviceRefusal(operation: string, error: { code?: string }): DeviceOutcome {
  console.error(`push subscription ${operation} failed`, error.code ?? "no code");
  return { ok: false, reason: "failed" };
}

/** Whether the member has a stored subscription for `endpoint` (this device's). */
export async function performHasSubscription(input: unknown): Promise<{ ok: true; subscribed: boolean } | { ok: false }> {
  if (!isRecord(input) || !isStorableEndpoint(input.endpoint)) return { ok: true, subscribed: false };
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("push_subscriptions")
    .select("id")
    .eq("endpoint", input.endpoint)
    .limit(1);
  if (error) {
    console.error("push subscription read failed", error.code ?? "no code");
    return { ok: false };
  }
  return { ok: true, subscribed: (data ?? []).length > 0 };
}

/**
 * Stores this device's subscription for the member (AC3, AC5b): `PushSubscription.toJSON()`'s shape.
 * The endpoint must be an https Apple push endpoint (`isAllowedPushEndpoint`, no extra origins).
 *
 * RE-SUBSCRIBING. P1 gives a member no UPDATE on `push_subscriptions`, so storing a subscription
 * first deletes the member's own row with the same endpoint (RLS: a delete reaches own rows only;
 * another member's row is untouched), then inserts the new one. If the insert still meets the
 * endpoint (23505): when it is now the member's own (a second tap stored it meanwhile) that is
 * success; otherwise the endpoint belongs to the other member, and it is left as it is (`taken`).
 */
export async function performSaveSubscription(input: unknown): Promise<DeviceOutcome> {
  const subscription = parseSubscription(input);
  if (subscription === null) return { ok: false, reason: "invalid" };
  const supabase = await createClient();

  const removed = await supabase.from("push_subscriptions").delete().eq("endpoint", subscription.endpoint);
  if (removed.error) return deviceRefusal("delete", removed.error);

  const inserted = await supabase.from("push_subscriptions").insert({
    endpoint: subscription.endpoint,
    p256dh: subscription.p256dh,
    auth: subscription.auth,
  });
  if (inserted.error?.code === "23505") {
    const own = await performHasSubscription({ endpoint: subscription.endpoint });
    if (own.ok && own.subscribed) return { ok: true };
    return { ok: false, reason: "taken" };
  }
  if (inserted.error) return deviceRefusal("insert", inserted.error);
  return { ok: true };
}

/** Deletes this device's subscription of the member (AC5). Already gone is success. */
export async function performDeleteSubscription(input: unknown): Promise<DeviceOutcome> {
  if (!isRecord(input) || typeof input.endpoint !== "string" || input.endpoint.trim() === "") {
    return { ok: false, reason: "invalid" };
  }
  const supabase = await createClient();
  const { error } = await supabase.from("push_subscriptions").delete().eq("endpoint", input.endpoint);
  if (error) return deviceRefusal("delete", error);
  return { ok: true };
}

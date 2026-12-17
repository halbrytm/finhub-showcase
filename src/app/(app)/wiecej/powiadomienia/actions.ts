"use server";

import { purgeClientCache } from "@/lib/cache/purge";
import { requireMember } from "@/lib/auth/session";
import {
  performDeleteSubscription,
  performHasSubscription,
  performSaveSubscription,
  performSettingChange,
} from "@/lib/notifications/manage";
import type { DeviceOutcome, SettingOutcome } from "@/lib/notifications/outcome";

// Powiadomienia's writes (#148 P2, spec §4.1). Server Actions are public POST endpoints, so each
// checks the session itself (`requireMember`) and treats its input as untrusted; what a member may
// read and write is decided by the database (P1's RLS: own subscriptions and own settings only).
// A device row is shown by no screen, so the subscription actions drop nothing; a changed setting is shown on
// Więcej, so it drops the cached screens (#116). The screen draws the answer it gets.

/** `PushSubscription.toJSON()`: `{endpoint, keys: {p256dh, auth}}`. */
export async function saveSubscription(input: unknown): Promise<DeviceOutcome> {
  await requireMember();
  return performSaveSubscription(input);
}

/** `{endpoint}` */
export async function deleteSubscription(input: unknown): Promise<DeviceOutcome> {
  await requireMember();
  return performDeleteSubscription(input);
}

/** `{endpoint}`: whether this device's subscription is stored for the member. */
export async function hasSubscription(input: unknown): Promise<{ ok: true; subscribed: boolean } | { ok: false }> {
  await requireMember();
  return performHasSubscription(input);
}

/** `{kind, on}` | `{newRowsMode}` | `{thresholdMinor}` */
export async function changeSetting(input: unknown): Promise<SettingOutcome> {
  await requireMember();
  const outcome = await performSettingChange(input);
  if (outcome.ok) purgeClientCache();
  return outcome;
}

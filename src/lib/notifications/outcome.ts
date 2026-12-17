// What Powiadomienia's Server Actions answer to the screen (#148 P2). Types only, so the client
// component can import them without pulling in the code that reads a session.

import type { NewRowsMode, NotificationKind, NotificationSettings } from "@shared/notify/settings.ts";

/** A subscription write: done, or why not. `taken`: the endpoint is stored for the other member. */
export type DeviceOutcome = { ok: true } | { ok: false; reason: "invalid" | "taken" | "failed" };

/** A settings write: the member's settings as stored afterwards, or a failure. */
export type SettingOutcome = { ok: true; settings: NotificationSettings } | { ok: false };

/** One change of the member's settings (§4.1): a kind's switch, (a)'s mode, or (e)'s threshold. */
export type SettingChange =
  | { kind: NotificationKind; on: boolean }
  | { newRowsMode: NewRowsMode }
  | { thresholdMinor: number };

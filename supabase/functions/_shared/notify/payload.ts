/**
 * The push payload the service worker reads (#147 P1; spec .ai/specs/2026-10-24-push-notifications.md
 * §7: "title „FinHub”, body as §4.2, the target path"; every push shows a notification).
 *
 * `{ "title": "FinHub", "body": <Polish text>, "path": <the app path the tap opens> }` as UTF-8
 * JSON, at most {@link MAX_PAYLOAD_BYTES} octets — the limit encryption imposes (webpush.ts).
 * Who gets which body is decided elsewhere (P3/P4); this only shapes and measures it.
 *
 * `"kind"` (#148 P2 round 2, /cto's decision): optional, one of the five kinds (`settings.ts`
 * `NOTIFICATION_KINDS`). P3/P4 fill it; the service worker keeps it and the tapped screen reports it
 * as the usage property `notification_kind`. Left out of the JSON when not given, so a payload
 * without it is byte-for-byte what it was in P1.
 *
 * Dependency-free with no I/O (AGENTS.md, Conventions).
 */
import { NOTIFICATION_KINDS, type NotificationKind } from "./settings.ts";
import { MAX_PAYLOAD_BYTES } from "./webpush.ts";

export const NOTIFICATION_TITLE = "FinHub";

export interface NotificationPayload {
  title: typeof NOTIFICATION_TITLE;
  body: string;
  path: string;
  /** Which of the five kinds this is; absent when the sender did not say. */
  kind?: NotificationKind;
}

/** A payload that cannot be sent. The message names the field, never the body's text. */
export class PayloadError extends Error {}

/** The payload's size on the wire before encryption, in UTF-8 octets. */
export function payloadByteLength(payload: NotificationPayload): number {
  return new TextEncoder().encode(JSON.stringify(payload)).length;
}

/**
 * The payload as an object, checked exactly as `buildNotificationPayload` checks it (#150 P4): what the
 * pure decisions (`decide.ts`) carry, so that a decision can be read — its body, path and kind — before
 * anything is encrypted. A sender encodes it with `buildNotificationPayload(body, path, kind)`.
 *
 * Refuses an empty or whitespace-only body (a push must show a notification), a path that is not
 * an app-relative path (`/…`, never `//host` or a URL), a `kind` given but not one of the five,
 * and a payload over the limit.
 */
export function notificationPayload(body: string, path: string, kind?: NotificationKind): NotificationPayload {
  if (body.trim() === "") throw new PayloadError("body must not be empty");
  if (!path.startsWith("/") || path.startsWith("//") || /[\s\\]/.test(path)) {
    throw new PayloadError("path must be an app-relative path starting with a single /");
  }
  if (kind !== undefined && !(NOTIFICATION_KINDS as readonly unknown[]).includes(kind)) {
    throw new PayloadError("kind must be one of the five notification kinds");
  }
  const payload: NotificationPayload = { title: NOTIFICATION_TITLE, body, path, ...(kind === undefined ? {} : { kind }) };
  const length = payloadByteLength(payload);
  if (length > MAX_PAYLOAD_BYTES) {
    throw new PayloadError(`payload is ${length} octets; the limit is ${MAX_PAYLOAD_BYTES}`);
  }
  return payload;
}

/**
 * Builds the payload and returns its UTF-8 JSON bytes, ready for `encryptPayload`. The checks are
 * `notificationPayload`'s.
 */
export function buildNotificationPayload(body: string, path: string, kind?: NotificationKind): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(notificationPayload(body, path, kind)));
}

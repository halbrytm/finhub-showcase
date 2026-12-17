/**
 * The notification tap marker (#148 P2; spec .ai/specs/2026-10-24-push-notifications.md AC19, and the
 * usage event `screen_viewed.via = notification`, .ai/design/usage-events.md „Added 2026-10-24”).
 *
 * The fragment `public/sw.js` appends to the path it opens on a tap, so the first screen can report
 * `via: notification`: `#powiadomienie=<kind>` when the push named one of the five kinds (round 2,
 * /cto: the payload's optional `kind`), bare `#powiadomienie` otherwise. The navigation provider
 * removes it from the address once read. Kept in step with `NOTIFICATION_MARKER` in public/sw.js, a
 * plain script that cannot import this file. Its own module so the app shell imports little.
 *
 * Dependency-free with no I/O (AGENTS.md, Conventions).
 */
import { NOTIFICATION_KINDS, type NotificationKind } from "./settings.ts";

export const NOTIFICATION_MARKER = "#powiadomienie";

/**
 * What a page's fragment says about a notification tap: null when it is not the marker; otherwise
 * `{ kind }`, the kind when the fragment is `#powiadomienie=<one of the five>`, else null (bare
 * marker, or an unknown kind — still a tap, reported without `notification_kind`).
 */
export function readNotificationMarker(hash: string): { kind: NotificationKind | null } | null {
  if (hash === NOTIFICATION_MARKER) return { kind: null };
  if (!hash.startsWith(`${NOTIFICATION_MARKER}=`)) return null;
  const kind = hash.slice(NOTIFICATION_MARKER.length + 1);
  return { kind: (NOTIFICATION_KINDS as readonly string[]).includes(kind) ? (kind as NotificationKind) : null };
}

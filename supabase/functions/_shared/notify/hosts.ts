/**
 * Which push endpoints a sender may call (#147 P1 round 2; /cto's decision after the round-1
 * verifier's SSRF finding in tests/push-p1/verification.md).
 *
 * A subscription's endpoint is written by a member (P2), so without a check the sender would POST
 * — with the VAPID authorisation — to any URL a member stored. Only the push services on the list
 * below are allowed, over https on the default port; anything else is refused before a request is
 * built. P3/P4's production sender reuses this.
 *
 * THE LIST, and its sources:
 * - `*.push.apple.com` — Apple, "Sending web push notifications in web apps and browsers"
 *   (developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers):
 *   "If your network infrastructure limits which URLs your server can access, allow access for
 *   https://*.push.apple.com." Read 2026-10-25. This is the only service the spec needs: push works
 *   only in the iPhone home-screen app (spec §3, owner Q5: b).
 * - Other browsers' push services (Google's FCM, Mozilla's autopush, Microsoft's WNS) are NOT listed:
 *   they are out of scope by spec §3, and /cto's instruction was to cite each or keep Apple only. A
 *   service added later needs its own cited source.
 *
 * `extraOrigins` exists for a local test listener: each entry is a full origin
 * (`http://127.0.0.1:54999`), allowing exactly that scheme, host and port — http included. An entry
 * that is not a bare origin (a path, a trailing slash, credentials) matches nothing.
 *
 * Dependency-free with no I/O (AGENTS.md, Conventions).
 */

/** Allowed host suffixes: the host must be a subdomain of one of these (not the bare domain). */
export const PUSH_HOST_SUFFIXES = [".push.apple.com"] as const;

const HOST_LABELS = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+$/;

/** `entry` as an origin if it is exactly a bare http(s) origin, else null. */
export function parseOrigin(entry: string): string | null {
  let url: URL;
  try {
    url = new URL(entry);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  return url.origin === entry ? url.origin : null;
}

function isListedHost(hostname: string): boolean {
  return PUSH_HOST_SUFFIXES.some((suffix) => {
    if (!hostname.endsWith(suffix)) return false;
    const labels = hostname.slice(0, hostname.length - suffix.length + 1); // keeps the joining dot
    return HOST_LABELS.test(labels);
  });
}

/**
 * True when `endpoint` may be called: https on the default port, no credentials, and a host under a
 * listed push service — or exactly one of `extraOrigins`. Anything unparsable is false.
 */
export function isAllowedPushEndpoint(endpoint: string, extraOrigins: readonly string[] = []): boolean {
  // Any whitespace, not only at the ends: the URL parser silently drops tabs and newlines inside a URL,
  // so "https://web.push.apple.com/a\tb" would otherwise reach a different path than the one stored.
  if (/\s/.test(endpoint)) return false;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.username !== "" || url.password !== "") return false;
  if (extraOrigins.some((entry) => parseOrigin(entry) === url.origin)) return true;
  return url.protocol === "https:" && url.port === "" && isListedHost(url.hostname);
}

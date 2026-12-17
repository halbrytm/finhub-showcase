/**
 * FinHub's own relay to PostHog EU (#120): which upstream a request to `/ingest/...` goes to, and
 * which headers cross in each direction. The route handler (`src/app/ingest/[...path]/route.ts`)
 * does the I/O.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 *
 * Why a handler and not a `next.config` rewrite: PostHog's Next.js proxy page says a rewrite
 * "forwards all headers including cookies to PostHog", and here a cookie is the Supabase session.
 * So nothing crosses unless it is on an allow list below.
 */

/** Where the browser sends events (`api_host` of the client). */
export const RELAY_PREFIX = "/ingest";
/** PostHog EU's ingestion host (PostHog's Next.js proxy page). */
export const POSTHOG_API_ORIGIN = "https://eu.i.posthog.com";
/** PostHog EU's asset host, for `/static/*` and `/array/*` (the same page). */
export const POSTHOG_ASSET_ORIGIN = "https://eu-assets.i.posthog.com";

const ASSET_PREFIXES = ["/static/", "/array/"];

/**
 * The upstream URL for a request to `requestUrl`, or `null` when it is not a relay path. The path
 * after `/ingest` and the query are appended to one of the two fixed PostHog origins as text, never
 * resolved against them, so no path (`//host`, `/https://host`, an encoded `..`) can name another
 * host; the result's origin is checked all the same.
 */
export function relayTarget(requestUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(requestUrl);
  } catch {
    return null;
  }
  // `URL` has already resolved dot segments, `%2e%2e` included: a path that climbs out of
  // `/ingest/` no longer starts with it.
  if (!url.pathname.startsWith(`${RELAY_PREFIX}/`)) return null;
  const rest = url.pathname.slice(RELAY_PREFIX.length);
  if (rest.includes("\\")) return null;
  const origin = ASSET_PREFIXES.some((prefix) => rest.startsWith(prefix))
    ? POSTHOG_ASSET_ORIGIN
    : POSTHOG_API_ORIGIN;
  const target = `${origin}${rest}${url.search}`;
  try {
    return new URL(target).origin === origin ? target : null;
  } catch {
    return null;
  }
}

/**
 * The request headers the relay passes on, and why each:
 * - `content-type`: how PostHog reads the body (`posthog-js` sends JSON or form-encoded text);
 * - `content-encoding`: when the body is compressed, PostHog must know it to read it;
 * - `accept`: what the browser takes back.
 * Never `cookie` (the Supabase session), `authorization`, `referer`/`origin` (a page address, which
 * can carry a row id), or any `x-forwarded-*`/`x-real-ip` header (the member's IP address): PostHog
 * sees the server, not the phone.
 */
export const FORWARDED_REQUEST_HEADERS: readonly string[] = ["content-type", "content-encoding", "accept"];

/**
 * The response headers the relay passes back: only `content-type`. Never `set-cookie`; never
 * `content-encoding`/`content-length`, because the server's `fetch` has already decoded the body;
 * never a cache header — the relay sets `no-store` itself.
 */
export const RETURNED_RESPONSE_HEADERS: readonly string[] = ["content-type"];

/** The entries of `headers` whose name is in `allowed`, compared without case. */
export function pickHeaders(
  headers: Iterable<[string, string]>,
  allowed: readonly string[],
): [string, string][] {
  const picked: [string, string][] = [];
  for (const [name, value] of headers) {
    if (allowed.includes(name.toLowerCase())) picked.push([name, value]);
  }
  return picked;
}

import { after, type NextRequest } from "next/server";
import { refreshSession } from "@/lib/supabase/proxy";
import { createTiming } from "@/lib/timing/stages";

// The request interceptor (`proxy`, called `middleware` before Next 16). It does two things on
// every page request: it refreshes the Supabase session so cookies stay valid across visits
// (AC5), and it sends a request with no session at all to the login screen (AC1) before any
// page code runs. A prefetch or client navigation from Next's router with no session is refused
// instead (below, `ROUTER_HEADER`).
//
// It is the first gate, not the only one. Whether the session has passed the TOTP step and
// whether the user is a household member is decided in the pages (src/lib/auth/session.ts),
// because a proxy cannot cheaply ask the database, and because a layout is not re-rendered on
// client navigation, so it cannot gate its children.
//
// Every response this matcher covers can set or carry a session cookie, so the proxy marks all
// of them as never to be stored by any cache: pages, route handlers, and the redirects it makes
// itself. It is the one place that can, because Next offers no way to set a response header
// from a page or a Server Action. For a Server Action Next then does the rest: its response is
// `no-cache, no-store, max-age=0, must-revalidate` (action-handler.js), or, when the action
// redirects, the headers of the page it redirects to, which passed through here. `next dev`
// overwrites all of this with `no-cache, must-revalidate` (base-server.js); that is dev only.
const NO_STORE = "private, no-store";

// A prefetch or a client navigation from Next's own router with no session is refused, not
// redirected. `fetch` follows a redirect without telling the router, so the router takes
// `/login`'s data as the answer about the page it asked for. For a prefetch of a page whose route
// the router already knows (at least the open page's own tab) it files that answer under `/login`,
// finds the page's entry still empty and asks again at once: about every 15 ms for as long as the
// page stays open (measured 2026-10-18, .ai/cloud/auth-prefetch-loop.md). A refusal is an answer
// the router is built for (next/dist/client/components): the prefetch is dropped and not retried
// for 10 seconds (segment-cache/cache.js), and a navigation becomes a full page load
// (router-reducer/fetch-server-response.js, `!res.ok`), which arrives here as a document request
// and is sent to `/login`.
//
// Those requests are recognised by `Next-Url`, which the router sends on its prefetches and
// navigations and which nothing in the app sends; with no interception routes in the app, Next
// itself reads it for nothing. The router's other headers (`rsc`, `next-router-prefetch`, …)
// never reach this function: Next removes them from the request it hands to the proxy
// (server/web/adapter.js). Everything else keeps the redirect: a document request, a Server Action
// (a POST), and `router.refresh()`, which sends no `Next-Url` and renders `/login` from it.
const ROUTER_HEADER = "next-url";

// The screens a visitor must be able to reach without a session, or halfway through signing in.
const OPEN_PREFIXES = ["/login", "/brak-dostepu"];

function isOpen(pathname: string) {
  return OPEN_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

export async function proxy(request: NextRequest) {
  // Timing only (#228): the session step of a request for Home, one `proxy_timing` line. Other
  // paths are not logged, so no path with an id in it ever reaches the log.
  const timing = createTiming();
  const { response, signedIn, redirectTo, refuse } = await timing.time("proxy.refreshSession", () =>
    refreshSession(request, timing),
  );

  let result = response;
  if (!signedIn && !isOpen(request.nextUrl.pathname)) {
    const fromRouter = request.method === "GET" && request.headers.has(ROUTER_HEADER);
    result = fromRouter ? refuse(401) : redirectTo("/login", request);
  }
  result.headers.set("Cache-Control", NO_STORE);
  if (request.nextUrl.pathname === "/") {
    // The line is written here; the PostHog send runs under `after`, so the response is not held for it.
    const sent = timing.emit("proxy_timing", "/");
    try {
      after(sent);
    } catch {
      // outside a request context: the send is simply not awaited
    }
  }
  return result;
}

export const config = {
  // Everything except Next's own assets and the files the browser fetches without a session:
  // the manifest, and the icons Next generates from `icon.tsx` and `apple-icon.tsx`. And except
  // `/ingest` and everything under it, the usage events relay (#120): an event must never refresh
  // a session or be redirected to `/login`. And except `/sw.js`, the service worker (#148): a
  // worker script answered with a redirect fails to register, and the browser re-fetches it for
  // updates whatever the session; it is a static file with nothing of the household in it.
  matcher: [
    "/((?!_next/static|_next/image|favicon\\.ico|manifest\\.webmanifest|icon|apple-icon|sw\\.js$|ingest(?:/|$)).*)",
  ],
};

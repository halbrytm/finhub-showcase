import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { sessionCookieOptions } from "./cookie-options";
import { supabaseEnv } from "./env";
import type { Timing } from "@/lib/timing/stages";

// The session refresh that `src/proxy.ts` runs on every request.
//
// It has to sit in front of rendering: a page cannot write cookies, so a refreshed token that
// is not written here is lost and the next request refreshes again (or, with a rotated refresh
// token, fails). The client is built over the request and the response together so that every
// cookie it sets reaches both the pages rendered next and the browser.
//
// Returns the response to send on, whether a session exists, and two helpers that build a
// redirect or a bodiless refusal carrying the same refreshed cookies and cache headers.
export async function refreshSession(request: NextRequest, timing?: Timing) {
  const { url, key } = supabaseEnv();
  let response = NextResponse.next({ request });
  let cacheHeaders: Record<string, string> = {};

  const supabase = createServerClient(url, key, {
    cookieOptions: sessionCookieOptions(
      request.headers.get("x-forwarded-proto"),
      request.nextUrl.protocol,
    ),
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, headers) {
        for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of cookiesToSet) {
          response.cookies.set(name, value, options);
        }
        // A response that sets an auth cookie must never be cached by a CDN, or one user's
        // session could be served to another.
        cacheHeaders = { ...cacheHeaders, ...headers };
        for (const [header, value] of Object.entries(cacheHeaders)) {
          response.headers.set(header, value);
        }
      },
    },
  });

  // Also triggers the refresh. This is the coarse gate only (is there a session at all);
  // pages ask the authoritative question themselves (src/lib/auth/session.ts).
  // `timing` (#228) only measures this call; it is not part of what the proxy decides.
  const { data } = await (timing
    ? timing.time("proxy.getClaims", () => supabase.auth.getClaims())
    : supabase.auth.getClaims());
  const signedIn = Boolean(data?.claims);

  function carryOver(result: NextResponse) {
    for (const cookie of response.cookies.getAll()) result.cookies.set(cookie);
    for (const [header, value] of Object.entries(cacheHeaders)) {
      result.headers.set(header, value);
    }
    return result;
  }

  function redirectTo(pathname: string, from: NextRequest) {
    const target = from.nextUrl.clone();
    target.pathname = pathname;
    target.search = "";
    return carryOver(NextResponse.redirect(target));
  }

  function refuse(status: number) {
    return carryOver(new NextResponse(null, { status }));
  }

  return { response, signedIn, redirectTo, refuse };
}

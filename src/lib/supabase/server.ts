import { createServerClient } from "@supabase/ssr";
import { cookies, headers } from "next/headers";
import { sessionCookieOptions } from "./cookie-options";
import { supabaseEnv } from "./env";

// A Supabase client bound to the current request's cookies: for Server Components, Server
// Actions and route handlers. One per call, never shared between requests.
//
// The cookies set here leave on the response of whatever called this, and no cache directive is
// set here: a Server Action is not given its response, and Next's `headers()` is read-only.
// `src/proxy.ts` sets `Cache-Control: private, no-store` on every response instead, a route
// handler that calls this sets it on its own response as well, and Next makes an action's
// response `no-store` itself.
//
// Where this runs decides whether `setAll` can work. Server Actions and route handlers may set
// cookies; a Server Component may not, and Next throws if it tries. That throw is swallowed
// here on purpose: `src/proxy.ts` refreshes the session on every request before any page
// renders, so a token refresh a page would have wanted to write has already been written.
export async function createClient() {
  const cookieStore = await cookies();
  const { url, key } = supabaseEnv();
  const requestHeaders = await headers();

  return createServerClient(url, key, {
    cookieOptions: sessionCookieOptions(requestHeaders.get("x-forwarded-proto")),
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, options);
          }
        } catch {
          // Called from a Server Component. See above.
        }
      },
    },
  });
}

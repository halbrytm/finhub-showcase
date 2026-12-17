import type { CookieOptionsWithName } from "@supabase/ssr";

// The one definition of the flags on the Supabase session cookies. Both places that write them
// (`server.ts` and `proxy.ts`) pass it as `cookieOptions`; @supabase/ssr merges it over its
// defaults (`{ path: "/", sameSite: "lax", httpOnly: false, maxAge: 400 days }`) in
// `dist/main/cookies.js` (`applyServerStorage`), so path, SameSite and lifetime stay as they were.
//
// `httpOnly` is safe because nothing in the app has a browser Supabase client or reads
// `document.cookie`: the session is only ever read on the server.
//
// `secure` follows the protocol of the request, not NODE_ENV. The Playwright suite runs the
// production build over plain `http://localhost`; Chromium accepts a Secure cookie there, but
// Safari/WebKit has historically not, so tying the flag to NODE_ENV could break sign-in in the
// test environment. Behind Vercel the browser's protocol arrives in `x-forwarded-proto`.
export function sessionCookieOptions(
  forwardedProto: string | null | undefined,
  urlProtocol?: string,
): CookieOptionsWithName {
  const proto = forwardedProto?.split(",")[0]?.trim() || urlProtocol?.replace(/:$/, "") || "";
  return { httpOnly: true, secure: proto === "https" };
}

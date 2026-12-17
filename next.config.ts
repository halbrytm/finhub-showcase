import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Sosna upload (spec §7): the browser refuses a file over 1 MB; 2 MB leaves room for the
  // multipart overhead so that a refusal is never a generic framework error.
  // #116: a screen seen up to 300 s ago opens from the router's cache at once (PostHog 2026-10-18..12-11: 52% of
  // tab taps come within 300 s of the member last seeing that screen). Back/forward is unaffected: it reuses its
  // entry already. A write drops the cache (`src/lib/cache/purge.ts`). A change made elsewhere (the other member, a
  // sync run) shows within 300 s, at once on Home's foreground refresh and ↻ (owner, 2026-12-11).
  experimental: { serverActions: { bodySizeLimit: "2mb" }, staleTimes: { dynamic: 300 } },
  // Usage events (#120) carry `app_version`: the commit's short sha, which Vercel names at build
  // time, or `dev` for a build that has none.
  env: {
    FINHUB_APP_VERSION: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) || "dev",
    // Always inline a value, including when the flag is absent. Runtime env cannot enable demos.
    FINHUB_STANDARD_DEMOS: process.env.FINHUB_STANDARD_DEMOS === "1" ? "1" : "0",
  },
  // `posthog-js` posts to paths that end in a slash (`/ingest/e/`, `/ingest/flags/`). Without this,
  // Next answers each with a 308 to the path without it before the relay sees the request: a second
  // round trip per batch, and a beacon sent as the page closes is not re-sent after a redirect.
  // It applies to every path, so a typed `/transakcje/` is now served as it is instead of redirected;
  // the app's own links carry no trailing slash.
  skipTrailingSlashRedirect: true,
};

export default nextConfig;

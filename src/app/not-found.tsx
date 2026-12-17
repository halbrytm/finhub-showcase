import { connection } from "next/server";
import { AppShell } from "@/components/app-shell";
import { NotFoundContent } from "@/components/not-found-content";

// Every unmatched URL lands here, and it renders under the root layout only.
// Without the app shell, an installed PWA (no browser chrome, no back button)
// would leave the user on a page with no way out but closing the app.
//
// `await connection()` makes this render per request instead of once at build time. The tab
// bar reads the URL with `usePathname()`, and the HTML prerendered at build time is the same
// for every URL, so it had no active tab. The browser then computed the real pathname, but
// React does not patch a mismatched attribute at hydration (react-dom-client.development.js,
// "This won't be patched up"), so on `/transakcje/anything` the Transakcje tab stayed
// inactive in production while `next dev`, which renders per request, showed it active.
// Rendered per request, the HTML already carries the real URL, and the 404 status is kept.
export default async function NotFound() {
  await connection();
  return (
    <AppShell>
      <NotFoundContent />
    </AppShell>
  );
}

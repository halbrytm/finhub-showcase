import { isManualStale } from "@shared/manual/balances.ts";
import { requireMember } from "@/lib/auth/session";
import { loadSavings } from "@/lib/savings/data";
import { SavingsScreen } from "./savings-screen";

// Oszczędności i inwestycje (spec §4.2, frames O2–O2d), opened from Home's card (AC1). The numbers are
// S1's (`loadSavings`: every position, archived items included, every month of the history — at least
// the last 12 — and the totals), read under the member's own session; the screen draws them for the
// mode, month and chart window in its address.
//
// „Stale” is Home's rule for a manual item (`isManualStale`, AC15 of manual balances), on the server's
// clock as Home reads it, for the positions' list on „today” (§4.2: „a stale manual position as on Home”).
export default async function Page() {
  await requireMember();
  const { now, view } = await loadSavings();
  const staleKeys = view.positions
    .filter(
      (series) =>
        series.position.kind === "manual" &&
        series.archivedMonth === null &&
        isManualStale(series.latestEntry?.asOf ?? null, now),
    )
    .map((series) => series.position.key);
  return <SavingsScreen view={view} staleKeys={staleKeys} />;
}

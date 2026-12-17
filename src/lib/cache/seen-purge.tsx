"use client";

import { useEffect } from "react";
import { compareInstants } from "@shared/seen/instant.ts";
import { purgeAfterSeenChange } from "./seen-actions";

// The client half of `seen-actions.ts` (#116): the two components a screen renders to drop the cached
// screens after a render-time write. Neither draws anything.

// The action is called directly, not inside an async `startTransition` of this file: React holds every
// other transition, a tapped tab's navigation among them, until such a transition's promise settles. A
// failure leaves the cache to expire by itself (`staleTimes`) and must not reach the screen.
function askForPurge(): void {
  purgeAfterSeenChange().catch(() => console.warn("cache purge after a seen change failed"));
}

/** Rendered by the details screen only when this very open turned its row from new to not new. */
export function PurgeAfterClear() {
  useEffect(askForPurge, []);
  return null;
}

// The newest baseline any screen of this page load was rendered with. A cached screen reports an older
// one, or the same, and so asks for nothing.
let newestBaseline: string | null = null;

/** Rendered by every screen that draws „new" from the member's baseline, with the baseline it was
 * rendered with. A newer one than already reported means screens cached before it highlight rows that
 * are no longer new. The first report of a page load has no earlier screen to be wrong. */
export function SeenBaseline({ baseline }: { baseline: string | null }) {
  useEffect(() => {
    if (baseline === null) return;
    const previous = newestBaseline;
    if (previous !== null && compareInstants(baseline, previous) <= 0) return;
    newestBaseline = baseline;
    // The action's refresh renders this screen again with the same baseline, which asks for nothing.
    if (previous !== null) askForPurge();
  }, [baseline]);
  return null;
}

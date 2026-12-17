"use client";

import { useEffect } from "react";
import { useNavigate } from "@/components/navigation-provider";
import { belongsToList, listApplies, readFlow, writeFlow } from "@/lib/transakcje/filters-flow";

// The list, shown again after the filters screen (transaction list spec §4.5, AC12, AC37): „Pokaż wyniki"
// and Back — the button, the browser's, the iOS edge swipe — all return to this history entry, and
// this applies what the filters screen ended up with (`filters-flow.ts`): `router.replace` to the
// pending address, passed through `applyFromScreen`, so history does not grow. Nothing is drawn.
//
// It runs when the list is mounted (Back to a page Next had dropped) and on `pageshow` (the browser's
// own back/forward cache). The list is not re-rendered while the filters screen is open: it is not on
// screen. The iOS swipe preview may show the old list for a moment (accepted, spec §4.5).
//
// `closedMonths` is a comma-separated string, so that a re-render with the same months is not a new
// dependency.
export function ApplyPending({ closedMonths }: { closedMonths: string }) {
  const navigate = useNavigate();

  useEffect(() => {
    function run() {
      const record = readFlow();
      if (!belongsToList(record, window.location.search)) return;
      const closed = new Set(closedMonths.split(",").filter((month) => month !== ""));
      const search = listApplies(record, window.location.search, new Date(), (month) => closed.has(month));
      // The record is spent whether or not there was anything to apply.
      writeFlow(null);
      if (search !== null) navigate.replace(`/transakcje?${search}`, { scroll: false });
    }
    run();
    const onShow = (event: PageTransitionEvent) => {
      if (event.persisted) run();
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, [closedMonths, navigate]);

  return null;
}

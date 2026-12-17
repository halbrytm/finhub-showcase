"use client";

import { useCategoryDrawer } from "@/components/category-drawer/provider";
import { LockIcon } from "./lock-icon";

// The banner of a closed month (soft close, AC6): "Miesiąc zamknięty 3.10 · Ewa" and **Odblokuj**,
// which asks the provider to open the unlock sheet. The page reads `closed_months` and passes the
// words; after an unlock the refreshed page no longer has a closure and the banner is gone with it.
// Transakcje (one under each closed month's header, spec §4.9) and Miesiąc draw the same one. It
// names the month it is for: "Odblokuj" asks for the unlock sheet of that month, whatever month the
// screen opened on.
//
// A client component for the same reason as the selection bar: the sheet it opens belongs to the
// drawer provider, which holds everything that sits over the screen.
export function ClosedBanner({ text, month }: { text: string; month: string }) {
  const drawer = useCategoryDrawer();
  return (
    <div className="col-span-full flex items-center gap-2.5 rounded-control bg-accent-soft px-3 py-2.5 text-accent">
      <LockIcon size={16} className="shrink-0" />
      <p className="min-w-0 flex-1 t-small font-bold">{text}</p>
      <button
        type="button"
        onClick={() => drawer.requestUnlock(month, "banner")}
        className="press-text -my-2 shrink-0 px-1 py-2 t-small font-bold underline focus-ring"
      >
        Odblokuj
      </button>
    </div>
  );
}

"use client";

import { useCategoryDrawer } from "@/components/category-drawer/provider";
import { LockIcon } from "@/components/month-lock/lock-icon";

// "Odblokuj sierpień" (spec §4.7): what a closed month has where an open one has "Zamknij". It asks
// the drawer provider to open the unlock sheet, which the Transakcje banner opens in the same way;
// the sheet is one, so both screens ask the same question in the same words.
//
// Outlined, not filled: closing is the screen's primary action, undoing it is not.
export function UnlockMonthButton({ label, month }: { label: string; month: string }) {
  const drawer = useCategoryDrawer();
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      data-track="month-unlock"
      onClick={() => drawer.requestUnlock(month, "miesiac_button")}
      className="press flex h-[54px] w-full items-center justify-center gap-2 rounded-full border-[1.5px] border-accent bg-surface t-field font-bold text-accent focus-ring"
    >
      <LockIcon open size={16} strokeWidth={2} />
      {label}
    </button>
  );
}

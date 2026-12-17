"use client";

import { useEffect, useState } from "react";
import { Segmented } from "@/components/standard/segmented";
import { BUDGET_PATH, noteBudgetVia, type MiesiacView } from "@/lib/budget/entry";
import { MONTH_PARAM } from "@/lib/selected-month";

// Przepływ | Budżet at the top of the Miesiąc tab (frame B1 `eK85E`, spec §4.10 „Entry point”): the
// month carried in the address as every month screen does (AC6). The choice is not remembered: the
// Miesiąc tab always opens Przepływ (owner, 2026-10-28).
//
// The Segmented primitive (`components/standard/segmented.tsx`, AC34). The two views are two routes,
// so the control is a `nav` of links (prefetched, `aria-current`, `data-track`) and each page mounts its own: the tap notes the segment it leaves, and the control the next
// page mounts starts with its ground there (`from`) and slides to its own segment. A note older than
// a few seconds is not a tap of this navigation and is ignored.

const LEFT_FOR_MS = 3000;
let left: { view: MiesiacView; at: number } | null = null;

function leftView(): MiesiacView | undefined {
  return left !== null && Date.now() - left.at < LEFT_FOR_MS ? left.view : undefined;
}


export function MiesiacViewSwitch({ active, month }: { active: MiesiacView; month: string }) {
  // Read while mounting; cleared once it has been seen, so that a remount of this page does not slide again.
  const [from] = useState(leftView);
  useEffect(() => {
    left = null;
  }, []);

  return (
    <Segmented
      aria-label="Widok miesiąca"
      options={[
        { value: "przeplyw", label: "Przepływ", href: `/miesiac?${MONTH_PARAM}=${month}`, track: "miesiac-view-przeplyw" },
        { value: "budzet", label: "Budżet", href: `${BUDGET_PATH}?${MONTH_PARAM}=${month}`, track: "miesiac-view-budzet" },
      ]}
      value={active}
      from={from === undefined || from === active ? undefined : from}
      onChange={(view) => {
        if (view === "budzet") noteBudgetVia("segment");
        left = { view: active, at: Date.now() };
      }}
    />
  );
}

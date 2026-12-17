"use client";

import { useRef, type ComponentProps } from "react";
import { usePinned } from "@/components/pinned-bar";
import { BudgetHeader } from "./header";

// The budget month's header with its pinned bar (owner, 2026-10-28): watches the scroll
// (`components/pinned-bar.tsx`, the mechanism of Transakcje's bar) and tells `BudgetHeader` when its
// month row has collapsed into the bar. Kept apart from `BudgetHeader`, which draws both, so that the
// header stays a function of its props.
export function PinnedBudgetHeader(props: Omit<ComponentProps<typeof BudgetHeader>, "pinned" | "rowRef">) {
  const row = useRef<HTMLElement>(null);
  const pinned = usePinned(row);
  return <BudgetHeader {...props} pinned={pinned} rowRef={row} />;
}

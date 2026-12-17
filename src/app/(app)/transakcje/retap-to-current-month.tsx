"use client";

import { useEffect } from "react";
import { useNavigate } from "@/components/navigation-provider";
import { takeTabRetap } from "@/lib/tab-retap";

// One-month mode (a closed month's „zmienione", a sort other than chronological, the gaps view) at a
// month that is not the current one: a re-tap of the Transakcje tab opens the current month, with the
// same search, filters and sort (#142, /pm-cpo 2026-10-24: a re-tap on Transakcje always goes to the
// current month). The page renders this only then; at the current month the tab bar scrolls to the top.
// The stream decides for itself (`transaction-list.tsx`).
export function RetapToCurrentMonth({ href }: { href: string }) {
  const navigate = useNavigate();
  useEffect(
    () =>
      takeTabRetap("/transakcje", () => {
        navigate.push(href);
        return true;
      }),
    [navigate, href],
  );
  return null;
}

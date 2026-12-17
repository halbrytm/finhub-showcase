"use client";

import { IconGeometry } from "@/components/icons";
import { Card } from "@/components/standard/card";

import { trackAction } from "@/lib/usage/actions";
import { LINE_BASE, PressedLayer } from "@/components/pressed-layer";
import type { ChecklistItemView } from "@/lib/miesiac/view";

// The closing checklist of a past, open month (spec §4.7, frame 13): "Dane z banków do 31.08" and
// "8 transakcji bez kategorii", each ticked or not. The ticks are `_shared/month/checklist.ts`'s
// (AC31); this only draws them. A ticked item is a green circle, one that is not is the warning
// colour, as the frame's "closing notes" are (tokens: `warning-bg`, `warning-ink`).
//
// An unticked item that has somewhere to go (the uncategorised one: "lista niżej") is a link to
// it, with the frame's chevron. Frame 13's "Stany ręczne nieaktualne" is the last item (manual
// balances spec §4.4, AC19): it names the stale items and goes nowhere.
export function Checklist({ items }: { items: ChecklistItemView[] }) {
  return (
    <Card role="region" aria-label="Lista kontrolna zamknięcia" className="px-3 py-1">
      <ul className="divide-y divide-line">
        {items.map((item, index) => {
          const body = (
            <>
              <span
                className={`flex size-5 shrink-0 items-center justify-center rounded-full ${
                  item.complete ? "bg-accent-soft text-accent" : "bg-warning-bg text-warning-ink"
                }`}
              >
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  {item.complete ? <IconGeometry name="check" /> : <IconGeometry name="x-legacy" />}
                </svg>
                <span className="sr-only">{item.complete ? "Gotowe" : "Brakuje"}</span>
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="t-body font-semibold text-ink">{item.title}</span>
                {item.note !== null && <span className="t-meta text-ink-muted">{item.note}</span>}
              </span>
              {item.href !== null && (
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="shrink-0 text-ink-muted"
                  aria-hidden="true"
                >
                  <IconGeometry name="chevron-right" />
                </svg>
              )}
            </>
          );
          return (
            <li key={`${item.key}:${index}`}>
              {item.href === null ? (
                <div className="flex items-center gap-2.5 py-[11px]">{body}</div>
              ) : (
                <a
                  href={item.href}
                  data-track="month-checklist"
                  onClick={() => {
                    if (item.key === "uncategorised") trackAction("miesiac_link_opened", { target: "bez_kategorii" });
                    else if (item.key === "gaps") trackAction("miesiac_link_opened", { target: "bez_pary" });
                  }}
                  className={`${LINE_BASE} flex items-center gap-2.5 py-[11px]`}
                >
                  <PressedLayer />
                  {body}
                </a>
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

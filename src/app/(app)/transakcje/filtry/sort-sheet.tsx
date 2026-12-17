"use client";

import { trackAction } from "@/lib/usage/actions";
import { SORT_OPTIONS } from "@/lib/transakcje/filters-screen";
import type { ListSort } from "@/lib/transakcje/query";
import { Card } from "@/components/standard/card";
import { Sheet, useSheetClose } from "@/components/standard/sheet";
import { Check } from "./parts";

// „Sortuj" (spec §4.6, frame L4 `GRik7`): a sheet over the filters screen with the four sorts. A tap on
// an option selects it and closes the sheet; the filters screen shows it in its field and applies it
// with the rest. The Sheet primitive (`components/standard/sheet.tsx`) owns the native modal `<dialog>`,
// the dim, the handle and the motion. The texts are `SORT_OPTIONS`.

export function SortSheet({
  current,
  onChoose,
  onClose,
}: {
  current: ListSort;
  onChoose: (sort: ListSort) => void;
  onClose: () => void;
}) {
  return (
    <Sheet title="Sortuj" onClose={onClose}>
      <Options current={current} onChoose={onChoose} />
    </Sheet>
  );
}

function Options({ current, onChoose }: { current: ListSort; onChoose: (sort: ListSort) => void }) {
  const close = useSheetClose();
  return (
    <Card role="radiogroup" aria-label="Sortuj" className="flex flex-col px-(--space-14)">
      {SORT_OPTIONS.map((option, index) => {
        const selected = option.sort === current;
        return (
          <button
            key={option.sort}
            type="button"
            data-track="sort-option"
            role="radio"
            aria-checked={selected}
            onClick={() => {
              onChoose(option.sort);
              close();
              trackAction("sort_chosen", { sort: option.sort.replaceAll("-", "_") });
            }}
            className={`press flex items-center justify-between gap-3 py-[11px] text-left ${
              index > 0 ? "border-t border-line" : ""
            } focus-ring`}
          >
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className={`t-strong ${selected ? "" : "font-normal"}`}>{option.title}</span>
              <span className="t-caption text-ink-muted">{option.subtitle}</span>
            </span>
            {selected && <Check size={16} strokeWidth={2} className="shrink-0 text-accent" />}
          </button>
        );
      })}
    </Card>
  );
}

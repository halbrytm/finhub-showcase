"use client";

import { Sheet, useSheetClose } from "@/components/standard/sheet";

// B4c `sCW2n`: a payment's or a refund's month, picked in a sheet like the month screen's B1b — each
// year a 4×3 grid (owner, 2026-10-27), newest first, the month picked filled. A payment: the plan's
// year only; a refund: the plan's year and the next (AC30, note `jv64a`). Only those months are
// offered, so a month outside them cannot be picked. The Sheet primitive: a pick hands over its
// month and the sheet leaves by its own exit (the host closes it from `onClose`).

const SHORT = ["Sty", "Lut", "Mar", "Kwi", "Maj", "Cze", "Lip", "Sie", "Wrz", "Paź", "Lis", "Gru"];

export function MonthSheet({
  title,
  planYear,
  withNextYear,
  selected,
  onPick,
  onClose,
}: {
  /** „Miesiąc płatności” / „Miesiąc zwrotu”. */
  title: string;
  planYear: number;
  /** A refund's sheet: the next year too. */
  withNextYear: boolean;
  /** The month the row has now, or `null` for a new row. */
  selected: { month: number; yearOffset: 0 | 1 } | null;
  onPick: (month: number, yearOffset: 0 | 1) => void;
  onClose: () => void;
}) {
  return (
    <Sheet title={title} onClose={onClose}>
      <MonthGrids planYear={planYear} withNextYear={withNextYear} selected={selected} onPick={onPick} />
    </Sheet>
  );
}

function MonthGrids({
  planYear,
  withNextYear,
  selected,
  onPick,
}: {
  planYear: number;
  withNextYear: boolean;
  selected: { month: number; yearOffset: 0 | 1 } | null;
  onPick: (month: number, yearOffset: 0 | 1) => void;
}) {
  const close = useSheetClose();
  const years: { offset: 0 | 1; chip: string; tone: string }[] = [
    ...(withNextYear
      ? [{ offset: 1 as const, chip: `następny rok · liczy się w planie ${planYear + 1}`, tone: "bg-fill-muted text-ink-muted" }]
      : []),
    { offset: 0, chip: `plan ${planYear}`, tone: "bg-accent-soft text-accent" },
  ];

  return (
    <>
      {years.map(({ offset, chip, tone }) => {
        const year = planYear + offset;
        return (
          <section key={year} aria-label={String(year)} className="flex flex-col gap-(--space-8)">
            <div className="flex items-center gap-2">
              <h3 className="t-body font-bold">{year}</h3>
              <span className={`rounded-sm px-[7px] py-0.5 t-meta font-bold ${tone}`}>{chip}</span>
            </div>
            <div className="grid grid-cols-4 gap-1.5">
              {SHORT.map((label, index) => {
                const month = index + 1;
                const on = selected !== null && selected.month === month && selected.yearOffset === offset;
                return (
                  <button
                    key={month}
                    type="button"
                    aria-pressed={on}
                    aria-label={`${label} ${year}`}
                    onClick={() => {
                      onPick(month, offset);
                      close();
                    }}
                    className={
                      on
                        ? `press-accent flex h-[38px] items-center justify-center rounded-segment bg-accent t-small font-bold text-white focus-ring`
                        : `press flex h-[38px] items-center justify-center rounded-segment border border-card-line bg-surface t-small font-semibold text-ink focus-ring`
                    }
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </section>
        );
      })}
    </>
  );
}

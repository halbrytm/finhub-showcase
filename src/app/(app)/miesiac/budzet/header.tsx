"use client";

import { useEffect, useRef, useState, useTransition, type RefObject } from "react";
import { LockIcon } from "@/components/month-lock/lock-icon";
import { MonthSwitcher } from "@/components/month-switcher";
import Link from "@/components/nav-link";
import { useNavigate } from "@/components/navigation-provider";
import { PINNED_TITLE, PinnedBar } from "@/components/pinned-bar";
import { Sheet, useSheetClose } from "@/components/standard/sheet";
import { BUDGET_PATH, noteBudgetVia, planGridHref, takeBudgetVia } from "@/lib/budget/entry";
import type { SheetYear, Tone } from "@/lib/budget/screen";
import { MONTH_PARAM } from "@/lib/selected-month";
import { trackAction } from "@/lib/usage/actions";
import { track } from "@/lib/usage/client";
import { Icon } from "./icons";

// The budget month's header (frame B1 `riUZX`; B2 has the same, frame-review note `ri0fY`): the
// month as the title, which opens the month sheet (B1b `S2NBUp`), the plan's chip under it with
// „Plan roku ›” beside it (B1 `c06oS`; task E4), and ‹ › stepping one month, across a year's end
// too. The page decides which months exist (`monthBounds`); this only draws them and goes there.
// „Plan roku ›” opens the grid of the month's year; it is drawn with the chip, so only where that
// year has a plan (B2's note: after „Utwórz plan” the draft month's „Plan roku ›” leads to the grid;
// the grid's year switch lists years with a plan only, §4.10).
//
// The month row (the title and ‹ ›) collapses into Transakcje's pinned bar as the screen scrolls (owner,
// 2026-10-28; `components/pinned-bar.tsx`). The bar is Przepływ's, one 45 px bar on both views (frame review,
// 2026-10-29): „Miesiąc” as its title, then `MonthSwitcher size="compact"` — ‹ month name ›. The stepping goes
// through its `onGo`, so Budżet keeps its address, `via` note and `scroll: false`; the switcher tracks
// `month_jump` itself. While the bar shows, the full title and arrows are `inert` and `aria-hidden`; the chip
// row stays and scrolls away. The month sheet opens from the full title only.
// Whether it shows is `pinned`, from `PinnedBudgetHeader` (`month-row.tsx`), which watches the scroll.

const CHIP: Record<Tone, string> = {
  approved: "bg-accent-soft text-accent",
  draft: "bg-fill-muted text-ink-muted",
};

const ARROW =
  "press flex size-8 items-center justify-center rounded-full bg-surface text-ink disabled:opacity-(--opacity-disabled)";

const SHORT = ["Sty", "Lut", "Mar", "Kwi", "Maj", "Cze", "Lip", "Sie", "Wrz", "Paź", "Lis", "Gru"];

function hrefOf(month: string): string {
  return `${BUDGET_PATH}?${MONTH_PARAM}=${month}`;
}

export function BudgetHeader({
  month,
  title,
  chip,
  previous,
  next,
  sheet,
  closed = false,
  closedMonths = [],
  pinned = false,
  rowRef,
}: {
  month: string;
  title: string;
  chip: { text: string; tone: Tone } | null;
  previous: string | null;
  next: string | null;
  sheet: SheetYear[];
  /** The month shown is closed: the padlock after the title (frame Z2 `AmiU6`). */
  closed?: boolean;
  /** Every closed month (`YYYY-MM`): the month sheet marks them with the same padlock. */
  closedMonths?: readonly string[];
  /** The month row has collapsed into the pinned bar. */
  pinned?: boolean;
  /** The header, for the scroll watcher to measure where the row starts. */
  rowRef?: RefObject<HTMLElement | null>;
}) {
  const navigate = useNavigate();
  const [pending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);

  function step(target: string, direction: "prev" | "next") {
    noteBudgetVia("arrows");
    trackAction("month_jump", { screen: BUDGET_PATH, direction });
    startTransition(() => navigate.push(hrefOf(target), { scroll: false }));
  }

  return (
    <header ref={rowRef} className="flex items-center justify-between gap-3">
      <div className="flex min-w-0 flex-col gap-[3px]">
        <button
          type="button"
          aria-hidden={pinned}
          inert={pinned}
          aria-haspopup="dialog"
          data-track="budget-month-title"
          onClick={() => setOpen(true)}
          className="press-text flex items-center gap-1.5 text-left"
        >
          <h1 className="t-display text-ink">{title}</h1>
          {closed && (
            <span role="img" aria-label="Miesiąc zamknięty" className="flex text-ink-muted">
              <LockIcon size={20} />
            </span>
          )}
          <Icon name="chevron-down" size={20} className="text-ink-muted" />
        </button>
        {chip !== null && (
          <div className="flex items-center gap-1.5">
            <span className={`rounded-sm px-[7px] py-0.5 t-meta font-bold ${CHIP[chip.tone]}`}>{chip.text}</span>
            <Link
              href={planGridHref(Number(month.slice(0, 4)))}
              data-track="budget-plan-year"
              className="press-text t-caption font-bold whitespace-nowrap text-accent"
            >
              Plan roku ›
            </Link>
          </div>
        )}
      </div>
      <div
        role="group"
        aria-label="Wybór miesiąca"
        aria-busy={pending}
        aria-hidden={pinned}
        inert={pinned}
        className="flex shrink-0 gap-1.5"
      >
        <Arrows previous={previous} next={next} step={step} className={ARROW} size={20} />
      </div>
      <PinnedBar pinned={pinned} data-month-bar="">
        <h1 className={PINNED_TITLE}>Miesiąc</h1>
        <MonthSwitcher
          label={title}
          previous={previous}
          next={next}
          basePath={BUDGET_PATH}
          query=""
          size="compact"
          closed={closed}
          onGo={(target) => {
            noteBudgetVia("arrows");
            navigate.push(hrefOf(target), { scroll: false });
          }}
        />
      </PinnedBar>
      {open && (
        <MonthSheet
          month={month}
          years={sheet}
          closedMonths={closedMonths}
          onPick={(target) => {
            // The sheet closes itself after its exit (`onClose`); the pick only goes to its month.
            if (target !== month) {
              // #229: the sheet's pick is its own `via` and its own `month_jump` direction.
              noteBudgetVia("sheet");
              trackAction("month_jump", { screen: BUDGET_PATH, direction: "pick" });
              startTransition(() => navigate.push(hrefOf(target), { scroll: false }));
            }
          }}
          onClose={() => setOpen(false)}
        />
      )}
    </header>
  );
}

// ‹ and ›, in the full row and in the bar.
function Arrows({
  previous,
  next,
  step,
  className,
  size,
}: {
  previous: string | null;
  next: string | null;
  step: (target: string, direction: "prev" | "next") => void;
  className: string;
  size: number;
}) {
  return (
    <>
      <button
        type="button"
        aria-label="Poprzedni miesiąc"
        data-track="month-prev"
        disabled={previous === null}
        onClick={() => previous !== null && step(previous, "prev")}
        className={className}
      >
        <Icon name="chevron-left" size={size} />
      </button>
      <button
        type="button"
        aria-label="Następny miesiąc"
        data-track="month-next"
        disabled={next === null}
        onClick={() => next !== null && step(next, "next")}
        className={className}
      >
        <Icon name="chevron-right" size={size} />
      </button>
    </>
  );
}

// B1b: every year of the sheet as a 4×3 grid (owner, 2026-10-27), newest first; the month shown is
// filled. The Sheet primitive (`components/standard/sheet.tsx`): a pick starts the move to its month
// and the sheet leaves after its exit.
function MonthSheet({
  month,
  years,
  closedMonths,
  onPick,
  onClose,
}: {
  month: string;
  years: SheetYear[];
  closedMonths: readonly string[];
  onPick: (month: string) => void;
  onClose: () => void;
}) {
  return (
    <Sheet title="Wybierz miesiąc" onClose={onClose}>
      <MonthGrids month={month} years={years} closedMonths={closedMonths} onPick={onPick} />
    </Sheet>
  );
}

function MonthGrids({
  month,
  years,
  closedMonths,
  onPick,
}: {
  month: string;
  years: SheetYear[];
  closedMonths: readonly string[];
  onPick: (month: string) => void;
}) {
  const close = useSheetClose();
  return (
    <>
      {years.map(({ year, chip }) => (
        <section key={year} aria-label={String(year)} className="flex flex-col gap-(--space-8)">
          <div className="flex items-center gap-2">
            <h3 className="t-body font-bold">{year}</h3>
            {chip !== null && (
              <span className={`rounded-sm px-[7px] py-0.5 t-meta font-bold ${CHIP[chip.tone]}`}>{chip.text}</span>
            )}
          </div>
          <div className="grid grid-cols-4 gap-1.5">
            {SHORT.map((label, index) => {
              const key = `${year}-${String(index + 1).padStart(2, "0")}`;
              const selected = key === month;
              const locked = closedMonths.includes(key);
              return (
                <button
                  key={key}
                  type="button"
                  aria-current={selected ? "date" : undefined}
                  data-track="budget-month-pick"
                  onClick={() => {
                    onPick(key);
                    close();
                  }}
                  className={
                    selected
                      ? "press-accent focus-ring flex h-[38px] items-center justify-center rounded-segment bg-accent t-small font-bold text-white"
                      : "press focus-ring flex h-[38px] items-center justify-center rounded-segment bg-surface t-small font-semibold text-ink"
                  }
                >
                  {label}
                  {locked && (
                    <span role="img" aria-label="zamknięty" className={`ml-[3px] flex ${selected ? "" : "text-ink-muted"}`}>
                      <LockIcon size={12} strokeWidth={2.5} />
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </section>
      ))}
    </>
  );
}

/** `budget_month_viewed` (`.ai/design/usage-events.md` → „Budżet”), once per month shown. */
export function BudgetMonthViewed({
  month,
  planState,
  relative,
}: {
  month: string;
  planState: "none" | "draft" | "approved";
  relative: "current" | "past" | "future";
}) {
  const sent = useRef<string | null>(null);
  useEffect(() => {
    if (sent.current === month) return;
    sent.current = month;
    track("budget_month_viewed", { plan_state: planState, month: relative, via: takeBudgetVia() });
  }, [month, planState, relative]);
  return null;
}

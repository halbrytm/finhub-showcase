"use client";

import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "@/components/nav-link";
import { useNavigationActions } from "@/components/navigation-provider";
import { LINE_BASE, PressedLayer } from "@/components/pressed-layer";
import { Card } from "@/components/standard/card";
import { trackAction } from "@/lib/usage/actions";
import { monthsBackBucket } from "@shared/usage/buckets.ts";
import type { SavingsView } from "@shared/savings/series.ts";
import {
  MODE_PARAM,
  SELECTED_PARAM,
  WINDOW_PARAM,
  archiveDropLines,
  chartAction,
  chartTitle,
  interestSection,
  listTitle,
  listTotal,
  parseMode,
  parseSelected,
  parseWindowEnd,
  positionRows,
  savingsChart,
  savingsHeader,
  savingsNumbers,
  savingsQuery,
  savingsStrip,
  type SavingsMode,
} from "@shared/savings/screen.ts";
import { currentMonthOf, isCurrentWindow, monthsBack, shiftWindowEnd } from "@shared/savings/window.ts";
import { Chart } from "./chart";
import { FadeText, useReorderSlide } from "./motion";
import { BackBar, Chevron, Chip, ChartAction, NumbersLine, SectionTitle, TONE_TEXT } from "./ui";

// The savings screen (spec §4.2, AC2, AC7, AC9–AC17; frames O2, O2b, O2c, O2d): the header, the
// 12-month chart with its switch, the list of every position and the interest of the statement
// accounts, for today or for a tapped month, in Stan or Zmiana.
//
// Every figure is S1's (`loadSavings`, read on the server); what the screen shows for a mode and a
// month is `_shared/savings/screen.ts`, rebuilt here on every tap without asking the server, so a tap
// answers at once and the figures cross-fade (AC22a).
//
// THE LIST'S ORDER (AC2a, AC22d). The rows come in `listOrder`'s order for the shown month — largest
// balance first, the same in both modes — while the chart stacks every bar in today's order (`listOrder`
// for the current month, §4.2 f1e0593, S3 #162), so a tapped month can reorder the list and never the
// stack. When a tap changes the order, the rows slide to their new places (`useReorderSlide`, FLIP on
// transforms; none under reduced motion).
//
// THE ADDRESS (AC16, AC17). Mode and selection live in the address (`?tryb=zmiana&wybrany=2026-04`),
// written with `history.replaceState` (no new history entry) whenever they change, never while a
// navigation is on its way (`inFlight()`, see `navigation-provider.tsx`: Next's patched `replaceState`
// would cancel it). A position opened from here carries the same two parameters: it opens on that month
// (AC16), and its „‹ Oszczędności” comes back to exactly this address (AC17). Coming back by the
// browser's own Back restores the address too, and the screen reads its state from the address it
// mounts on (`useSearchParams`), not from the server render it was cached with.
//
// THE WINDOW (AC12a–c, AC13, AC17; task S4, #163). The view holds the whole history; the chart shows the
// 12 months of a window, ending at the current month unless a swipe panned it (`Chart`). The window is a
// third piece of the address (`?okno=2026-04`, absent for the default window), kept the same way, so a
// detail opened from a panned chart comes back to it (AC17). Panning changes the chart only — its bars,
// scale, title and action — never the selection, the header, the list or the interest (AC12a). „dziś ›”
// returns the window to the current month, and so does „pokaż dziś ×”; tapping the selected bar again
// only clears the selection and leaves the window where it is (AC13, amended c2e2d45).

const PLOT_HEIGHT = 120;
/** A bar's opacity when another month is selected (frame O2b). */
const FADED = 0.35;

export function SavingsScreen({ view, staleKeys }: { view: SavingsView; staleKeys: readonly string[] }) {
  const params = useSearchParams();
  const navigation = useNavigationActions();
  const [mode, setMode] = useState<SavingsMode>(() => parseMode(params.get(MODE_PARAM)));
  const [selected, setSelected] = useState<string | null>(() => parseSelected(params.get(SELECTED_PARAM), view.months));
  const [windowEnd, setWindowEnd] = useState<string | null>(() => parseWindowEnd(params.get(WINDOW_PARAM), view.months));
  const stale = useMemo(() => new Set(staleKeys), [staleKeys]);
  const query = savingsQuery(mode, selected, windowEnd);

  useEffect(() => {
    const target = `${window.location.pathname}${query}`;
    if (`${window.location.pathname}${window.location.search}` === target) return;
    if (navigation !== null && navigation.inFlight()) return;
    window.history.replaceState(null, "", target);
  }, [query, navigation]);

  const current = currentMonthOf(view.months);
  const shown = selected ?? current;
  const chart = useMemo(() => savingsChart(view, mode, PLOT_HEIGHT, windowEnd), [view, mode, windowEnd]);
  const strip = useMemo(() => savingsStrip(view, mode, windowEnd), [view, mode, windowEnd]);
  // The list in its order for the shown month (AC2a); the chart above stacks in today's order instead.
  const rows = positionRows(view, mode, selected, stale);
  const list = useRef<HTMLUListElement>(null);
  useReorderSlide(list, rows.map((row) => row.key));

  function changeMode(next: SavingsMode) {
    setMode(next);
    trackAction("savings_chart", { screen: "savings", action: next === "zmiana" ? "mode_zmiana" : "mode_stan" });
  }

  function tap(month: string) {
    if (selected === month) {
      // AC13 (amended c2e2d45): the selected bar tapped again clears the selection and keeps the window.
      setSelected(null);
      trackAction("savings_chart", { screen: "savings", action: "month_cleared" });
      return;
    }
    setSelected(month);
    const back = monthsBackBucket(monthsBack(view.months, month));
    trackAction("savings_chart", { screen: "savings", action: "month_selected", ...(back === null ? {} : { months_back: back }) });
  }

  /** AC13: „pokaż dziś ×” — the selection cleared, today shown, the window back at the current month. */
  function clear() {
    setSelected(null);
    setWindowEnd(null);
    trackAction("savings_chart", { screen: "savings", action: "month_cleared" });
  }

  /** AC12b: „dziś ›” returns the window to the current month. */
  function toToday() {
    setWindowEnd(null);
    trackAction("savings_chart", { screen: "savings", action: "window_today" });
  }

  /** AC12a: a swipe moved the window; the selection stays. Sent once per swipe that moves it. */
  function pan(delta: number) {
    const end = shiftWindowEnd(view.months, windowEnd, delta);
    const next = isCurrentWindow(view.months, end) ? null : end;
    if (next === windowEnd) return;
    setWindowEnd(next);
    const back = monthsBackBucket(monthsBack(view.months, end));
    trackAction("savings_chart", { screen: "savings", action: "window_panned", ...(back === null ? {} : { months_back: back }) });
  }

  if (view.positions.length === 0) {
    return (
      <main data-sections className="flex flex-col gap-(--space-20) px-4 pt-1 pb-6">
        <BackBar href="/" label="Home" />
        <div className="flex flex-col gap-(--space-8)">
          <p className="t-label text-ink-muted">OSZCZĘDNOŚCI I INWESTYCJE</p>
          <p className="t-body text-ink-muted">Brak pozycji</p>
        </div>
      </main>
    );
  }

  const header = savingsHeader(view, mode, selected);
  const total = listTotal(view, mode, selected);
  const interest = interestSection(view, selected);
  const drops = archiveDropLines(view, mode, windowEnd);
  const inWindow = isCurrentWindow(view.months, windowEnd);

  return (
    <main data-sections className="flex flex-col gap-(--space-20) px-4 pt-1 pb-6">
      <BackBar href="/" label="Home" />

      <header data-testid="savings-header" className="-mt-2 flex flex-col gap-1.5">
        <p className="t-label text-ink-muted">OSZCZĘDNOŚCI I INWESTYCJE</p>
        <h1 className="t-hero text-ink">
          <FadeText text={header.figure} />
        </h1>
        <div className="flex items-center gap-1.5">
          <Chip figure={header.chip} />
          <FadeText text={header.description} className="t-caption text-ink-muted" />
        </div>
        {header.incomplete !== null && (
          <p data-testid="savings-incomplete" className="t-meta text-ink-muted">
            {header.incomplete}
          </p>
        )}
      </header>

      <section aria-label="Ostatnie 12 miesięcy" className="flex flex-col gap-(--space-8)">
        <div className="flex min-h-[18px] items-center justify-between">
          <SectionTitle>{chartTitle(view.months, windowEnd)}</SectionTitle>
          <ChartAction action={chartAction(view.months, windowEnd, selected)} onClear={clear} onToday={toToday} />
        </div>
        <Chart
          series={chart}
          strip={strip}
          mode={mode}
          plotHeight={PLOT_HEIGHT}
          marks={{
            bold: selected,
            opacity: (month) => (selected === null || selected === month ? 1 : FADED),
            inProgress: shown === current && inWindow ? current : null,
            selected,
          }}
          onModeChange={changeMode}
          onTap={tap}
          onPan={pan}
        >
          <NumbersLine figures={savingsNumbers(view, mode, shown)} />
          {drops.map((line) => (
            <p key={line} data-testid="savings-archive-drop" className="t-meta text-ink-muted">
              {line}
            </p>
          ))}
        </Chart>
      </section>

      <section aria-label="Pozycje" className="flex flex-col gap-(--space-8)">
        <SectionTitle>{listTitle(view, mode, selected)}</SectionTitle>
        <Card className="px-3 py-0.5">
        <ul ref={list} className="relative flex flex-col">
          {rows.map((row) => (
            <li key={row.key} data-position={row.key} className="savings-move border-b border-line">
              <Link
                href={`/oszczednosci/${row.id}${query}`}
                data-track="savings-position"
                usage={{ name: "savings_position_opened", props: { kind: row.kind, with_month: selected !== null } }}
                className={`${LINE_BASE} flex items-center gap-2.5 py-[11px] focus-ring`}
              >
                <span aria-hidden="true" className="size-2.5 shrink-0 rounded-xs" style={{ backgroundColor: row.colour }} />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex min-w-0 items-center gap-[5px]">
                    <span className="truncate t-body font-semibold text-ink">{row.name}</span>
                    {row.stale && (
                      <span data-stale-dot role="img" aria-label="do aktualizacji" className="size-[5px] shrink-0 rounded-full bg-stale" />
                    )}
                  </span>
                  <FadeText text={row.meta} className="t-meta text-ink-muted" />
                  {row.warning !== null && (
                    <span data-testid="savings-mismatch" className="t-meta font-semibold text-warning-ink">
                      {row.warning}
                    </span>
                  )}
                </span>
                {row.amount !== null && (
                  <FadeText
                    text={row.amount}
                    className={`shrink-0 justify-items-end text-right t-body whitespace-nowrap ${
                      mode === "zmiana" ? `font-bold ${TONE_TEXT[row.tone]}` : "font-semibold text-ink"
                    }`}
                  />
                )}
                <Chevron />
                <PressedLayer />
              </Link>
            </li>
          ))}
          <li data-testid="savings-total" className="flex items-baseline justify-between gap-3 py-2.5">
            <FadeText text={total.label} className="t-caption font-bold text-ink-muted" />
            <FadeText text={total.amount} className="justify-items-end text-right t-small font-bold whitespace-nowrap text-ink" />
          </li>
        </ul>
        </Card>
      </section>

      {interest !== null && (
        <section aria-label="Odsetki" className="flex flex-col gap-(--space-8)">
          <SectionTitle>ODSETKI · KONTA OSZCZĘDNOŚCIOWE</SectionTitle>
          <Card data-testid="savings-interest" className="flex flex-col gap-2 p-3">
            {interest.rows.map((row, index) => (
              <div key={index} className="flex items-baseline justify-between gap-3">
                <FadeText text={row.label} className="t-small font-semibold text-ink-muted" />
                <FadeText
                  text={row.amount.text}
                  className={`justify-items-end text-right t-small font-bold whitespace-nowrap ${TONE_TEXT[row.amount.tone]}`}
                />
              </div>
            ))}
            <p className="t-meta text-ink-muted">{interest.note}</p>
          </Card>
        </section>
      )}
    </main>
  );
}

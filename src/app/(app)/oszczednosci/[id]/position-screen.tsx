"use client";

import { IconGeometry } from "@/components/icons";

import { useSearchParams } from "next/navigation";
import { useMemo, useState, type ReactNode } from "react";
import Link from "@/components/nav-link";
import { LINE_BASE, PressedLayer } from "@/components/pressed-layer";
import { Button } from "@/components/standard/button";
import { Card } from "@/components/standard/card";
import { trackAction } from "@/lib/usage/actions";
import { monthsBackBucket } from "@shared/usage/buckets.ts";
import type { PositionSeries } from "@shared/savings/series.ts";
import {
  MODE_PARAM,
  MONTH_ROWS_SHOWN,
  SELECTED_PARAM,
  WINDOW_PARAM,
  allTransactionsHref,
  chartAction,
  chartTitle,
  monthRows,
  parseMode,
  parseSelected,
  parseWindowEnd,
  positionChart,
  positionHeader,
  positionNumbers,
  positionStrip,
  savingsQuery,
  type SavingsMode,
} from "@shared/savings/screen.ts";
import { currentMonthOf, isCurrentWindow, monthsBack, shiftWindowEnd } from "@shared/savings/window.ts";
import { Chart } from "../chart";
import { FadeText } from "../motion";
import { BackBar, ChartAction, Chevron, NumbersLine, SectionTitle, TONE_TEXT } from "../ui";

// A position's detail (spec §4.3, AC16, AC18–AC21; frames O3, O3b, O3c, O3d): its colour, name,
// today's balance and source; the same chart, switch, scale and taps as the savings screen, for this
// one position (Zmiana: gains in its colour, losses red); „Miesiąc po miesiącu”, newest first, seven
// then „Pokaż wcześniejsze miesiące”; and at the bottom the way to update it.
//
// THE ADDRESS. The savings screen opens this one with its own mode and selected month
// (`?tryb=…&wybrany=…`): the detail opens on that mode and month (AC16), and „‹ Oszczędności” goes back
// to the savings screen with exactly those two (AC17) — read once, from the address this screen was
// opened with, so that taps here never change where Back leads. A tap here changes this screen only.
//
// THE SHOWN MONTH. With nothing selected the detail shows the current month, and every bar is at full
// colour, as on the savings screen (owner's option a for O2, applied to O3–O3d in /pm-cpo's frame review
// of 2026-10-25). A tapped month takes its place as on O2b: the other bars fade (to 0.55), its label
// turns bold, and its row in „Miesiąc po miesiącu” is highlighted (the rule beside the frames), the list
// opening further when the row is past the first seven.
//
// THE WINDOW (§4.3 „the same … panning”, AC12a–c, AC13, AC17; task S4, #163). The chart pans over the
// position's whole history as the savings screen's does, and „Miesiąc po miesiącu” lists that whole
// history. The detail opens on the savings screen's window (`?okno=…`, carried in the address with the
// mode and month), so the month it opens on is in view as it was there; panning here, like a tap here,
// changes this screen only, and „‹ Oszczędności” goes back to the window the savings screen had (AC17):
// its address is `opened.query`, read once from the address this screen was opened with, never from the
// detail's own window; the browser's Back returns to the savings screen's own address, which holds it too.

const PLOT_HEIGHT = 100;
/** The other bars' opacity in a detail while a month is selected (frames O3–O3d). */
const FADED = 0.55;

export function PositionScreen({ series }: { series: PositionSeries }) {
  const params = useSearchParams();
  const months = useMemo(() => series.months.map((cell) => cell.month), [series]);
  const [opened] = useState(() => {
    const mode = parseMode(params.get(MODE_PARAM));
    const selected = parseSelected(params.get(SELECTED_PARAM), months);
    const windowEnd = parseWindowEnd(params.get(WINDOW_PARAM), months);
    return { mode, selected, windowEnd, query: savingsQuery(mode, selected, windowEnd) };
  });
  const [mode, setMode] = useState<SavingsMode>(opened.mode);
  const [selected, setSelected] = useState<string | null>(opened.selected);
  const [windowEnd, setWindowEnd] = useState<string | null>(opened.windowEnd);
  const [showAll, setShowAll] = useState(false);

  const { id, kind } = series.position;
  const current = currentMonthOf(months);
  const shown = selected ?? current;
  const inWindow = isCurrentWindow(months, windowEnd);
  const chart = useMemo(() => positionChart(series, mode, PLOT_HEIGHT, windowEnd), [series, mode, windowEnd]);
  const strip = useMemo(() => positionStrip(series, mode, windowEnd), [series, mode, windowEnd]);
  const header = positionHeader(series);
  const numbers = positionNumbers(series, mode, shown);
  const { rows, before } = monthRows(series);
  const selectedIndex = selected === null ? -1 : rows.findIndex((row) => row.month === selected);
  const expanded = showAll || rows.length <= MONTH_ROWS_SHOWN || selectedIndex >= MONTH_ROWS_SHOWN;
  const visible = expanded ? rows : rows.slice(0, MONTH_ROWS_SHOWN);
  const here = `/oszczednosci/${id}${opened.query}`;

  function changeMode(next: SavingsMode) {
    setMode(next);
    trackAction("savings_chart", { screen: "position", action: next === "zmiana" ? "mode_zmiana" : "mode_stan" });
  }

  function tap(month: string) {
    if (selected === month) {
      // AC13 (amended c2e2d45): the selected bar tapped again clears the selection and keeps the window.
      setSelected(null);
      trackAction("savings_chart", { screen: "position", action: "month_cleared" });
      return;
    }
    setSelected(month);
    const back = monthsBackBucket(monthsBack(months, month));
    trackAction("savings_chart", { screen: "position", action: "month_selected", ...(back === null ? {} : { months_back: back }) });
  }

  /** AC13: „pokaż dziś ×” — the selection cleared, today shown, the window back at the current month. */
  function clear() {
    setSelected(null);
    setWindowEnd(null);
    trackAction("savings_chart", { screen: "position", action: "month_cleared" });
  }

  /** AC12b: „dziś ›” returns the window to the current month. */
  function toToday() {
    setWindowEnd(null);
    trackAction("savings_chart", { screen: "position", action: "window_today" });
  }

  /** AC12a: a swipe moved the window; the selection stays. Sent once per swipe that moves it. */
  function pan(delta: number) {
    const end = shiftWindowEnd(months, windowEnd, delta);
    const next = isCurrentWindow(months, end) ? null : end;
    if (next === windowEnd) return;
    setWindowEnd(next);
    const back = monthsBackBucket(monthsBack(months, end));
    trackAction("savings_chart", { screen: "position", action: "window_panned", ...(back === null ? {} : { months_back: back }) });
  }

  return (
    <main data-sections className="flex flex-col gap-(--space-20) px-4 pt-1 pb-6">
      <BackBar href={`/oszczednosci${opened.query}`} label="Oszczędności" />

      <header data-testid="position-header" className="-mt-2 flex flex-col gap-1.5">
        <div className="flex items-center gap-2">
          <span aria-hidden="true" className="size-3 shrink-0 rounded-xs" style={{ backgroundColor: header.colour }} />
          <h1 className="min-w-0 t-title break-words text-ink">{header.name}</h1>
        </div>
        <p data-testid="position-balance" className="t-hero text-ink">
          {header.balance}
        </p>
        <p data-testid="position-source" className="t-caption text-ink-muted">
          {header.source}
        </p>
        {header.warning !== null && (
          <p data-testid="savings-mismatch" className="t-caption font-semibold text-warning-ink">
            {header.warning}
          </p>
        )}
      </header>

      <section aria-label="Ostatnie 12 miesięcy" className="flex flex-col gap-(--space-8)">
        <div className="flex min-h-[18px] items-center justify-between">
          <SectionTitle>{chartTitle(months, windowEnd)}</SectionTitle>
          <ChartAction action={chartAction(months, windowEnd, selected)} onClear={clear} onToday={toToday} />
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
          {numbers !== null && <NumbersLine figures={numbers} />}
        </Chart>
      </section>

      <section aria-label="Miesiąc po miesiącu" className="flex flex-col gap-(--space-8)">
        <SectionTitle>MIESIĄC PO MIESIĄCU</SectionTitle>
        <Card className="px-3 py-0.5">
        <ul className="flex flex-col">
          {series.currency === "mixed" && (
            <li className="py-2.5 t-caption text-ink-muted">{header.source}</li>
          )}
          {visible.map((row) => {
            const highlighted = row.month === selected;
            const content = (
              <>
                {/* The tapped month's row, highlighted (the rule beside the frames); it fades in and out. */}
                <span
                  aria-hidden="true"
                  className="savings-fade absolute inset-y-0 -right-2 -left-2 -z-20 rounded-segment bg-canvas"
                  style={{ opacity: highlighted ? 1 : 0 }}
                />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="t-small font-semibold text-ink">{row.title}</span>
                  <span className="t-meta text-ink-muted">{row.meta}</span>
                </span>
                <span className="flex shrink-0 flex-col items-end gap-0.5">
                  <span className="t-small font-semibold whitespace-nowrap text-ink">{row.balance}</span>
                  <FadeText
                    text={row.change.text}
                    className={`justify-items-end t-meta font-bold whitespace-nowrap ${TONE_TEXT[row.change.tone]}`}
                  />
                </span>
              </>
            );
            return (
              <li
                key={row.month}
                data-month-row={row.month}
                data-highlighted={highlighted ? "true" : undefined}
                className="border-b border-line last:border-b-0"
              >
                {row.transactionsHref === null ? (
                  <div className="relative isolate flex items-center gap-2 py-2.5">{content}</div>
                ) : (
                  <Link
                    href={row.transactionsHref}
                    data-track="savings-month-row"
                    usage={{ name: "savings_action", props: { action: "transactions_month" } }}
                    className={`${LINE_BASE} flex items-center gap-2 py-2.5 focus-ring`}
                  >
                    {content}
                    <Chevron />
                    <PressedLayer />
                  </Link>
                )}
              </li>
            );
          })}
          {expanded && before !== null && (
            <li data-testid="position-before" className="py-2.5 t-meta text-ink-muted">
              {before}
            </li>
          )}
        </ul>
        </Card>
        {!expanded && (
          <Button variant="text" data-track="savings-more-months" onClick={() => setShowAll(true)} className="w-fit">
            Pokaż wcześniejsze miesiące
          </Button>
        )}
      </section>

      {kind === "manual" && series.archivedMonth === null && (
        <Button
          variant="primary"
          href={`/wiecej/aktualizacja-salda/${id}?wroc=${encodeURIComponent(here)}`}
          data-track="savings-update"
          usage={{ name: "savings_action", props: { action: "update_balance" } }}
          className="w-full"
        >
          <RefreshIcon />
          Zaktualizuj stan
        </Button>
      )}
      {kind === "statement" && (
        <div className="flex gap-2.5">
          <Button
            variant="outline"
            href="/wiecej/polaczenia#sosna"
            data-track="savings-upload"
            usage={{ name: "savings_action", props: { action: "upload_statement" } }}
            className="min-w-0 flex-1"
          >
            <UploadIcon />
            Wgraj wyciąg
          </Button>
          <Button
            variant="outline"
            href={allTransactionsHref(id, shown)}
            data-track="savings-transactions"
            usage={{ name: "savings_action", props: { action: "transactions_all" } }}
            className="min-w-0 flex-1"
          >
            <ListIcon />
            Transakcje
          </Button>
        </div>
      )}
    </main>
  );
}

// Lucide icons (refresh-cw, upload, list), inlined so no dependency is added; stroke is currentColor.
function Icon({ children }: { children: ReactNode }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  );
}

function RefreshIcon() {
  return (
    <Icon>
      <IconGeometry name="refresh-cw" />
    </Icon>
  );
}

function UploadIcon() {
  return (
    <Icon>
      <IconGeometry name="upload" />
    </Icon>
  );
}

function ListIcon() {
  return (
    <Icon>
      <IconGeometry name="list-legacy" />
    </Icon>
  );
}

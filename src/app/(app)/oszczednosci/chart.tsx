"use client";

import { useId, useRef, type MouseEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import type { ChartBar, ChartScale, ChartSeries, ChartStrip, SavingsMode } from "@shared/savings/screen.ts";
import { monthAbbreviation } from "@shared/savings/screen.ts";
import { yearBoundaries, yearBoundary } from "@shared/savings/window.ts";
import { Card } from "@/components/standard/card";
import { Segmented } from "@/components/standard/segmented";
import { notePointerAction } from "@/lib/usage/actions";
import { FadeText, useCrossFade } from "./motion";

// The 12-month chart of the savings screen and of a position's detail (spec §4.2, §4.3, AC9–AC13,
// AC12a–d, AC22a–b, AC22e; frames O2–O3d, O2e, „Wykres”): a card with the description and the Stan |
// Zmiana switch, the value scale on the left, the bars, the month labels and, where the window crosses a
// year, the year marker. SVG, no chart library, no gesture library.
//
// GEOMETRY. The window's 12 bars are drawn in a 290-unit-wide box (frames: 12 bars with 5 pt gaps in
// 290 pt), stretched to the plot's width (`preserveAspectRatio="none"`), the plot's height in pixels.
// Every segment is a rect of height 1 at y = 0, placed and sized by `transform: translate(x, y) scale(1,
// h)` from that fixed baseline, so a mode switch moves it from its old height and place to its new one
// by a transform alone (`savings-move`, AC22b). Strokes do not scale (`vector-effect`). The frames round
// a bar's free end by 4 pt (Stan) or 3 pt (Zmiana); a scaled rect cannot round, so the corners are cut
// by two small shapes in the card's colour that travel with the bar's end. A faded bar (AC12) is its
// segments at a lower opacity; the corner shapes stay opaque, so the corners stay round.
//
// THE STRIP (task S4, #163; AC12a, AC22e). Every month of the history has its bar, at a fixed place:
// month i of the history sits at x = i × (bar + gap), so a bar never moves sideways when the window
// changes. The bars, their month labels, the dashes and the year markers ride on one layer (the „pan
// layer”), translated so that the window's 12 show; the plot clips it at its sides (`overflow-x: clip`,
// with 2 px to spare for the current month's outline) and an SVG clip keeps a taller neighbour inside the
// plot's height while it slides in. Only the window's 12 bars are the chart — they alone carry the
// `data-bar`, `data-segment` and `data-month-label` marks and have a button; the others are scenery for
// the swipe. The scale is the window's (AC12c), so a bar beside the window may be cut at the top while it
// passes.
//
// THE SWIPE (AC12a, §4.4). Pointer events on the plot, with `touch-action: pan-y pinch-zoom`, so a
// vertical drag still scrolls the page (the browser takes it and cancels the pointer) while a horizontal
// one comes here:
//   - a pointer that has moved less than 8 px is still a tap (the bar's button gets its click);
//   - past 8 px, more across than down is a swipe: the layer follows the finger, written straight to the
//     layer's style (no React render per move), held between the history's bounds — no further back
//     than the history's first month, no further on than the current month, and at most 12 months per
//     swipe (the strip is the whole history, so nothing beyond is missing; 12 keeps one swipe one
//     window); more down than across is left to the page;
//   - on release the window moves by the whole months nearest the distance dragged (half a month's width
//     or more is a month), the layer is set to the new window's place with its transition switched back
//     on, so it snaps from where the finger left it (`savings-pan`, 250 ms ease-out, a transform; 0 s
//     under reduced motion, AC23), and the click a swipe ends with is swallowed;
//   - with 12 months of history or fewer there is nothing to pan to (§8): no handlers, the page's own
//     touch behaviour.
// „dziś ›” and „pokaż dziś ×” move the window by state; the layer's transform changes and the same
// transition snaps it (AC22e).
//
// The scale's lines and labels, the zero line and the bars' „—” change with the mode or the window; they
// cross-fade as one layer (`useCrossFade`).
//
// TAPS. Each month of the window is a button over its bar and label, named with the month and its total
// (AC12, the brief's accessibility rule); `aria-pressed` says which is selected.

const WIDTH = 290;
const GAP = 5;
/** The window's bars: always 12 (AC12a). */
const WINDOW = 12;
const BAR = (WIDTH - GAP * (WINDOW - 1)) / WINDOW;
/** One month's place: a bar and the gap after it. */
const SLOT = BAR + GAP;
/** A pointer's travel, in px, below which it is still a tap. */
const SLOP_PX = 8;
/** The month labels' row and the years' row (frame „Etykiety”, „Lata”), and the 6 pt between rows. */
const LABEL_ROW_PX = 12;
const YEAR_ROW_PX = 11;
const ROW_GAP_PX = 6;
/** The card's own colour, which the corner shapes are drawn in. */
const SURFACE = "var(--color-surface)";
const INK = "var(--color-ink)";

/** A bar's rounded free end: `radius-xs` (3 px), in both modes. */
const BAR_RADIUS = 3;

/** A unit x in the 290 box as a percentage of the plot's width. */
function percent(units: number): number {
  return (units / WIDTH) * 100;
}

/** The pan layer's transform: the window's first month at the plot's left edge, plus a drag in px. */
function panTransform(first: number, dragPx: number): string {
  const base = -percent(first * SLOT);
  return dragPx === 0 ? `translateX(${base}%)` : `translateX(calc(${base}% + ${dragPx}px))`;
}

export interface ChartMarks {
  /** The month whose label is bold: the selected one, or none. */
  bold: string | null;
  /** Each month's opacity: 1, or while another month is selected the faded value of the frames (0.35 on the
   * savings screen, 0.55 in a detail). */
  opacity: (month: string) => number;
  /** The current month when it is the one shown and in the window: outlined and labelled „paź*” (the rule
   * beside the frames; frame O2e: „only when the current month is in the window”); `null` otherwise. */
  inProgress: string | null;
  /** The month a tap selects; `aria-pressed` for it. */
  selected: string | null;
}

export function Chart({
  series,
  strip,
  mode,
  plotHeight,
  marks,
  onModeChange,
  onTap,
  onPan,
  children,
}: {
  /** The window's 12 bars and their scale (AC12c). */
  series: ChartSeries;
  /** Every month's bar, for the swipe; `strip.bars.slice(first, first + 12)` are `series.bars`. */
  strip: ChartStrip;
  mode: SavingsMode;
  plotHeight: number;
  marks: ChartMarks;
  onModeChange: (mode: SavingsMode) => void;
  onTap: (month: string) => void;
  /** A swipe moved the window by `delta` whole months (negative: back in time). Never called with 0. */
  onPan: (delta: number) => void;
  /** What the card holds under the month labels: the line of numbers. */
  children?: ReactNode;
}) {
  const { bars: windowBars, scale } = series;
  const { bars, first } = strip;
  const y = yOf(scale, plotHeight);
  const radius = BAR_RADIUS;
  const clipId = `savings-plot-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const columns = { gridTemplateColumns: `repeat(${windowBars.length}, minmax(0, 1fr))`, columnGap: `${percent(GAP)}%` };
  const windowMonthSet = new Set(windowBars.map((bar) => bar.month));
  const months = bars.map((bar) => bar.month);
  const boundaries = yearBoundaries(months);
  const inWindow = yearBoundary(windowBars.map((bar) => bar.month));
  const later = bars.length - (first + windowBars.length);
  const earlier = Math.min(first, WINDOW);
  const pannable = earlier > 0 || later > 0;
  const panLayer = useRef<HTMLDivElement>(null);
  const panHandlers = usePan({ layer: panLayer, first, earlier, later: Math.min(later, WINDOW), onPan });

  const scaleKey = `${mode}|${scale.levels.map((level) => level.value).join(",")}|${scale.top}|${scale.bottom}|${bars
    .map((bar) => (bar.dash ? 1 : 0))
    .join("")}`;
  const layer: Layer = { scale, mode, dashes: bars.map((bar) => bar.dash) };
  const fade = useCrossFade(scaleKey, layer);
  const layers: { key: string; layer: Layer; className: string }[] = [
    ...(fade.old === null ? [] : [{ key: `old:${fade.generation}`, layer: fade.old.value, className: "savings-out" }]),
    { key: `new:${fade.generation}`, layer, className: fade.fading ? "savings-in" : "" },
  ];
  const labelsTop = plotHeight + ROW_GAP_PX;
  const yearsTop = labelsTop + LABEL_ROW_PX + ROW_GAP_PX;
  const place = (index: number) => ({ left: `${percent(index * SLOT)}%`, width: `${percent(BAR)}%` });

  return (
    <Card data-testid="savings-chart" data-mode={mode} className="flex w-full flex-col gap-1.5 px-3 pt-3.5 pb-2.5">
      <div className="flex items-center justify-between gap-3">
        <FadeText
          text={mode === "stan" ? "saldo na koniec miesiąca" : "zmiana w miesiącu"}
          className="t-meta text-ink-muted"
        />
        <ModeSwitch mode={mode} onChange={onModeChange} />
      </div>

      <div className="flex gap-1">
        {/* The value scale (AC11, AC12c): one layer per mode and scale, cross-fading. */}
        <div aria-hidden="true" className="relative w-10 shrink-0" style={{ height: plotHeight }}>
          {layers.map(({ key, layer: drawn, className }) => (
            <div key={key} aria-hidden={key.startsWith("old") || undefined} className={`pointer-events-none absolute inset-0 ${className}`}>
              <ScaleLabels scale={drawn.scale} plotHeight={plotHeight} />
            </div>
          ))}
        </div>

        {/* The plot, its labels and years: clipped at the sides by 2 px more than the plot, so the current
            month's outline is whole. */}
        <div
          data-pannable={pannable ? "" : undefined}
          className={`relative -mx-0.5 min-w-0 flex-1 overflow-x-clip px-0.5 ${pannable ? "select-none" : ""}`}
          style={pannable ? { touchAction: "pan-y pinch-zoom" } : undefined}
          {...panHandlers}
        >
          <div className="relative" style={{ height: plotHeight }}>
            {layers.map(({ key, layer: drawn, className }) => (
              <div key={key} className={`pointer-events-none absolute inset-0 ${className}`}>
                <ScaleLines scale={drawn.scale} mode={drawn.mode} plotHeight={plotHeight} />
              </div>
            ))}
          </div>
          <div aria-hidden="true" style={{ marginTop: ROW_GAP_PX, height: LABEL_ROW_PX }} />
          {boundaries.length > 0 && <div aria-hidden="true" style={{ marginTop: ROW_GAP_PX, height: YEAR_ROW_PX }} />}

          <div className="pointer-events-none absolute inset-y-0 right-0.5 left-0.5">
            <div
              ref={panLayer}
              data-pan-layer=""
              className="savings-pan absolute inset-0"
              style={{ transform: panTransform(first, 0) }}
            >
              <svg
                aria-hidden="true"
                className="absolute inset-x-0 top-0 w-full overflow-visible"
                style={{ height: plotHeight }}
                viewBox={`0 0 ${WIDTH} ${plotHeight}`}
                preserveAspectRatio="none"
              >
                <defs>
                  <clipPath id={clipId}>
                    <rect x={-1e6} y={-2} width={2e6} height={plotHeight + 4} />
                  </clipPath>
                </defs>
                <g clipPath={`url(#${clipId})`}>
                  {bars.map((bar, index) => (
                    <Bar
                      key={bar.month}
                      bar={bar}
                      x={index * SLOT}
                      inWindow={windowMonthSet.has(bar.month)}
                      y={y}
                      mode={mode}
                      radius={radius}
                      opacity={marks.opacity(bar.month)}
                      outlined={marks.inProgress === bar.month && bar.high - bar.low > 0}
                    />
                  ))}
                </g>
              </svg>

              {/* „—”: a Zmiana bar with no change to show (the first one without the month before it). */}
              {layers.map(({ key, layer: drawn, className }) => (
                <div key={key} aria-hidden="true" className={`pointer-events-none absolute inset-x-0 top-0 ${className}`} style={{ height: plotHeight }}>
                  {drawn.dashes.map((dash, index) =>
                    dash ? (
                      <span
                        key={index}
                        data-dash={windowMonthSet.has(months[index] as string) ? "" : undefined}
                        className="absolute text-center t-micro font-semibold text-ink-muted"
                        style={{ ...place(index), top: Math.min(Math.max(yOf(drawn.scale, plotHeight)(0) - 12, 0), plotHeight - 11) }}
                      >
                        —
                      </span>
                    ) : null,
                  )}
                </div>
              ))}

              {/* The month labels, under their bars. */}
              <div aria-hidden="true" className="absolute inset-x-0" style={{ top: labelsTop, height: LABEL_ROW_PX }}>
                {bars.map((bar, index) => {
                  const bold = marks.bold === bar.month;
                  return (
                    <span
                      key={bar.month}
                      data-month-label={windowMonthSet.has(bar.month) ? bar.month : undefined}
                      className={`absolute top-0 text-center t-micro whitespace-nowrap ${bold ? "font-bold text-ink" : "font-semibold text-ink-muted"}`}
                      style={place(index)}
                    >
                      {monthAbbreviation(bar.month)}
                      {marks.inProgress === bar.month ? "*" : ""}
                    </span>
                  );
                })}
              </div>

              {/* AC12d: between a December and the next January, a line through the plot and the month
                  labels, and the two years beside it under the labels — never inside the plot. */}
              {/* Only a boundary strictly inside the window: one at its edge would put a year's text inside
                  the plot's clip with no line beside it (a January–December window showed „2025” twice). */}
              {boundaries.filter((boundary) => boundary.index > first && boundary.index < first + windowBars.length).map((boundary) => {
                const at = percent(boundary.index * SLOT - GAP / 2);
                const marked = inWindow !== null && months[boundary.index] === windowBars[inWindow.index]?.month;
                const line = { left: `calc(${at}% - 0.5px)` };
                return (
                  <div key={boundary.index} aria-hidden="true" className="contents" data-year-marker={marked ? months[boundary.index] : undefined}>
                    <span data-year-line={marked ? "plot" : undefined} className="absolute top-0 w-px bg-ink-muted opacity-45" style={{ ...line, height: plotHeight }} />
                    <span data-year-line={marked ? "labels" : undefined} className="absolute w-px bg-ink-muted opacity-45" style={{ ...line, top: labelsTop, height: 11 }} />
                    <span data-year-line={marked ? "years" : undefined} className="absolute w-px bg-ink-muted opacity-45" style={{ ...line, top: yearsTop, height: YEAR_ROW_PX }} />
                    <span
                      data-year={marked ? boundary.before : undefined}
                      className="absolute text-right t-micro font-semibold whitespace-nowrap text-ink-muted"
                      style={{ top: yearsTop, right: `calc(${100 - at}% + 3px)` }}
                    >
                      {boundary.before}
                    </span>
                    <span
                      data-year={marked ? boundary.after : undefined}
                      className="absolute text-left t-micro font-semibold whitespace-nowrap text-ink-muted"
                      style={{ top: yearsTop, left: `calc(${at}% + 3px)` }}
                    >
                      {boundary.after}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* One button per month of the window, over its bar and its label. */}
          <div className="absolute top-0 right-0.5 left-0.5 grid" style={{ ...columns, height: labelsTop + LABEL_ROW_PX }}>
            {windowBars.map((bar) => (
              <button
                key={bar.month}
                type="button"
                data-track="savings-bar"
                data-month={bar.month}
                aria-label={bar.label}
                aria-pressed={marks.selected === bar.month}
                onClick={() => onTap(bar.month)}
                className="rounded-xs [-webkit-tap-highlight-color:transparent] focus-ring"
              />
            ))}
          </div>
        </div>
      </div>
      {children}
    </Card>
  );
}

/** One month's bar: its segments, its rounded ends and, for the current month in progress, the outline. */
function Bar({
  bar,
  x,
  inWindow,
  y,
  mode,
  radius,
  opacity,
  outlined,
}: {
  bar: ChartBar;
  x: number;
  inWindow: boolean;
  y: (value: number) => number;
  mode: SavingsMode;
  radius: number;
  opacity: number;
  outlined: boolean;
}) {
  const top = y(bar.high);
  const bottom = y(bar.low);
  return (
    <g data-bar={inWindow ? bar.month : undefined}>
      <g className="savings-fade" style={{ opacity }}>
        {bar.segments.map((segment) => {
          const from = y(segment.to);
          const height = Math.max(0, y(segment.from) - from);
          return (
            <rect
              key={segment.id}
              data-segment={inWindow ? segment.id : undefined}
              className="savings-move"
              x={0}
              y={0}
              width={BAR}
              height={1}
              fill={segment.colour}
              style={{ transform: `translate(${x}px, ${from}px) scale(1, ${height})` }}
            />
          );
        })}
      </g>
      {/* The rounded free ends: the corners cut in the card's colour. */}
      <g className="savings-move-fade" style={{ transform: `translate(${x}px, ${top}px)`, opacity: bar.high > 0 ? 1 : 0 }}>
        <path d={`M0 0H${radius}A${radius} ${radius} 0 0 0 0 ${radius}Z`} fill={SURFACE} />
        <path d={`M${BAR} 0H${BAR - radius}A${radius} ${radius} 0 0 1 ${BAR} ${radius}Z`} fill={SURFACE} />
      </g>
      <g
        className="savings-move-fade"
        style={{ transform: `translate(${x}px, ${bottom}px)`, opacity: mode === "zmiana" && bar.low < 0 ? 1 : 0 }}
      >
        <path d={`M0 0V${-radius}A${radius} ${radius} 0 0 0 ${radius} 0Z`} fill={SURFACE} />
        <path d={`M${BAR} 0V${-radius}A${radius} ${radius} 0 0 1 ${BAR - radius} 0Z`} fill={SURFACE} />
      </g>
      {/* The current month in progress: outlined, 1.5 pt, just outside the bar. */}
      <g
        data-outline={outlined ? "" : undefined}
        className="savings-fade"
        style={{ opacity: outlined ? 1 : 0 }}
        fill="none"
        stroke={INK}
        strokeWidth={1.5}
      >
        <g className="savings-move" style={{ transform: `translate(${x - 0.75}px, ${top - 0.75}px)` }}>
          <path
            vectorEffect="non-scaling-stroke"
            d={`M0 ${radius}A${radius} ${radius} 0 0 1 ${radius} 0H${BAR + 1.5 - radius}A${radius} ${radius} 0 0 1 ${BAR + 1.5} ${radius}`}
          />
        </g>
        <g
          className="savings-move"
          style={{
            transform: `translate(${x - 0.75}px, ${top - 0.75 + radius}px) scale(1, ${Math.max(0, bottom - top + 1.5 - radius)})`,
          }}
        >
          <line vectorEffect="non-scaling-stroke" x1={0} y1={0} x2={0} y2={1} />
          <line vectorEffect="non-scaling-stroke" x1={BAR + 1.5} y1={0} x2={BAR + 1.5} y2={1} />
        </g>
        <g className="savings-move" style={{ transform: `translate(${x - 0.75}px, ${bottom + 0.75}px)` }}>
          <line vectorEffect="non-scaling-stroke" x1={0} y1={0} x2={BAR + 1.5} y2={0} />
        </g>
      </g>
    </g>
  );
}

/**
 * Writes the pan layer's transform straight to its style, outside React: under the finger with its
 * transition off (`animate` false), or on release with the class's transition back on, so it snaps.
 * React writes the same string for the same window, so it never fights this.
 */
function placeLayer(element: HTMLElement, transform: string, animate: boolean): void {
  element.style.setProperty("transition", animate ? "" : "none");
  element.style.setProperty("transform", transform);
}

interface Gesture {
  id: number;
  x0: number;
  y0: number;
  phase: "pending" | "drag" | "off";
  /** One month's width in px, measured when the pointer went down. */
  slotPx: number;
  dragPx: number;
}

/**
 * The swipe's handlers for the plot (see THE SWIPE above), moving `layer`. `earlier` and `later` are how
 * many months the window may move back and on in one swipe; both 0 — 12 months of history or fewer — is
 * no swipe at all, and no handlers.
 */
function usePan({
  layer,
  first,
  earlier,
  later,
  onPan,
}: {
  layer: RefObject<HTMLDivElement | null>;
  first: number;
  earlier: number;
  later: number;
  onPan: (delta: number) => void;
}) {
  const gesture = useRef<Gesture | null>(null);
  const swallowClick = useRef(false);
  const enabled = earlier > 0 || later > 0;

  function end(event: PointerEvent<HTMLDivElement>) {
    const current = gesture.current;
    if (current === null || current.id !== event.pointerId) return;
    gesture.current = null;
    if (current.phase !== "drag") return;
    const element = layer.current;
    // Dragging right shows older months: the window moves back.
    const whole = Math.round(Math.abs(current.dragPx) / current.slotPx);
    const delta = current.dragPx > 0 ? 0 - whole : whole;
    // The click this release produces (if any) is dispatched before a zero timeout runs.
    swallowClick.current = true;
    window.setTimeout(() => {
      swallowClick.current = false;
    }, 0);
    if (element !== null) {
      // From where the finger left it to the new window's place, on the class's transition.
      placeLayer(element, panTransform(first + delta, 0), true);
    }
    if (delta !== 0) {
      // A swipe has no click for the usage listener to capture: §0's context comes from this pointer.
      notePointerAction(event);
      onPan(delta);
    }
  }

  const handlers = enabled
    ? {
        onPointerDown(event: PointerEvent<HTMLDivElement>) {
          if (!event.isPrimary || (event.pointerType === "mouse" && event.button !== 0)) return;
          swallowClick.current = false;
          // The plot's own width (the pan layer's), without the clip's 2 px on each side.
          const width = layer.current?.clientWidth ?? event.currentTarget.clientWidth;
          gesture.current = { id: event.pointerId, x0: event.clientX, y0: event.clientY, phase: "pending", slotPx: (width * SLOT) / WIDTH, dragPx: 0 };
        },
        onPointerMove(event: PointerEvent<HTMLDivElement>) {
          const current = gesture.current;
          if (current === null || current.id !== event.pointerId || current.phase === "off") return;
          const dx = event.clientX - current.x0;
          const dy = event.clientY - current.y0;
          if (current.phase === "pending") {
            if (Math.abs(dx) < SLOP_PX && Math.abs(dy) < SLOP_PX) return;
            if (Math.abs(dx) <= Math.abs(dy)) {
              current.phase = "off";
              return;
            }
            current.phase = "drag";
            event.currentTarget.setPointerCapture(event.pointerId);
          }
          current.dragPx = Math.min(earlier * current.slotPx, Math.max(0 - later * current.slotPx, dx));
          const element = layer.current;
          if (element !== null) {
            placeLayer(element, panTransform(first, current.dragPx), false);
          }
        },
        onPointerUp: end,
        onPointerCancel: end,
        onClickCapture(event: MouseEvent<HTMLDivElement>) {
          if (!swallowClick.current) return;
          swallowClick.current = false;
          event.preventDefault();
          event.stopPropagation();
        },
      }
    : {};

  return handlers;
}

interface Layer {
  scale: ChartScale;
  mode: SavingsMode;
  dashes: boolean[];
}

/** The plot's y of a value: the scale's top at 0, its bottom at the plot's height. */
function yOf(scale: ChartScale, plotHeight: number): (value: number) => number {
  const range = scale.top - scale.bottom;
  return (value) => (range === 0 ? plotHeight : (plotHeight * (scale.top - value)) / range);
}

/** The levels' labels (AC11), each centred on its line and kept inside the plot. */
function ScaleLabels({ scale, plotHeight }: { scale: ChartScale; plotHeight: number }) {
  const y = yOf(scale, plotHeight);
  return scale.levels.map((level) => (
    <span
      key={level.value}
      data-scale-level={level.label}
      className="absolute right-0.5 w-[38px] text-right t-micro font-semibold whitespace-nowrap text-ink-muted"
      style={{ top: Math.min(Math.max(y(level.value) - 5.5, 0), plotHeight - 11) }}
    >
      {level.label}
    </span>
  ));
}

/** The thin lines behind the bars (`card-line`), and in Zmiana the zero line (`chart-zero`). Stan
 * draws no line at 0: the bars stand on the plot's floor. */
function ScaleLines({ scale, mode, plotHeight }: { scale: ChartScale; mode: SavingsMode; plotHeight: number }) {
  const y = yOf(scale, plotHeight);
  return (
    <>
      {scale.levels
        .filter((level) => level.value !== 0)
        .map((level) => (
          <span key={level.value} className="absolute inset-x-0 h-px bg-card-line" style={{ top: Math.round(y(level.value)) }} />
        ))}
      {mode === "zmiana" && (
        <span data-zero-line="" className="absolute inset-x-0 h-px bg-chart-zero" style={{ top: Math.round(y(0)) }} />
      )}
    </>
  );
}

/** Stan | Zmiana: the Segmented primitive, whose ground slides under the chosen one (AC22c, AC34). */
function ModeSwitch({ mode, onChange }: { mode: SavingsMode; onChange: (mode: SavingsMode) => void }) {
  return (
    <div data-track="savings-mode" className="shrink-0">
      <Segmented
        aria-label="Tryb wykresu"
        compact
        options={[
          { value: "stan", label: "Stan" },
          { value: "zmiana", label: "Zmiana" },
        ]}
        value={mode}
        onChange={onChange}
      />
    </div>
  );
}

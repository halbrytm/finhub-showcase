import type { CSSProperties } from "react";

// The standard's ProgressBar (.ai/design/standard/project/components/ProgressBar/README.md, AC35-AC38):
// 6 px, a `fill-muted` track, a fill coloured by its role. The fill is shown by `scaleX` (styles and
// the 500 ms `ease-move` change in `progress.css`), so a new `value` animates.
//
//   kind  "in-progress"      an item in progress: `new-ink`
//         "done"             a finished item: `done`
//         "summary-expense"  the summary's WYDATKI: `account-manual`
//         "summary-income"   the summary's WPŁYWY: `done`
//
// The fill is `value` of `max`. In a list it stops at the end of the bar when `value` passes `max`.
// The item screen alone passes `excess`: the part past plan becomes an end segment, `alarm` for
// "expense" (a wydatek) and `accent` for "income" (a wpływ), and the plan part and the end segment
// then share the bar as `max : value - max`.

export type ProgressKind = "in-progress" | "done" | "summary-expense" | "summary-income";

const clamp01 = (n: number) => (Number.isFinite(n) ? Math.min(Math.max(n, 0), 1) : 0);

export function ProgressBar({
  kind,
  value,
  max,
  excess,
  label,
  valueText,
  className,
}: {
  kind: ProgressKind;
  value: number;
  max: number;
  excess?: "expense" | "income";
  /** The accessible name: what the bar measures. */
  label: string;
  /** What a reader hears instead of the bare number, e.g. „120 z 400 zł”. */
  valueText?: string;
  className?: string;
}) {
  const over = excess !== undefined && value > max;
  // Without an end segment the fill stops at the bar's end. A plan of nothing with something spent is a full bar.
  const fill = max > 0 ? clamp01(value / max) : value > 0 ? 1 : 0;
  const planPart = over ? (max > 0 ? max / value : 0) : fill;
  const excessPart = over ? 1 - planPart : 0;

  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={Math.max(max, value)}
      aria-valuenow={value}
      aria-valuetext={valueText}
      data-kind={kind}
      className={`progress${className ? ` ${className}` : ""}`}
    >
      <div className="progress__fill" data-part={excess === undefined ? undefined : "plan"} style={{ "--progress-fill": planPart } as CSSProperties} />
      {excess !== undefined && (
        <div className="progress__fill" data-part="excess" data-excess={excess} style={{ "--progress-excess": excessPart } as CSSProperties} />
      )}
    </div>
  );
}

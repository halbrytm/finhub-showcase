import { IconGeometry } from "@/components/icons";
import Link from "@/components/nav-link";
import type { ChartAction as ChartActionView, FigureText, Tone } from "@shared/savings/screen.ts";
import { FadeText } from "./motion";

// The pieces both savings screens share (frames O2–O3d): the way back, a section's title, the colour of
// a signed figure, the chevron. The way back is the details screen's (`transakcje/[id]/details-screen.tsx`):
// ink, „‹” and the screen's name, the app's pressed state (`press-text`).

/** Gain green (`accent`), loss red (frames `alarm`), and ink for neither. */
export const TONE_TEXT: Record<Tone, string> = {
  gain: "text-accent",
  loss: "text-alarm",
  none: "text-ink",
};

/** The line under a chart: the same, with neither in the muted ink. */
export const TONE_LINE: Record<Tone, string> = {
  gain: "text-accent",
  loss: "text-alarm",
  none: "text-ink-muted",
};

const CHIP: Record<Tone, string> = {
  gain: "bg-accent-soft text-accent",
  loss: "bg-alarm-soft text-alarm",
  none: "bg-segment-track text-ink-muted",
};

export function BackBar({ href, label }: { href: string; label: string }) {
  return (
    <div className="flex items-center">
      <Link
        href={href}
        data-back
        data-track="flow-back"
        className="press-text flex items-center gap-1 py-2 pr-3 t-field font-semibold text-ink focus-ring"
      >
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <IconGeometry name="chevron-left" />
        </svg>
        {label}
      </Link>
    </div>
  );
}

/** `OSTATNIE 12 MIESIĘCY`: a section label, `t-label` in `ink-muted`. */
export function SectionTitle({ children }: { children: string }) {
  return <h2 className="t-label text-ink-muted">{children}</h2>;
}

/**
 * The action beside the chart's title (`chartAction`): the muted hint „dotknij miesiąc” (frame O2), the
 * muted „pokaż dziś ×” (frame O2b), or the accent „dziś ›” of a panned window (frame O2e „Akcja”:
 * 12 px, 600, `accent`).
 */
export function ChartAction({ action, onClear, onToday }: { action: ChartActionView; onClear: () => void; onToday: () => void }) {
  if (action.kind === "hint") return <span className="t-caption font-semibold text-ink-muted">{action.text}</span>;
  const today = action.kind === "today";
  return (
    <button
      type="button"
      data-track={today ? "savings-today" : "savings-clear"}
      onClick={today ? onToday : onClear}
      className={`press-text t-caption font-semibold ${today ? "text-accent" : "text-ink-muted"} focus-ring`}
    >
      {action.text}
    </button>
  );
}

/** The chip beside the header's figure (frames „Chip”). */
export function Chip({ figure }: { figure: FigureText }) {
  return (
    <span data-testid="savings-chip" className={`savings-fade rounded-sm px-[7px] py-0.5 t-caption font-bold ${CHIP[figure.tone]}`}>
      <FadeText text={figure.text} />
    </span>
  );
}

/** The line of numbers under a chart (frames „Linia liczb”). */
export function NumbersLine({ figures }: { figures: [FigureText, FigureText] }) {
  return (
    <div data-testid="savings-numbers" className="flex items-start justify-between gap-3 pt-1 t-meta font-semibold">
      <FadeText text={figures[0].text} className={TONE_LINE[figures[0].tone]} />
      <FadeText text={figures[1].text} className={`justify-items-end text-right ${TONE_LINE[figures[1].tone]}`} />
    </div>
  );
}

export function Chevron({ className = "" }: { className?: string }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`shrink-0 text-ink-muted ${className}`}
    >
      <IconGeometry name="chevron-right" />
    </svg>
  );
}

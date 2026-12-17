import { IconGeometry, type IconName } from "@/components/icons";

// The two small pieces the Miesiąc figure lines share (#95, frames M1 `Li5wi` and M2 `c7n0y`):
// the chevron after the amount column and the pressed-state layer. No directive: both are plain
// markup, drawn from the server file (Skąd's lines) and from the client one (Gdzie's).

type ChevronDirection = "right" | "down" | "up";

const PATH: Record<ChevronDirection, IconName> = {
  right: "month-chevron-right",
  down: "chevron-down",
  up: "month-chevron-up",
};

/** › (16 px, stroke 2.5), ⌄ or ⌃. The colour is the text colour of whoever draws it. */
export function Chevron({
  direction = "right",
  size = 16,
  className,
}: {
  direction?: ChevronDirection;
  size?: number;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`shrink-0 ${className ?? ""}`}
    >
      <IconGeometry name={PATH[direction]} />
    </svg>
  );
}

// The pressed-state layer and its shared classes moved to `src/components/pressed-layer.tsx` when #99
// extended the pressed state to every other screen; re-exported so the Miesiąc lines import as before.
export { LINE_BASE, PressedLayer } from "@/components/pressed-layer";

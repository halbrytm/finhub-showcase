import { IconGeometry } from "@/components/icons";
// „↔ {other account}" under a paired row's title (sosna spec AC31, frame T3): the swap icon and the
// name of the account on the other side of the own transfer. Drawn nowhere for an unpaired row.
export function PairedWithLine({ name, className }: { name: string | null; className?: string }) {
  if (name === null) return null;
  return (
    <div data-paired-with className={`flex items-center gap-1 text-ink-muted ${className ?? "t-caption"}`}>
      <svg
        width="12"
        height="12"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="shrink-0"
        aria-hidden="true"
      >
        <IconGeometry name="arrow-right-left" />
      </svg>
      <span className="min-w-0 truncate">{name}</span>
    </div>
  );
}

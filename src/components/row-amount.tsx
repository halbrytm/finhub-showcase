import { IconGeometry } from "@/components/icons";
// The amount at the right edge of a transaction row, shared by Transakcje's row and Miesiąc's
// uncategorised list (job 5, spec §4.2, AC11). A card hold that is still pending is drawn in
// secondary ink with a small hourglass directly beneath the amount and no visible label (R17);
// for a screen reader the amount is followed by "oczekuje na zaksięgowanie". Any other row is the
// plain amount in primary ink, exactly as before.

export function RowAmount({
  amount,
  pending,
  className,
}: {
  amount: string;
  pending: boolean;
  /** The size and weight the row draws its amount in. */
  className: string;
}) {
  if (!pending) {
    return <div className={`shrink-0 whitespace-nowrap text-ink ${className}`}>{amount}</div>;
  }
  return (
    <div className="flex shrink-0 flex-col items-end gap-0.5">
      <div className={`whitespace-nowrap text-ink-muted ${className}`}>
        {amount}
        <span className="sr-only"> oczekuje na zaksięgowanie</span>
      </div>
      <svg
        width="12"
        height="12"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="text-ink-muted"
        aria-hidden="true"
      >
        <IconGeometry name="hourglass" />
      </svg>
    </div>
  );
}

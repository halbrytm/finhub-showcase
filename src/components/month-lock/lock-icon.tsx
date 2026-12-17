import { IconGeometry } from "@/components/icons";
// The padlock, Lucide's `lock` and `lock-open`, as the exported frames draw them: beside the month
// on the switcher (AC7), in the closed month's banner and on the buttons that close and unlock.
// Decorative: whatever it sits beside says the same in words, or the caller labels it.
export function LockIcon({
  open = false,
  size = 16,
  strokeWidth = 2,
  className,
}: {
  /** The shackle raised: the "Odblokuj" buttons. */
  open?: boolean;
  size?: number;
  strokeWidth?: number;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <IconGeometry name={open ? "lock-open" : "lock"} />
    </svg>
  );
}

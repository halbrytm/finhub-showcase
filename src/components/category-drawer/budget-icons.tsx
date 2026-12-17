import { IconGeometry } from "@/components/icons";
// The two icons of the budget's pin and one-off flag (E3, frames B5–B8b), lucide „pin” and „zap” as
// the frames draw them: the details screen's BUDŻET section, the pin picker, the bulk drawer and its
// toast.

// Stroke by size (`Icons/README.md`): 2.5 for any icon at 12–13 px, 2 from 16 px up.
const strokeOf = (size: number) => (size <= 13 ? 2.5 : 2);

/** Lucide „pin”, as the frames draw it (B5 `F84ie`). */
export function PinIcon({ size, className }: { size: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeOf(size)} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <IconGeometry name="pin" />
    </svg>
  );
}

/** Lucide „zap”, as the frames draw it (B5 `zdKJc`). */
export function ZapIcon({ size, className }: { size: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeOf(size)} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <IconGeometry name="zap" />
    </svg>
  );
}

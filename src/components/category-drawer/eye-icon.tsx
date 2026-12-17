import { IconGeometry } from "@/components/icons";
// Lucide „eye", as frame HM4 draws it (#230): the „Widziane" reveal under a swiped row (22, white) and the
// leading icon of its toast (16), in the accent colour the toast gives every icon by inheritance.

export function EyeIcon({ size, className }: { size: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <IconGeometry name="eye" />
    </svg>
  );
}

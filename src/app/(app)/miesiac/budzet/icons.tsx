import { IconGeometry } from "@/components/icons";
import type { ReactNode } from "react";

// Lucide geometry for the budget screens, as named in the exported frames (`data-icon-name`).
const PATHS = {
  "chevron-down": <IconGeometry name="chevron-down" />,
  "chevron-up": <IconGeometry name="chevron-up" />,
  "chevron-left": <IconGeometry name="chevron-left" />,
  "chevron-right": <IconGeometry name="chevron-right" />,
  "arrow-up-right": (
    <>
      <IconGeometry name="arrow-up-right" />
    </>
  ),
  "arrow-down-left": (
    <>
      <IconGeometry name="arrow-down-left" />
    </>
  ),
  calendar: (
    <>
      <IconGeometry name="calendar" />
    </>
  ),
  "calendar-range": (
    <>
      <IconGeometry name="calendar-range" />
    </>
  ),
  tag: (
    <>
      <IconGeometry name="tag" />
    </>
  ),
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof PATHS;

// Icons/README.md: stroke 2.5 for chevrons at any size and for any icon at 12–13 px, 2 otherwise.
const strokeOf = (name: IconName, size: number) => (name.startsWith("chevron") || size <= 13 ? 2.5 : 2);

export function Icon({ name, size, className }: { name: IconName; size: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeOf(name, size)}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`shrink-0 ${className ?? ""}`}
    >
      {PATHS[name]}
    </svg>
  );
}

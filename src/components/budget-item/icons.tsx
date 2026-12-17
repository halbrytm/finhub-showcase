import { IconGeometry } from "@/components/icons";
import type { ReactNode } from "react";

// Lucide geometry for the item screens, as named in the exported frames (`data-icon-name`, frames B3,
// B4, B4b, B4c). Kept beside these screens rather than in the month screen's set, which E2 leaves as
// it is.
const PATHS = {
  "chevron-left": <IconGeometry name="chevron-left" />,
  "chevron-right": <IconGeometry name="chevron-right" />,
  "chevron-down": <IconGeometry name="chevron-down" />,
  "chevron-up": <IconGeometry name="chevron-up" />,
  ellipsis: (
    <>
      <IconGeometry name="ellipsis" />
    </>
  ),
  x: (
    <>
      <IconGeometry name="x" />
    </>
  ),
  plus: (
    <>
      <IconGeometry name="plus" />
    </>
  ),
  "circle-alert": (
    <>
      <IconGeometry name="circle-alert" />
    </>
  ),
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
} satisfies Record<string, ReactNode>;

export type ItemIconName = keyof typeof PATHS;

// Icons/README.md: stroke 2.5 for chevrons and the ⋯ at any size and for any icon at 12–13 px, 2 otherwise.
const strokeOf = (name: ItemIconName, size: number) =>
  name.startsWith("chevron") || name === "ellipsis" || size <= 13 ? 2.5 : 2;

export function ItemIcon({ name, size, className }: { name: ItemIconName; size: number; className?: string }) {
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
      className={className}
      aria-hidden="true"
    >
      {PATHS[name]}
    </svg>
  );
}

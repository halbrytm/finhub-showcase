import { IconGeometry } from "@/components/icons";
import type { ReactNode } from "react";

// Lucide geometry for the planning grid, as named in the exported frames W1 and W1d (`data-icon-name`).
const PATHS = {
  "chevron-down": <IconGeometry name="chevron-down" />,
  "chevron-left": <IconGeometry name="chevron-left" />,
  "chevron-right": <IconGeometry name="chevron-right" />,
  "arrow-up-right": (
    <>
      <IconGeometry name="arrow-up-right" />
    </>
  ),
  // A *wpływ* item (W1d `eSQOl`), the same geometry as B1's (`miesiac/budzet/icons.tsx`).
  "arrow-down-left": (
    <>
      <IconGeometry name="arrow-down-left" />
    </>
  ),
  lightbulb: (
    <>
      <IconGeometry name="lightbulb" />
    </>
  ),
  // Task E5: the line settings (W1 `Jr81r`, W1c `k1RDj`, W1d `FoWKK`), the panels' × (W2 `E14dy`,
  // W5 `HjTNb`), „+ Pozycja” (W1 `IGgxt`) and W3b's warning (`srBnP`).
  "sliders-horizontal": (
    <>
      <IconGeometry name="sliders-horizontal" />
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
  users: (
    <>
      <IconGeometry name="users" />
    </>
  ),
  copy: (
    <>
      <IconGeometry name="copy" />
    </>
  ),
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size, className }: { name: IconName; size: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={name.startsWith("chevron-") || size <= 13 ? 2.5 : 2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`shrink-0 ${className ?? ""}`}
    >
      {PATHS[name]}
    </svg>
  );
}

import { IconGeometry } from "@/components/icons";
import type { ReactNode } from "react";
import { Button } from "@/components/standard/button";

// The pieces the filters screen (frame L3), the category picker (L3b) and the sort sheet (L4) share:
// the navigation line, the pinned footer, a section label, the icons. Plain markup, no state.

export const SECTION_LABEL = "t-label text-ink-muted uppercase";
export const GROUP_LABEL = "t-label text-ink-muted uppercase";

interface IconProps {
  size: number;
  strokeWidth?: number;
  className?: string;
}

function Icon({ size, strokeWidth = 2, className, children }: IconProps & { children: ReactNode }) {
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
      {children}
    </svg>
  );
}

// Chevrons are stroked at 2.5 at any size (`Icons/README.md`).
export const ChevronLeft = (props: IconProps) => (
  <Icon strokeWidth={2.5} {...props}>
    <IconGeometry name="chevron-left" />
  </Icon>
);

export const ChevronRight = (props: IconProps) => (
  <Icon strokeWidth={2.5} {...props}>
    <IconGeometry name="chevron-right" />
  </Icon>
);

export const Check = (props: IconProps) => (
  <Icon {...props}>
    <IconGeometry name="check" />
  </Icon>
);

export const SearchIcon = (props: IconProps) => (
  <Icon {...props}>
    <IconGeometry name="search" />
  </Icon>
);

export const CircleCheck = (props: IconProps) => (
  <Icon {...props}>
    <IconGeometry name="circle-check" />
  </Icon>
);

/**
 * The screen's frame: the page column with the tab bar's room given back (the tab bar is hidden on
 * these screens, `tab-bar.tsx`) and a footer's worth of room at the bottom for the pinned button.
 */
export function ScreenFrame({ label, children }: { label: string; children: ReactNode }) {
  return (
    <main
      aria-label={label}
      className="-mb-[calc(var(--spacing-tab-bar)+env(safe-area-inset-bottom))] flex min-h-dvh flex-col bg-canvas pb-[calc(96px+max(0px,env(safe-area-inset-bottom)))]"
    >
      {children}
    </main>
  );
}

/** The pinned footer of L3 and L3b: one full-width accent button on the canvas. */
export function ScreenFooter({ label, onClick, track }: { label: string; onClick: () => void; track?: string }) {
  return (
    <div className="fixed inset-x-0 bottom-0 z-40 mx-auto w-full max-w-[390px] bg-canvas px-4 pt-[10px] pb-[max(30px,env(safe-area-inset-bottom))]">
      <Button data-track={track} onClick={onClick} className="w-full">
        {label}
      </Button>
    </div>
  );
}

import { IconGeometry } from "@/components/icons";
import Link from "@/components/nav-link";

// „‹ Więcej" and „‹ Aktualizacja salda" (frames E3, E4): the screen's way back, with the standard back-link style.
export function BackLink({ href, children }: { href: string; children: string }) {
  return (
    <Link
      href={href}
      data-track="flow-back"
      data-back
      className="press-text flex w-fit items-center gap-1 py-2 pr-3 t-field font-semibold text-ink"
    >
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <IconGeometry name="chevron-left" />
      </svg>
      {children}
    </Link>
  );
}

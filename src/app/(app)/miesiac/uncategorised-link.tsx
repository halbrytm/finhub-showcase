import { IconGeometry } from "@/components/icons";
import Link from "@/components/nav-link";

// "8 transakcji bez kategorii we wrześniu →" (spec §4.7, frame 12): the current month's way to the
// rows that lack a category, which opens Transakcje for the month with Bez kategorii on. Frame 12
// draws a tag at the left and an arrow at the right; the arrow is the text's own "→" here, so the
// link reads as the spec words it.
export function UncategorisedLink({ href, text, target = "bez_kategorii" }: { href: string; text: string; target?: "bez_kategorii" | "zmienione" | "bez_pary" }) {
  return (
    <Link
      href={href}
      data-track="month-status-link"
      usage={{ name: "miesiac_link_opened", props: { target } }}
      className="press flex items-center gap-2 rounded-control border border-accent bg-surface px-3 py-[11px] t-small font-semibold text-accent focus-ring"
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="shrink-0"
        aria-hidden="true"
      >
        <IconGeometry name="tag" />
      </svg>
      <span className="min-w-0 flex-1">{text}</span>
      <span aria-hidden="true">→</span>
    </Link>
  );
}

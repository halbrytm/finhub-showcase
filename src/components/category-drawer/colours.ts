// The colours of a category's group (spec §6.4, AC44): which Tailwind classes draw a badge, a
// drawer tile and a list dot for each of the 13 slugs stored in `categories.color_group`.
//
// The colours themselves are the `--color-grp-{slug}-{tint|dot|ink}` tokens in
// `src/app/globals.css`; this file only names the classes that read them. Tailwind emits a class
// only when it can read the whole name in the source, so they are spelled out here and not built
// from the slug (the same reason as `STRIP` in `transaction-row.tsx`).

export const COLOR_GROUPS = [
  "auto",
  "codzienne",
  "dom",
  "dzieci",
  "firmowe",
  "neutral",
  "nieistotne",
  "nieskat",
  "osobiste",
  "oszczednosci",
  "platnosci",
  "przychody",
  "rozrywka",
] as const;

export type ColorGroup = (typeof COLOR_GROUPS)[number];

/** What the database holds is one of the 13 (a check constraint); anything else, which only a
 * hand-made row could be, is drawn `neutral` rather than unstyled. */
export function toColorGroup(value: unknown): ColorGroup {
  return COLOR_GROUPS.find((slug) => slug === value) ?? "neutral";
}

interface GroupClasses {
  /** The background of a badge or a tile, with the group's ink for the text on it. */
  tint: string;
  /** The background of a list dot. */
  dot: string;
}

const CLASSES: Record<ColorGroup, GroupClasses> = {
  auto: { tint: "bg-grp-auto-tint text-grp-auto-ink", dot: "bg-grp-auto-dot" },
  codzienne: { tint: "bg-grp-codzienne-tint text-grp-codzienne-ink", dot: "bg-grp-codzienne-dot" },
  dom: { tint: "bg-grp-dom-tint text-grp-dom-ink", dot: "bg-grp-dom-dot" },
  dzieci: { tint: "bg-grp-dzieci-tint text-grp-dzieci-ink", dot: "bg-grp-dzieci-dot" },
  firmowe: { tint: "bg-grp-firmowe-tint text-grp-firmowe-ink", dot: "bg-grp-firmowe-dot" },
  neutral: { tint: "bg-grp-neutral-tint text-grp-neutral-ink", dot: "bg-grp-neutral-dot" },
  nieistotne: { tint: "bg-grp-nieistotne-tint text-grp-nieistotne-ink", dot: "bg-grp-nieistotne-dot" },
  nieskat: { tint: "bg-grp-nieskat-tint text-grp-nieskat-ink", dot: "bg-grp-nieskat-dot" },
  osobiste: { tint: "bg-grp-osobiste-tint text-grp-osobiste-ink", dot: "bg-grp-osobiste-dot" },
  oszczednosci: {
    tint: "bg-grp-oszczednosci-tint text-grp-oszczednosci-ink",
    dot: "bg-grp-oszczednosci-dot",
  },
  platnosci: { tint: "bg-grp-platnosci-tint text-grp-platnosci-ink", dot: "bg-grp-platnosci-dot" },
  przychody: { tint: "bg-grp-przychody-tint text-grp-przychody-ink", dot: "bg-grp-przychody-dot" },
  rozrywka: { tint: "bg-grp-rozrywka-tint text-grp-rozrywka-ink", dot: "bg-grp-rozrywka-dot" },
};

/** The classes for a badge or a tile: the group's tint and its ink. */
export function tintClasses(group: ColorGroup): string {
  return CLASSES[group].tint;
}

/** The class for a list dot: the group's dot colour. */
export function dotClass(group: ColorGroup): string {
  return CLASSES[group].dot;
}

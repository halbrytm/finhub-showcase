/**
 * Standard adoption S.1, the final sweep (AC80, `.ai/specs/2026-11-08-finhub-standard-adoption.md` §5): one static
 * check over the whole of `src/`, in `npm run check`, failing on
 * - a text size outside the type styles (an arbitrary `text-[…px]` or a Tailwind scale size);
 * - a radius outside the tokens (an arbitrary `rounded-[…]`, a bare `rounded`, a scale radius the tokens lack);
 * - a hex colour literal;
 * - icon geometry outside the icon module (`<path`/`<circle`/`<line`/`<rect`/`<polyline` in a .tsx) — charts and the
 *   account strip are drawings, not icons (AC5);
 * - a focus-ring string outside its one definition (AC6).
 * It reads code, not comments (issue numbers like `#173` are not colours), with AC4's exemptions: the token block
 * in `globals.css`, `app/icon.tsx` and `app/apple-icon.tsx` (images from inline styles), `themeColor` in the layout.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..", "..");
const SRC = join(ROOT, "src");

function walk(path: string): string[] {
  if (statSync(path).isFile()) return /\.(tsx?|css)$/.test(path) ? [path] : [];
  return readdirSync(path).flatMap((entry) => walk(join(path, entry)));
}
const FILES = walk(SRC).map((path) => ({ path: relative(ROOT, path), raw: readFileSync(path, "utf8") }));

const IMAGE_FILES = new Set(["src/app/icon.tsx", "src/app/apple-icon.tsx"]);
const ICON_MODULE = "src/components/icons.tsx";
/**
 * CZĘŚCI AC80 (spec .ai/specs/2026-11-09-czesci-card-in-details.md, step 3.4): the epic is complete, so the sweep exempts
 * none of `[id]/podziel/podziel-screen.tsx` (deleted), `[id]/budget-section.tsx` (kept for B5, on the standard) and the
 * details' `data-split-card` (now the CZĘŚCI card). The exemption list that wave B left for them is gone with them.
 */
const BUDGET_SECTION = "src/app/(app)/transakcje/[id]/budget-section.tsx";
const CZESCI_CARD = "src/app/(app)/transakcje/[id]/czesci-card.tsx";
const PODZIEL_SCREEN = "src/app/(app)/transakcje/[id]/podziel/podziel-screen.tsx";

/** Drawings, not icons (AC5): the savings chart. */
const DRAWINGS = new Set(["src/app/(app)/oszczednosci/chart.tsx"]);

/** Comments blanked with their line breaks kept, so a hit's line number is the source's. */
function code(path: string, raw: string): string {
  let text = raw
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, (m, lead: string) => lead + " ".repeat(m.length - lead.length));
  // The token block: every custom property declared in globals.css (colours, and the shadows built from them).
  if (path === "src/app/globals.css") text = text.replace(/^\s*--[\w-]+:[^;\n]*#[0-9a-fA-F]{3,8}[^;\n]*;.*$/gm, (m) => " ".repeat(m.length));
  if (path === "src/app/layout.tsx") text = text.replace(/themeColor[^\n]*/g, (m) => " ".repeat(m.length));
  return text;
}

const RULES: { name: string; pattern: RegExp; skip?: (path: string) => boolean }[] = [
  { name: "text size outside the type styles", pattern: /(?<![\w-])(?:[\w-]+:)*text-(?:\[\d[^\]]*\]|xs|sm|base|lg|[2-9]?xl)(?![\w-])/g },
  { name: "radius outside the tokens", pattern: /(?<![\w-])(?:[\w-]+:)*rounded(?:-[trblse]{1,2})?(?:-\[[^\]]*\]|-(?:md|lg|xl|[2-9]xl|none)(?![\w-])|(?=["'`\s}]))/g },
  { name: "hex colour literal", pattern: /#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?(?![0-9a-zA-Z])|\[#[0-9a-fA-F]{3,4}\]|["'`]#[0-9a-fA-F]{3,4}["'`]/g, skip: (path) => IMAGE_FILES.has(path) },
  { name: "icon geometry outside the icon module", pattern: /<(?:path|circle|line|rect|polyline|polygon|ellipse)\b/g, skip: (path) => path === ICON_MODULE || DRAWINGS.has(path) || IMAGE_FILES.has(path) || !path.endsWith(".tsx") },
  { name: "focus-ring string outside its definition", pattern: /focus-visible:(?:outline|ring)|focus-within:(?:outline|ring)|FOCUS_RING\s*=/g, skip: (path) => path === "src/app/globals.css" },
];

describe("AC80 the final sweep: src/ uses only the standard's values", () => {
  it("reads the source tree (guard against a vacuous pass)", () => {
    expect(FILES.length).toBeGreaterThan(200);
  });

  it("CZĘŚCI AC80: the files the epic replaced are swept, not exempted — budget-section and the CZĘŚCI card are read; Podziel's screen is gone", () => {
    const paths = new Set(FILES.map(({ path }) => path));
    expect(paths.has(BUDGET_SECTION), BUDGET_SECTION).toBe(true);
    expect(paths.has(CZESCI_CARD), CZESCI_CARD).toBe(true);
    expect(paths.has(PODZIEL_SCREEN), PODZIEL_SCREEN).toBe(false);
    const details = FILES.find(({ path }) => path === "src/app/(app)/transakcje/[id]/details-screen.tsx");
    expect(details?.raw ?? "").not.toMatch(/data-split-card/);
    expect(FILES.find(({ path }) => path === CZESCI_CARD)?.raw ?? "").toMatch(/data-split-card/);
  });

  for (const rule of RULES) {
    it(`no ${rule.name}`, () => {
      const found = FILES.filter(({ path }) => !(rule.skip?.(path) ?? false)).flatMap(({ path, raw }) => {
        const text = code(path, raw);
        return [...text.matchAll(rule.pattern)].map((m) => `${path}:${text.slice(0, m.index).split("\n").length} ${m[0]}`);
      });
      expect(found).toEqual([]);
    });
  }
});

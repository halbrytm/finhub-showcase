/**
 * Standard adoption, wave B (spec `.ai/specs/2026-11-08-finhub-standard-adoption.md` §5 "Wave B, areas"), the
 * criteria a reading of the source can prove, per area file list of §9's area map:
 * - AC51: every text size is one of the type styles — no arbitrary `text-[Npx]` and no Tailwind scale size;
 * - AC52: every corner radius is a radius token — no arbitrary `rounded-[…]`, no bare `rounded`, no Tailwind scale
 *   radius the tokens do not define (tokens: xs, sm, segment, control, card, sheet, full);
 * - AC61: every disabled control is at opacity 0.4 — no `disabled:opacity-N` other than 40;
 * - AC64: no hex colour literal remains in the area's files.
 * Comments are not read (issue numbers like `#173` are not colours). Parts the spec takes out of an area are left
 * out here too: B6 leaves wave A's demos. B1 left `podziel/**`, `budget-section.tsx` and the details' split card to the
 * CZĘŚCI epic (owner, product-log 50b9df03); that epic is complete (CZĘŚCI AC80, step 3.4: Podziel's screen deleted, the
 * route a redirect, `budget-section.tsx` on the standard), so B1 sweeps them again.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..", "..");
const SRC = join(ROOT, "src");

type Area = { name: string; paths: string[]; skip?: (path: string) => boolean };

const AREAS: Area[] = [
  {
    name: "B1",
    paths: [
      "app/(app)/transakcje", "components/category-drawer", "components/comment-drawer", "components/cash-form",
      "components/row-amount.tsx", "components/paired-with.tsx", "components/pinned-bar.tsx",
      "components/pressed-layer.tsx", "components/tab-bar.tsx", "components/app-shell.tsx",
    ],
  },
  { name: "B2", paths: ["app/(app)/page.tsx", "app/(app)/home", "components/banner"] },
  {
    name: "B3",
    paths: [
      "app/(app)/miesiac", "app/(app)/budzet", "app/(app)/oszczednosci", "components/budget-item",
      "components/month-lock", "components/month-switcher.tsx", "components/miesiac-view-switch.tsx",
    ],
    skip: (path) => path.endsWith("/month-lock/confirm-sheet.tsx"),
  },
  { name: "B4", paths: ["app/(plan)"] },
  { name: "B5", paths: ["app/(app)/wiecej", "components/balance-undo.tsx"] },
  {
    name: "B6",
    paths: [
      "app/(auth)", "components/error-screen.tsx", "components/not-found-content.tsx", "app/not-found.tsx",
      "app/global-error.tsx", "app/(app)/error.tsx",
    ],
    skip: (path) => path.includes("/(auth)/login/standard/"),
  },
];

function walk(path: string): string[] {
  if (statSync(path).isFile()) return /\.(tsx?|css)$/.test(path) ? [path] : [];
  return readdirSync(path).flatMap((entry) => walk(join(path, entry)));
}

/** The source with comments blanked (line numbers kept), and B1's split card blanked in the details screen. */
function readable(path: string): string {
  let text = readFileSync(path, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|[^:"'`])\/\/[^\n]*/g, (m, lead: string) => lead + " ".repeat(m.length - lead.length));
  if (path.endsWith("/transakcje/[id]/details-screen.tsx")) {
    const start = text.indexOf("data-split-card");
    const end = text.indexOf("</section>", start);
    if (start >= 0 && end > start) text = text.slice(0, start) + text.slice(start, end).replace(/[^\n]/g, " ") + text.slice(end);
  }
  return text;
}

const RULES: { ac: string; pattern: RegExp }[] = [
  { ac: "AC51 text size outside the type styles", pattern: /(?<![\w-])(?:[\w-]+:)*text-(?:\[\d[^\]]*\]|xs|sm|base|lg|[2-9]?xl)(?![\w-])/g },
  { ac: "AC52 radius outside the tokens", pattern: /(?<![\w-])(?:[\w-]+:)*rounded(?:-[trblse]{1,2})?(?:-\[[^\]]*\]|-(?:md|lg|xl|[2-9]xl|none)(?![\w-])|(?=["'`\s}]))/g },
  { ac: "AC61 disabled opacity other than 0.4", pattern: /disabled:opacity-(?!40(?![\w-]))[\w[\].]+/g },
  { ac: "AC64 hex colour literal", pattern: /#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?(?![0-9a-zA-Z])|\[#[0-9a-fA-F]{3,4}\]/g },
];

describe("standard wave B: the area files use only the standard's values", () => {
  for (const area of AREAS) {
    const files = area.paths.flatMap((p) => walk(join(SRC, p))).filter((p) => !(area.skip?.(p) ?? false));

    it(`${area.name}: the area's files are found`, () => {
      expect(files.length).toBeGreaterThan(0);
    });

    for (const rule of RULES) {
      it(`${area.name}: ${rule.ac}`, () => {
        const found = files.flatMap((path) => {
          const text = readable(path);
          return [...text.matchAll(rule.pattern)].map((m) => `${relative(ROOT, path)}:${text.slice(0, m.index).split("\n").length} ${m[0]}`);
        });
        expect(found).toEqual([]);
      });
    }
  }
});

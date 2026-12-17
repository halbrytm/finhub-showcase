/**
 * iOS zooms the page when a field under 16 px takes focus, and the page stays zoomed after the field
 * closes (the Kategorie add sheet and the Sprzedawcy search, owner 2026-11-01; earlier the amount
 * inputs, 2026-10-14, and the Kategorie search, package 6 AC1). Each was fixed where it was seen; this
 * reads every <input>, <textarea> and <select> under src/ so a new field under 16 px fails here instead.
 *
 * The size that counts on the phone is the unprefixed `text-*` class, or a `pointer-coarse:text-*` one
 * where the field keeps a smaller desktop size (the plan grid). `placeholder:` and other prefixed sizes
 * do not decide the field's own font size. A field hidden from view (radio, checkbox, file, hidden,
 * `sr-only`, `hidden`) never takes a visible focus and is skipped.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..", "..");
const SRC = join(ROOT, "src");

const NAMED: Record<string, number> = {
  "text-xs": 12, "text-sm": 14, "text-base": 16, "text-lg": 18, "text-xl": 20, "text-2xl": 24, "text-3xl": 30,
};
// Standard type utilities are sizes too. Read the actual CSS declaration, not an allowlist
// that would keep passing if a token were accidentally reduced below iOS's 16 px minimum.
const TYPE_PX = Object.fromEntries(
  [...readFileSync(join(SRC, "app/globals.css"), "utf8").matchAll(/@utility (t-[\w-]+)\s*\{[^}]*?font-size:\s*(\d+(?:\.\d+)?)px/g)]
    .map(match => [match[1]!, Number(match[2])]),
);
const SKIPPED_TYPES = new Set(["radio", "checkbox", "file", "hidden"]);

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return files(path);
    return entry.name.endsWith(".tsx") ? [path] : [];
  });
}

const sources = new Map(files(SRC).map((path) => [path, readFileSync(path, "utf8")]));

/** The text of `<input …>` up to its closing `>`, skipping `>` inside `{…}` and in `=>`. */
function tags(source: string): { name: string; line: number; text: string }[] {
  const found: { name: string; line: number; text: string }[] = [];
  for (const match of source.matchAll(/<(input|textarea|select)\b/g)) {
    // A tag named in a comment is prose, not a field (standard S.1: the Field primitive's doc comment names the
    // `<textarea>` its `multiline` draws; the real one below it is still read).
    const lineStart = source.lastIndexOf("\n", match.index) + 1;
    const before = source.slice(lineStart, match.index).trimStart();
    if (before.startsWith("*") || before.startsWith("//") || before.startsWith("/*") || before.startsWith("{/*")) continue;
    let depth = 0;
    let end = source.length;
    for (let at = match.index + 1; at < source.length; at++) {
      const char = source[at];
      if (char === "{") depth++;
      else if (char === "}") depth--;
      else if (char === ">" && depth === 0 && source[at - 1] !== "=") { end = at; break; }
    }
    found.push({
      name: match[1]!,
      line: source.slice(0, match.index).split("\n").length,
      text: source.slice(match.index, end + 1),
    });
  }
  return found;
}

/** A class constant's string, from the same file or any `export const` under src/. */
function constant(name: string, source: string): string | null {
  const pattern = new RegExp(`const ${name}\\s*=\\s*(?:\\n\\s*)?(["\`])([\\s\\S]*?)\\1`);
  const local = source.match(pattern);
  if (local) return local[2]!;
  for (const other of sources.values()) {
    const exported = other.match(new RegExp(`export ${pattern.source}`));
    if (exported) return exported[2]!;
  }
  return null;
}

/** Every class the field's `className` names, with constants spliced in. */
function classes(tag: string, source: string): string[] | null {
  const attribute = tag.match(/className=(?:"([^"]*)"|\{`([\s\S]*?)`\}|\{([A-Z_]+)\})/);
  if (!attribute) return null;
  let text = attribute[1] ?? attribute[2] ?? constant(attribute[3]!, source) ?? "";
  text = text.replace(/\$\{([A-Z_]+)\}/g, (_, name: string) => constant(name, source) ?? "");
  // A conditional class (`${kind === "amount" ? "t-title" : "t-field"}`): every branch's literal counts, so the
  // smallest branch is what the guard checks (standard A.5's Field, 2026-11-09).
  text = text.replace(/\$\{([^}]*)\}/g, (_, expression: string) =>
    [...expression.matchAll(/"([^"]*)"/g)].map((m) => m[1]).join(" "));
  return text.split(/\s+/).filter(Boolean);
}

function px(token: string): number | null {
  const arbitrary = token.match(/^text-\[(\d+(?:\.\d+)?)px\]$/);
  if (arbitrary) return Number(arbitrary[1]);
  return NAMED[token] ?? TYPE_PX[token] ?? null;
}

describe("every field is at least 16 px on the phone, so focusing it does not zoom an iPhone", () => {
  const fields = [...sources].flatMap(([path, source]) =>
    tags(source).map((tag) => ({ ...tag, path: relative(ROOT, path), source })),
  );
  // Call sites of the standard Field primitive (not the local `Field` wrappers some screens define).
  const primitiveFields = [...sources]
    .filter(([, source]) => /from "@\/components\/standard\/field"/.test(source))
    .flatMap(([path, source]) =>
      [...source.matchAll(/<Field\b/g)].map((match) => {
        let depth = 0;
        let end = source.length;
        for (let at = match.index + 1; at < source.length; at++) {
          const char = source[at];
          if (char === "{") depth++;
          else if (char === "}") depth--;
          else if (char === ">" && depth === 0 && source[at - 1] !== "=") { end = at; break; }
        }
        return { line: source.slice(0, match.index).split("\n").length, text: source.slice(match.index, end + 1), path: relative(ROOT, path), source };
      }),
    );

  it("reads standard type utilities without treating every t-* as a safe field size", () => {
    expect(px("t-field")).toBe(16);
    expect(px("t-body")).toBe(14);
    expect(px("t-unknown")).toBeNull();
  });

  it("finds the fields it is meant to guard", () => {
    // Fewer than this means the reader broke, not that the fields went away.
    // Standard wave B (AC50): a field moved onto the Field primitive is one `<Field` here, drawn by the primitive's
    // one `<input>` (checked below like any other); so the count is raw fields plus the primitive's call sites.
    expect(fields.length + primitiveFields.length).toBeGreaterThanOrEqual(35);
  });

  // Standard wave B (AC50): the Field primitive appends a caller's `className` to its own input, so a size set at a
  // call site is the field's size. Every call site of the primitive that sets a size keeps it at 16 px or more.
  for (const field of primitiveFields) {
    const list = classes(field.text, field.source);
    if (list === null) continue; // no className: the primitive's own t-field / t-title, checked as its <input>
    it(`${field.path}:${field.line} <Field> (the primitive)`, () => {
      const coarse = list.filter((token) => token.startsWith("pointer-coarse:")).map((token) => px(token.slice(15)));
      const base = list.filter((token) => !token.includes(":")).map(px);
      const sizes = (coarse.some((size) => size !== null) ? coarse : base).filter((size): size is number => size !== null);
      if (sizes.length > 0) expect(Math.min(...sizes)).toBeGreaterThanOrEqual(16);
      // An arbitrary or unknown text size the reader cannot price is a failure, not a pass.
      expect(list.filter((token) => /^text-\[/.test(token) && px(token) === null)).toEqual([]);
    });
  }

  for (const field of fields) {
    const type = field.text.match(/type="([^"]+)"/)?.[1] ?? "";
    if (SKIPPED_TYPES.has(type)) continue;
    const list = classes(field.text, field.source);
    if (list?.includes("sr-only") || list?.includes("hidden")) continue;

    it(`${field.path}:${field.line} <${field.name}${type ? ` type="${type}"` : ""}>`, () => {
      expect(list, "the field's className could not be read").not.toBeNull();
      const coarse = list!.filter((token) => token.startsWith("pointer-coarse:")).map((token) => px(token.slice(15)));
      const base = list!.filter((token) => !token.includes(":")).map(px);
      const sizes = (coarse.some((size) => size !== null) ? coarse : base).filter((size): size is number => size !== null);
      expect(sizes, "the field sets no font size of its own").not.toHaveLength(0);
      expect(Math.min(...sizes)).toBeGreaterThanOrEqual(16);
    });
  }
});

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { PieceInput, Side } from "../../supabase/functions/_shared/budget/types.ts";
import type { ListRow } from "../../supabase/functions/_shared/transactions/filter.ts";

// Mutation runs load a copy outside this repository, with the same unmodified tests.
const root = process.env.FINHUB_B6_MUTATION_ROOT ?? process.cwd();
const { parseImport, matchRows, wholeZloty, planLines, projectedMarks } = await import(pathToFileURL(resolve(root,
  "scripts/budget-import-2026/plan.ts")).href) as typeof import("../../scripts/budget-import-2026/plan.ts");
const header = "nr\tdata\tkategoria\tkto\topis\tkomentarz\tzl\ttag\tnazwa";
function text(date = "2026-07-02", amount = "601", tag = "P", name = "Invented item", category = "Invented expense") {
  return `${header}\n999\t${date}\t${category}\tPRIVATE_MERCHANT\tPRIVATE_DESCRIPTION\tPRIVATE_COMMENT\t${amount}\t${tag}\t${name}\n`;
}
const categories = ["expense", "other"].map(id => ({ id, name: `Invented ${id}`, colorGroup: "neutral", isOwnTransfer: false }));
function row(id: string, amountMinor = 60050, changes: Partial<ListRow> = {}): ListRow {
  return { id, accountId: null, resolvedDate: "2026-07-02", amountMinor, currency: "PLN", direction: "DBIT",
    categoryId: "expense", categoryIsOwnTransfer: false, excludedFromTotals: false, merchantDisplay: null,
    descriptionRaw: null, ...changes };
}
function input(rows: ListRow[], sides: ReadonlyMap<string, Side> = new Map([["expense", "wydatki"], ["other", "wydatki"]])): PieceInput {
  return { rows, pins: [], flags: [], sides };
}

describe("B6 parser from the input contract", () => {
  it("accepts TSV and Markdown prose/missing outer pipes with physical line numbers", () => {
    const tsv = parseImport(readFileSync("tests/budget-b6/fixture.tsv", "utf8"), ".tsv");
    expect(() => parseImport(readFileSync("tests/budget-b6/fixture.md", "utf8"), ".md")).not.toThrow();
    const md = parseImport(readFileSync("tests/budget-b6/fixture.md", "utf8"), ".md");
    expect(tsv.map(r => r.line)).toEqual([2, 3, 4, 5]);
    expect(md.map(r => r.line)).toEqual([7, 8, 9, 10]);
    const withoutLine = (rows: typeof md) => rows.map(r => ({ date: r.date, category: r.category, zloty: r.zloty, tag: r.tag, name: r.name }));
    expect(withoutLine(md)).toEqual(withoutLine(tsv));
    expect(tsv[3]?.name).toBe("Invented split · wrzesień");
    expect(JSON.stringify(tsv, (_, v) => typeof v === "bigint" ? String(v) : v)).not.toMatch(/SECRET_(MERCHANT|DESCRIPTION|COMMENT)/);
  });
  it("TSV discards merchant/description/comment and generates the Polish month fallback", () => {
    const parsed = parseImport(readFileSync("tests/budget-b6/fixture.tsv", "utf8"), ".tsv");
    expect(parsed[3]?.name).toBe("Invented split · wrzesień");
    expect(JSON.stringify(parsed, (_, v) => typeof v === "bigint" ? String(v) : v)).not.toMatch(/SECRET_(MERCHANT|DESCRIPTION|COMMENT)/);
  });
  it("accepts optional outer pipes and UTF-8 BOM/CRLF", () => {
    const md = `| ${header.replaceAll("\t", " | ")} |\n| ${Array(9).fill("---").join(" | ")} |\n| ${text().split("\n")[1]!.replaceAll("\t", " | ")} |`;
    expect(parseImport(md, ".md")).toHaveLength(1);
    expect(parseImport(`\uFEFF${text().replaceAll("\n", "\r\n")}`, ".tsv")).toHaveLength(1);
  });
  it.each([
    [text().replace("nr\t", "wrong\t"), 1, "nagłówek"],
    [text("2026-02-30"), 2, "data"], [text("2026-13-01"), 2, "data"],
    [text("2026-01-01", "-0"), 2, "kwota"],
    [text("2026-01-01", "--200"), 2, "kwota"], [text("2026-01-01", "-1.5"), 2, "kwota"], [text("2026-01-01", "600.5"), 2, "kwota"],
    [text("2026-01-01", "6e2"), 2, "kwota"], [text("2026-01-01", "601", "X"), 2, "tag"],
  ])("refuses malformed values without echoing data (%#)", (source, line, reason) => {
    expect(() => parseImport(source as string, ".tsv")).toThrow(new RegExp(`Wiersz ${line}:.*${reason}`));
  });
  it("refuses an extra pipe in a Markdown cell and names its physical line", () => {
    const source = readFileSync("tests/budget-b6/fixture.md", "utf8").replace("SECRET_DESCRIPTION", "SECRET|DESCRIPTION");
    expect(() => parseImport(source, ".md")).toThrow(/Wiersz 7:.*kolumn/);
  });
  it("reports typed names longer than 80 characters; truncates only a generated fallback", () => {
    const parsed = parseImport(text(undefined, undefined, undefined, "界".repeat(81)), ".tsv");
    expect(matchRows(parsed, categories, input([row("one")]), new Set(["one"])).skipped).toEqual([
      { line: 2, reason: "nazwa pozycji przekracza 80 znaków" },
    ]);
    const generated = parseImport(text(undefined, undefined, undefined, "", "界".repeat(90)), ".tsv")[0]!;
    expect(Array.from(generated.name)).toHaveLength(80);
  });
});

describe("B6 matching adversarial cases", () => {
  it.each([[60049, 600n], [60050, 601n], [60051, 601n], [Number.MAX_SAFE_INTEGER, 90071992547410n]])(
    "rounds %i grosze to whole złoty using exact half away arithmetic", (amount, expected) => {
      expect(wholeZloty(amount as number)).toBe(expected);
    });
  it.each([-1, 0.5, Number.MAX_SAFE_INTEGER + 1])("refuses invalid stored amounts %s", amount => {
    expect(() => wholeZloty(amount)).toThrow();
  });
  it.each([
    { excludedFromTotals: true }, { paired: true }, { categoryIsOwnTransfer: true },
    { direction: "CRDT" as const }, { currency: "EUR" }, { resolvedDate: "2027-07-02" },
  ])("does not match a piece outside the query's domain: %j", changes => {
    expect(matchRows(parseImport(text(), ".tsv"), categories, input([row("one", 60050, changes)]), new Set(["one"])))
      .toMatchObject({ items: [], skipped: [{ line: 2, reason: "brak pasującego kawałka" }] });
  });
  it("never matches an unbooked pending hold", () => {
    expect(matchRows(parseImport(text(), ".tsv"), categories, input([row("hold")]), new Set()).items).toEqual([]);
  });
  it("reports both duplicates, ambiguity and no match by physical line; Z changes nothing", () => {
    const parsed = parseImport(text() + text().split("\n")[1] + "\n", ".tsv");
    expect(matchRows(parsed, categories, input([row("one")]), new Set(["one"]))).toMatchObject({ items: [],
      skipped: [{ line: 2, reason: "kilka wierszy wskazuje ten sam kawałek" }, { line: 3, reason: "kilka wierszy wskazuje ten sam kawałek" }] });
    expect(matchRows(parsed.slice(0, 1), categories, input([row("a"), row("b")]), new Set(["a", "b"])))
      .toMatchObject({ items: [], skipped: [{ line: 2, reason: "więcej niż jeden pasujący kawałek" }] });
    expect(matchRows(parseImport(text(undefined, undefined, "Z"), ".tsv"), categories, input([]), new Set()))
      .toEqual({ items: [], flags: [], skipped: [], ordinaryCount: 1 });
  });
  it("groups folded names across dates, retaining the first spelling and one piece per row", () => {
    const parsed = parseImport(text(undefined, undefined, undefined, "  Invented ITEM ") +
      text("2026-07-03", "700", "P", "invented item").split("\n")[1] + "\n", ".tsv");
    const result = matchRows(parsed, categories, input([row("one"), row("two", 70049, { resolvedDate: "2026-07-03" })]), new Set(["one", "two"]));
    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.name).toBe("Invented ITEM");
    expect(result.items[0]?.rows.map(r => r.piece.row.amountMinor)).toEqual([60050, 70049]);
  });
  it("rejects all rows sharing a name across categories, even if one category is outside plan", () => {
    const parsed = parseImport(text() + text("2026-07-03", "601", "P", "Invented item", "Invented other").split("\n")[1] + "\n", ".tsv");
    const result = matchRows(parsed, categories, input([row("one"), row("two", 60050, { categoryId: "other", resolvedDate: "2026-07-03" })],
      new Map([["expense", "wydatki"], ["other", "poza_planem"]])), new Set(["one", "two"]));
    expect(result.items).toEqual([]);
    expect(result.skipped).toEqual([2, 3].map(line => ({ line, reason: "wspólna nazwa pozycji wskazuje różne kategorie" })));
  });
});

describe("B6 independently calculated base nets and 10 zł averages", () => {
  it.each([[4999, 0], [5000, 1000], [5001, 1000], [-4999, 0], [-5000, -1000], [-5001, -1000]])(
    "ten-month total %s rounds once to %s in both future months", (total, expected) => {
      const result = planLines(categories, input([row("one", Math.abs(total), { direction: total < 0 ? "CRDT" : "DBIT" })],
        new Map([["expense", "przychody"], ["other", "wydatki"]])));
      // On Przychody, reverse the direction to keep the expected total in that side's orientation.
      expect(result.lines.find(l => l.categoryId === "expense")?.amounts).toEqual([
        0, 0, 0, 0, 0, 0, -total, 0, 0, 0, -expected || 0, -expected || 0,
      ]);
    });
  it("Drobne uses all twelve filled values and only Wydatki, with exact member sums", () => {
    const cats = ["low", "high", "negative", "income", "outside"].map(id => ({ id, name: id, colorGroup: "neutral", isOwnTransfer: false }));
    const sides = new Map<string, Side>([["low", "wydatki"], ["high", "wydatki"], ["negative", "wydatki"], ["income", "przychody"], ["outside", "poza_planem"]]);
    const result = planLines(cats, input([
      row("a", 24999, { categoryId: "low" }), row("b", 25000, { categoryId: "high" }),
      row("c", 5000, { categoryId: "negative", direction: "CRDT" }),
    ], sides));
    expect(result.drobneMembers).toEqual(["low", "negative"]);
    expect(result.lines.map(l => l.categoryId)).toEqual(["high", "income", null]);
    expect(result.lines.find(l => l.categoryId === null)?.amounts).toEqual([0, 0, 0, 0, 0, 0, 19999, 0, 0, 0, 1000, 1000]);
  });
});

describe("B6 round 2 header-controlled pipe mode", () => {
  const h = header.replaceAll("\t", " | ");
  const sep = Array(9).fill("---").join(" | ");
  const data = text().split("\n")[1]!.replaceAll("\t", " | ");
  it.each([
    [h, sep, `| ${data} |`],
    [`| ${h} |`, `| ${sep} |`, data],
    [`| ${h} |`, `| ${sep} |`, `| ${data}`],
    [`| ${h} |`, `| ${sep} |`, `${data} |`],
  ])("refuses data row/header pipe disagreement by physical line (%#)", (head, separator, body) => {
    expect(() => parseImport(`Prose\n${head}\n${separator}\n${body}`, ".md"))
      .toThrow(/Wiersz 4: wiersz niezgodny z nagłówkiem tabeli/);
  });
  it.each([
    [`| ${h} |`, sep], [`| ${h} |`, `| ${sep}`], [`| ${h} |`, `${sep} |`],
    [h, `| ${sep} |`],
  ])("requires separator row to obey the header's pipe mode too (%#)", (head, separator) => {
    const body = head.startsWith("|") ? `| ${data} |` : data;
    expect(() => parseImport(`Prose\n${head}\n${separator}\n${body}`, ".md"))
      .toThrow(/Wiersz 3: wiersz niezgodny z nagłówkiem tabeli/);
  });
});

describe("B6 round 2 refund matching", () => {
  function parsed(...rows: string[]) {
    return parseImport(header + "\n" + rows.map(s => s.split("\n")[1]).join("\n"), ".tsv");
  }
  function match(sources: string[], pieces: ListRow[], sides?: ReadonlyMap<string, Side>) {
    return matchRows(parsed(...sources), categories, input(pieces, sides), new Set(pieces.map(p => p.id)));
  }
  it.each([[50, "-1"], [149, "-1"], [150, "-2"], [23450, "-235"], [49999, "-500"]])(
    "partial refund %i grosze matches %s without a 500 zł floor", (amount, zl) => {
      const result = match([text(undefined, zl, "J")], [row("credit", amount, { direction: "CRDT" })]);
      expect(result.flags.map(f => f.piece.row.amountMinor)).toEqual([amount]);
      expect(result.skipped).toEqual([]);
    });
  it("positive zl never matches CRDT and negative zl never matches DBIT", () => {
    for (const [zl, direction] of [["601", "CRDT"], ["-601", "DBIT"]] as const) {
      expect(match([text(undefined, zl, "J")], [row("piece", 60050, { direction })]))
        .toMatchObject({ flags: [], items: [], skipped: [{ line: 2, reason: "brak pasującego kawałka" }] });
    }
    const result = match([text(undefined, "601", "J"), text(undefined, "-601", "J")],
      [row("debit"), row("credit", 60050, { direction: "CRDT" })]);
    expect(result.flags.map(f => f.piece.transactionId)).toEqual(["debit", "credit"]);
    expect(result.skipped).toEqual([]);
  });
  it.each([{ excludedFromTotals: true }, { paired: true }, { categoryIsOwnTransfer: true },
    { currency: "EUR" }, { resolvedDate: "2027-07-02" }])("refund rejects outside counted domain %j", changes => {
    expect(match([text(undefined, "-601", "J")], [row("credit", 60050, { direction: "CRDT", ...changes })]))
      .toMatchObject({ flags: [], skipped: [{ line: 2, reason: "brak pasującego kawałka" }] });
  });
  it("unbooked CRDT cannot match", () => {
    const result = matchRows(parsed(text(undefined, "-601", "J")), categories,
      input([row("hold", 60050, { direction: "CRDT" })]), new Set());
    expect(result.flags).toEqual([]);
    expect(result.skipped).toEqual([{ line: 2, reason: "brak pasującego kawałka" }]);
  });
  it("refund ambiguity and duplicate J/P rows mark neither credit", () => {
    const credit = row("credit", 60050, { direction: "CRDT" });
    const duplicate = match([text(undefined, "-601", "J"), text(undefined, "-601", "P")], [credit]);
    expect(duplicate.flags).toEqual([]); expect(duplicate.items).toEqual([]);
    expect(duplicate.skipped).toEqual([2, 3].map(line => ({ line, reason: "kilka wierszy wskazuje ten sam kawałek" })));
    const ambiguous = match([text(undefined, "-601", "J")], [credit, { ...credit, id: "second" }]);
    expect(ambiguous.flags).toEqual([]);
    expect(ambiguous.skipped).toEqual([{ line: 2, reason: "więcej niż jeden pasujący kawałek" }]);
  });
  it("refund before debit keeps the whole group's first spelling", () => {
    const result = match([text("2026-08-01", "-1", "P", "FIRST Spelling"),
      text(undefined, "601", "P", "first spelling")],
    [row("credit", 50, { direction: "CRDT", resolvedDate: "2026-08-01" }), row("debit")]);
    expect(result.skipped).toEqual([]);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.name).toBe("FIRST Spelling");
    expect(result.items[0]?.rows.map(m => m.piece.transactionId)).toEqual(["debit"]);
    expect(result.items[0]?.refunds.map(m => m.piece.transactionId)).toEqual(["credit"]);
  });
  it("first spelling survives a skipped duplicate refund earlier in the group", () => {
    const result = match([text("2026-08-01", "-1", "P", "FIRST Spelling"),
      text("2026-08-01", "-1", "P", "first spelling"), text(undefined, "601", "P", "first spelling")],
    [row("credit", 50, { direction: "CRDT", resolvedDate: "2026-08-01" }), row("debit")]);
    expect(result.items[0]?.name).toBe("FIRST Spelling");
    expect(result.items[0]?.refunds).toEqual([]);
    expect(result.skipped.map(s => s.line)).toEqual([2, 3]);
  });
  it.each(["missing", "ambiguous", "duplicate", "J", "Z"])("refund requires an applied DBIT P, not %s", variant => {
    const sources = [text("2026-08-01", "-1", "P")];
    const pieces = [row("credit", 50, { direction: "CRDT", resolvedDate: "2026-08-01" }), row("debit")];
    if (variant === "missing") pieces.pop();
    sources.push(text(undefined, "601", variant === "J" || variant === "Z" ? variant : "P"));
    if (variant === "ambiguous") pieces.push(row("second"));
    if (variant === "duplicate") sources.push(text());
    const result = match(sources, pieces);
    expect(result.items).toEqual([]);
    expect(result.skipped).toContainEqual({ line: 2, reason: "zwrot bez wydatku o tej nazwie" });
  });
  it("cross-category debit/refund group rejects all, even when refund precedes debit", () => {
    const result = match([text("2026-08-01", "-1", "P", "Invented item", "Invented other"), text()],
      [row("credit", 50, { direction: "CRDT", resolvedDate: "2026-08-01", categoryId: "other" }), row("debit")]);
    expect(result.items).toEqual([]);
    expect(result.skipped).toEqual([2, 3].map(line => ({ line, reason: "wspólna nazwa pozycji wskazuje różne kategorie" })));
  });
  it("refund Z is counted even unmatched and never receives a mark", () => {
    expect(match([text(undefined, "-1", "Z")], []))
      .toEqual({ flags: [], items: [], skipped: [], ordinaryCount: 1 });
  });
});


describe("B6 round 2 dry-run projection", () => {
  it("projects credit pins and flags before computing base nets without mutating the input", () => {
    const pieces = [row("base", 50000), row("debit"),
      row("refund", 12049, { direction: "CRDT", resolvedDate: "2026-08-01" }),
      row("flag", 150, { direction: "CRDT", resolvedDate: "2026-09-01" }),
      row("ordinary", 100, { direction: "CRDT", resolvedDate: "2026-10-01" })];
    const source = text() + text("2026-08-01", "-120").split("\n")[1] + "\n" +
      text("2026-09-01", "-2", "J").split("\n")[1] + "\n" + text("2026-10-01", "-1", "Z").split("\n")[1];
    const original = input(pieces);
    const copy = structuredClone(original);
    const matches = matchRows(parseImport(source, ".tsv"), categories, original, new Set(pieces.map(p => p.id)));
    expect(matches.skipped).toEqual([]);
    const projected = projectedMarks(original, matches);
    expect(projected.pins.map(p => p.transactionId)).toEqual(["debit", "refund"]);
    expect(projected.flags.map(p => p.transactionId)).toEqual(["flag"]);
    expect(original).toEqual(copy);
    expect(planLines(categories, projected).lines.find(l => l.categoryId === "expense")?.amounts)
      .toEqual([0, 0, 0, 0, 0, 0, 50000, 0, 0, -100, 5000, 5000]);
  });
});

describe("B6 round 2 refund non-pinnable pieces", () => {
  it.each(["uncategorised", "outside"])("refund %s cannot be pinned or flagged", variant => {
    const source = parseImport(text(undefined, "-1", "J", "Invented item",
      variant === "uncategorised" ? "(bez kategorii)" : "Invented other"), ".tsv");
    const pieces = input([row("credit", 50, { direction: "CRDT", categoryId: variant === "uncategorised" ? null : "other" })],
      new Map([["expense", "wydatki"], ["other", "poza_planem"]]));
    const result = matchRows(source, categories, pieces, new Set(["credit"]));
    expect(result.flags).toEqual([]); expect(result.items).toEqual([]);
    expect(result.skipped).toEqual([{ line: 2, reason: "kawałek bez kategorii lub poza planem nie może otrzymać przypięcia ani flagi" }]);
  });
  it("49 grosze rounds to zero and cannot match a minus-one-złoty row", () => {
    const result = matchRows(parseImport(text(undefined, "-1", "J"), ".tsv"), categories,
      input([row("credit", 49, { direction: "CRDT" })]), new Set(["credit"]));
    expect(result.flags).toEqual([]);
    expect(result.skipped).toEqual([{ line: 2, reason: "brak pasującego kawałka" }]);
  });
});

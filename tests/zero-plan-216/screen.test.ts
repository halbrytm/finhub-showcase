/**
 * #216 verifier, screen layer: the real assembler and `buildBudgetScreen` over invented rows
 * (tests/budget-e1/fixtures.ts: c0 „Żywność i chemia” planned 3 000,49 zł, c1 „Wynagrodzenie” income,
 * c2–c4 in Drobne at 600 zł, c5 „Wycofana” retired without a line, c6 „Bez planu” planned 0 every month).
 * Plus Z5: the old section name is gone from the shipped code and „Poza planem” is not.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { data, input, plans, row } from "../budget-e1/fixtures.ts";

// FINHUB_216_SCREEN_COPY: a mutated copy of screen.ts, outside the repository, for the verifier's mutation runs.
const { buildBudgetScreen }: typeof import("../../src/lib/budget/screen.ts") =
  await import(process.env.FINHUB_216_SCREEN_COPY ?? "../../src/lib/budget/screen.ts");

const screen = (i = input()) => buildBudgetScreen(data(i), plans);
const clean = (s: string) => s.replaceAll(" ", " ");
const item = { id: "invented-item", plan_id: "p", name: "Invented item", kind: "wydatek" as const, category_id: "c0", suggestion: false, budget_plans: { year: 2027 } };

describe("Z1 — the zero-plan line on the month screen", () => {
  it("control: with no movement, „Bez planu” is the one line behind „bez ruchu”", () => {
    const s = screen();
    expect(s.expenseLines!.hidden.map(l => l.name)).toEqual(["Bez planu"]);
    expect(s.expenseLines!.hiddenLabel).toBe("+ 1 linia bez ruchu w tym miesiącu");
  });

  it("with an unpinned DBIT it shows plan 0, the actual, and the over state; no longer among the lines with no movement", () => {
    const i = input(); i.monthData.rows = [row("z", 5000, "DBIT", { categoryId: "c6" })];
    const s = screen(i);
    expect(s.expenseLines!.hidden).toEqual([]);
    expect(s.expenseLines!.hiddenLabel).toBeNull();
    const l = s.expenseLines!.shown.find(l => l.name === "Bez planu")!;
    expect(l).toMatchObject({ plan: "0", actual: "−50", remaining: "−50", over: true, above: false });
  });
});

describe("Z2 — listed with „linia bez planu w {miesiąc}”, counted once, „Razem” its own sum", () => {
  const month = () => {
    const i = input();
    i.monthData.rows = [row("food", 10000, "DBIT", { categoryId: "c0", merchantDisplay: "Invented grocer" }),
      row("zero", 5000, "DBIT", { categoryId: "c6", merchantDisplay: "Invented pharmacy" }),
      row("gift", 2000, "DBIT", { categoryId: "c6", merchantDisplay: "Invented gift" }),
      row("old", 900, "DBIT", { categoryId: "c5", merchantDisplay: "Invented old shop" })];
    i.flags = [{ transaction_id: "gift", part: null }];
    return screen(i);
  };

  it("the header counts each piece once: 100 + 50 + 20 + 9 = 179 zł, not 229", () => {
    const s = month();
    expect(clean(s.summary!.expenses.actual)).toBe("−179 zł");
    expect(s.expenseLines!.shown.find(l => l.name === "Bez planu")).toMatchObject({ actual: "−50", over: true });
    expect(s.expenseLines!.shown.find(l => l.name === "Bez planu")!.oneOffs.map(o => o.actual)).toEqual(["−20"]);
    expect(s.expenseLines!.shown.find(l => l.name === "Żywność i chemia")!.actual).toBe("−100");
  });

  it("the section lists the zero-plan piece with its reason, the one-off and the retired piece; „Razem” = 50 + 20 + 9", () => {
    const s = month();
    const rows = Object.fromEntries(s.outside!.rows.map(r => [r.title, r]));
    expect(Object.keys(rows).sort()).toEqual(["Invented gift", "Invented old shop", "Invented pharmacy"]);
    expect(rows["Invented pharmacy"]!.meta).toBe("linia bez planu w czerwcu · 15 cze");
    expect(clean(rows["Invented pharmacy"]!.amount)).toBe("−50 zł");
    expect(rows["Invented gift"]!.meta).toBe("jednorazowy · Bez planu · 15 cze");
    expect(rows["Invented old shop"]!.meta).toBe("kategoria wycofana · 15 cze");
    expect(clean(s.outside!.total)).toBe("−79 zł");
  });
});

describe("Z3 / AC51b — the one-off mark on exactly the flagged rows", () => {
  it("flagged rows (an expense on a zero-plan line, a retired inflow) carry it; the rest do not", () => {
    const i = input();
    i.sides = i.sides.map(s => (s.category_id === "c5" ? { ...s, side: "przychody" } : s));
    i.monthData.rows = [row("zero", 5000, "DBIT", { categoryId: "c6" }), row("flagged-zero", 2000, "DBIT", { categoryId: "c6" }),
      row("flagged-planned", 3000, "DBIT", { categoryId: "c0" }), row("retired-in", 12550, "CRDT", { categoryId: "c5" }),
      row("retired-plain", 100, "CRDT", { categoryId: "c5", resolvedDate: "2027-06-14" })];
    i.flags = ["flagged-zero", "flagged-planned", "retired-in"].map(transaction_id => ({ transaction_id, part: null }));
    const s = screen(i);
    const oneOff = Object.fromEntries(s.outside!.rows.map(r => [r.href.split("?")[0]!.replace("/transakcje/", ""), r.oneOff]));
    expect(oneOff).toEqual({ "zero": false, "flagged-zero": true, "flagged-planned": true, "retired-in": true, "retired-plain": false });
    // …and the flagged expense on the zero-plan line is still out of its line's actual.
    expect(s.expenseLines!.shown.find(l => l.name === "Bez planu")!.actual).toBe("−50");
  });
});

describe("Z4 — a planned line over its plan lists nothing", () => {
  it("„Żywność i chemia” 3 000,49 zł planned, 3 500 zł spent: over, and no section at all", () => {
    const i = input(); i.monthData.rows = [row("a", 300000, "DBIT", { categoryId: "c0" }), row("b", 50000, "DBIT", { categoryId: "c0" })];
    const s = screen(i);
    expect(s.expenseLines!.shown.find(l => l.name === "Żywność i chemia")).toMatchObject({ over: true, remaining: "−500" });
    expect(s.outside).toBeNull();
  });
});

describe("#216 adversarial, screen", () => {
  it("a zero-plan line whose only piece is pinned to an item stays behind „bez ruchu” and lists nothing", () => {
    const i = input(); i.monthData.rows = [row("pinned", 6000, "DBIT", { categoryId: "c6" })]; i.itemRows = i.monthData.rows;
    i.items = [item]; i.payments = [{ item_id: item.id, month: 12, amount_minor: 1000 }];
    i.pins = [{ transaction_id: "pinned", part: null, item_id: item.id }];
    const s = screen(i);
    expect(s.expenseLines!.hidden.map(l => l.name)).toEqual(["Bez planu"]);
    expect(s.outside).toBeNull();
    expect(clean(s.summary!.expenses.actual)).toBe("−60 zł");
  });

  it("a split across a planned and a zero-plan line: each part in its own line, only the zero-plan part listed, the header once", () => {
    const i = input();
    i.monthData.rows = [row("split", 10000, "DBIT", { categoryId: "c0", merchantDisplay: "Invented split", extraParts: [{ categoryId: "c6", amountMinor: 3000 }] })];
    const s = screen(i);
    expect(s.expenseLines!.shown.find(l => l.name === "Żywność i chemia")!.actual).toBe("−70");
    expect(s.expenseLines!.shown.find(l => l.name === "Bez planu")).toMatchObject({ actual: "−30", over: true });
    expect(s.outside!.rows.map(r => [r.title, clean(r.amount), r.meta.split(" · ")[0]])).toEqual([["Invented split", "−30 zł", "linia bez planu w czerwcu"]]);
    expect(clean(s.summary!.expenses.actual)).toBe("−100 zł");
  });
});

describe("Z5 — „Spoza planu” is gone from src/ and supabase/functions/; „Poza planem” stays", () => {
  const files = (dir: string): string[] => readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : /\.(ts|tsx|js|mjs|css|json|sql|md)$/.test(name) ? [path] : [];
  });
  const shipped = [...files("src"), ...files("supabase/functions")];

  it("no file says „Spoza planu” or „SPOZA” in any case", () => {
    expect(shipped.length).toBeGreaterThan(50);
    const offenders = shipped.filter(path => /spoza\s+planu|spoza/i.test(readFileSync(path, "utf8")));
    expect(offenders).toEqual([]);
  });

  it("the renamed copy is where the card puts it", () => {
    const read = (path: string) => readFileSync(path, "utf8");
    expect(read("src/app/(app)/miesiac/budzet/page.tsx")).toContain("NIEPLANOWANE");
    expect(read("src/app/(app)/miesiac/budzet/page.tsx")).toContain("Razem nieplanowane");
    expect(read("src/app/(app)/transakcje/[id]/budget-section.tsx")).toContain("w budżecie w „Nieplanowane”");
    expect(read("src/components/category-drawer/bulk-budget.tsx")).toContain("w „Nieplanowane”. Plan na kolejny rok go pominie.");
    const i = input(); i.monthData.rows = [row("f", 2000, "DBIT", { categoryId: "c0" })]; i.flags = [{ transaction_id: "f", part: null }];
    expect(screen(i).expenseLines!.shown.find(l => l.name === "Żywność i chemia")!.oneOffs[0]!.meta).toBe("poza linią · w „Nieplanowane”");
  });

  it("„Poza planem” (the side) is still in the planning screen and the shared types", () => {
    for (const path of ["src/app/(plan)/plan/[rok]/line-panel.tsx", "src/app/(plan)/plan/[rok]/plan-grid.tsx",
      "src/lib/budget/grid-screen.ts", "supabase/functions/_shared/budget/types.ts"]) {
      expect(readFileSync(path, "utf8"), path).toContain("Poza planem");
    }
  });
});

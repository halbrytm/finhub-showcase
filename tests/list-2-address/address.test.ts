import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applyFilters, CASH_ACCOUNT, NO_FILTERS, type ListRow } from "@shared/transactions/filter.ts";
import { paramsOf, parseListQuery, parseZloty, serialiseListQuery } from "@/lib/transakcje/query";

// Package 3 task 2 (.ai/specs/2026-10-13-transaction-list.md §4.1, AC19, AC33). Written by /cto (light tier)
// from the criteria. Invented ids and rows only.

const NOW = new Date("2026-10-13T10:00:00Z");
const A = "aaaaaaaa-0000-4000-8000-000000000001";
const B = "bbbbbbbb-0000-4000-8000-000000000002";
const C = "cccccccc-0000-4000-8000-000000000003";
const FOOD = "dddddddd-0000-4000-8000-000000000004";
const HEALTH = "eeeeeeee-0000-4000-8000-000000000005";

const row = (id: string, patch: Partial<ListRow> = {}): ListRow => ({
  id, accountId: A, resolvedDate: "2026-09-12", amountMinor: 10000, currency: "PLN", direction: "DBIT",
  categoryId: FOOD, categoryIsOwnTransfer: false, excludedFromTotals: false, merchantDisplay: "Invented",
  descriptionRaw: null, ...patch,
});
const rows: ListRow[] = [
  row("a-food"),
  row("b-food", { accountId: B }),
  row("c-food", { accountId: C }),
  row("cash", { accountId: null }),
  row("a-none", { categoryId: null }),
  row("a-own", { categoryIsOwnTransfer: true }),
  row("split", { amountMinor: 15000, extraParts: [{ categoryId: HEALTH, amountMinor: 4000 }] }),
];
const parse = (search: string) => parseListQuery(paramsOf(new URLSearchParams(search)), NOW);
const listed = (search: string) => applyFilters(rows, parse(search).filters).map((r) => [r.id, r.amountMinor]);

describe("AC19: an existing link opens the same rows as before", () => {
  // Before this change the parser set `accountId`/`categoryId` to the one value; applyFilters with those is the
  // reference ("the same rows as before").
  const before = (patch: Partial<typeof NO_FILTERS>) => applyFilters(rows, { ...NO_FILTERS, ...patch }).map((r) => [r.id, r.amountMinor]);

  it("one konto (an account, and gotowka)", () => {
    expect(listed(`miesiac=2026-09&konto=${B}`)).toEqual(before({ accountId: B }));
    expect(listed(`miesiac=2026-09&konto=${CASH_ACCOUNT}`)).toEqual(before({ accountId: CASH_ACCOUNT }));
    expect(listed(`miesiac=2026-09&konto=${B}`)).toEqual([["b-food", 10000]]);
  });
  it("one kategoria, including a split listed by its part's amount", () => {
    expect(listed(`miesiac=2026-09&kategoria=${HEALTH}`)).toEqual(before({ categoryId: HEALTH }));
    expect(listed(`miesiac=2026-09&kategoria=${HEALTH}`)).toEqual([["split", 4000]]);
  });
  it("bez=1 and wlasne=1", () => {
    expect(listed("miesiac=2026-09&bez=1")).toEqual(before({ uncategorised: true }));
    expect(listed("miesiac=2026-09&wlasne=1")).toEqual(before({ ownOnly: true }));
  });
  it("widok=kategorie opens the by-category view, and is never written back", () => {
    const query = parse(`miesiac=2026-09&widok=kategorie&konto=${A}`);
    expect(query.sort).toBe("kategorie");
    expect(query.month).toBe("2026-09");
    const written = serialiseListQuery(query).toString();
    expect(written).not.toContain("widok");
    expect(parse(written).sort).toBe("kategorie");
  });
  it("a link with none of the new parameters keeps the stream default and no one-month mode", () => {
    const query = parse("miesiac=2026-09");
    expect(query.sort).toBe("chronologicznie");
    expect(query.oneMonth).toBe(false);
    expect(serialiseListQuery(query).toString()).toBe("miesiac=2026-09");
  });
});

describe("AC33: two konto values are honoured", () => {
  it("both accounts' rows, no others; gotowka among them matches cash", () => {
    expect(listed(`miesiac=2026-09&konto=${A}&konto=${B}`).map(([id]) => id).sort())
      .toEqual(["a-food", "a-none", "a-own", "b-food", "split"]);
    expect(listed(`miesiac=2026-09&konto=${B}&konto=${CASH_ACCOUNT}`).map(([id]) => id).sort()).toEqual(["b-food", "cash"]);
  });
  it("survive a round trip through the address (what the next page and Wszystkie bez kategorii are sent)", () => {
    const again = parse(serialiseListQuery(parse(`miesiac=2026-09&konto=${B}&konto=${A}&kategoria=${FOOD}&kategoria=${HEALTH}`)).toString());
    expect([...again.filters.accounts].sort()).toEqual([A, B]);
    expect([...again.filters.categories].sort()).toEqual([FOOD, HEALTH]);
  });
  it("every handler that parses the address keeps repeated values (no Object.fromEntries)", () => {
    for (const path of ["wiersze/route.ts", "bez-kategorii/route.ts", "zbiorcza/route.ts"]) {
      const source = readFileSync(new URL(`../../src/app/(app)/transakcje/${path}`, import.meta.url), "utf8");
      expect(source, path).not.toMatch(/Object\.fromEntries/);
      expect(source, path).toMatch(/paramsOf\(/);
    }
  });
});

describe("§4.1 new parameters", () => {
  it("od/do: złoty to integer grosze; spaces ignored; anything else ignored", () => {
    expect(parseZloty("100")).toBe(10000);
    expect(parseZloty("1 000")).toBe(100000);
    expect(parseZloty("100,5")).toBe(10050);
    expect(parseZloty("0.05")).toBe(5);
    expect(parseZloty("19.99")).toBe(1999); // a float would give 1998.9999…
    for (const bad of ["1.234", "-5", "abc", "1e3", "", "1,2,3", "0x10"]) expect(parseZloty(bad), bad).toBeNull();
    const query = parse("miesiac=2026-09&od=1 000&do=abc");
    expect(query.filters.fromMinor).toBe(100000);
    expect(query.filters.toMinor).toBeNull();
  });
  it("kierunek, komentarz, sort, zakres; malformed values ignored; round trip is stable", () => {
    const search = `miesiac=2026-09&konto=${B}&konto=${A}&kierunek=wplywy&od=100,5&do=200&komentarz=1&sort=kwota-rosnaco&zakres=miesiac`;
    const query = parse(search);
    expect(query.filters.direction).toBe("credit");
    expect(query.filters.withComment).toBe(true);
    expect(query.sort).toBe("kwota-rosnaco");
    expect(query.oneMonth).toBe(true);
    const once = serialiseListQuery(query).toString();
    expect(serialiseListQuery(parse(once)).toString()).toBe(once);
    const junk = parse("miesiac=2026-09&kierunek=w-bok&sort=losowo&zakres=rok&komentarz=tak&konto=nie-uuid");
    expect(junk.filters.direction).toBe("all");
    expect(junk.sort).toBe("chronologicznie");
    expect(junk.oneMonth).toBe(false);
    expect(junk.filters.withComment).toBe(false);
    expect(junk.filters.accounts).toEqual([]);
  });
});

import { describe, expect, it } from "vitest";
import { orderInGroup, rankSearchResults } from "../../supabase/functions/_shared/categorise/order.ts";

// #83 round 2 (/pm-cpo, 2026-10-06): within a group Polish collation with „- inne” last; search results put names
// starting with the query first, each part in that order.
const c = (name: string, id = name) => ({ id, name });
const names = (xs: { name: string }[]) => xs.map((x) => x.name);

describe("orderInGroup", () => {
  it("collates Polish names and puts the „- inne” catch-all last", () => {
    expect(names(orderInGroup([
      c("Codzienne wydatki - inne"), c("Żywność i chemia domowa"), c("Jedzenie poza domem"), c("Alkohol"),
    ]))).toEqual(["Alkohol", "Jedzenie poza domem", "Żywność i chemia domowa", "Codzienne wydatki - inne"]);
  });
  it("uses Polish collation, not code points (Ł after L, Ś after S)", () => {
    expect(names(orderInGroup([c("Łódź"), c("Zabawki"), c("Lody"), c("Śniadania"), c("Sport")])))
      .toEqual(["Lody", "Łódź", "Sport", "Śniadania", "Zabawki"]);
  });
  it("recognises „- inne” case-insensitively and with trailing spaces", () => {
    expect(names(orderInGroup([c("Dom - INNE  "), c("Gaz"), c("Prąd")]))).toEqual(["Gaz", "Prąd", "Dom - INNE  "]);
  });
  it("is total: equal names fall back to id", () => {
    expect(orderInGroup([c("Gaz", "b"), c("Gaz", "a")]).map((x) => x.id)).toEqual(["a", "b"]);
  });
  it("does not mutate its input", () => {
    const input = [c("B"), c("A")];
    orderInGroup(input);
    expect(names(input)).toEqual(["B", "A"]);
  });
});

describe("rankSearchResults", () => {
  const all = [c("Dzieci - zdrowie"), c("Zdrowie i uroda"), c("Zakupy - inne"), c("Paliwo")];
  it("puts names starting with the query first (frame K2: „zdr”)", () => {
    expect(names(rankSearchResults(all, "zdr"))).toEqual(["Zdrowie i uroda", "Dzieci - zdrowie"]);
  });
  it("folds diacritics and case like the search does", () => {
    expect(names(rankSearchResults([c("Żywność"), c("Kawa i żywność")], "ZYW"))).toEqual(["Żywność", "Kawa i żywność"]);
  });
  it("orders each part by the group rule, „- inne” last", () => {
    expect(names(rankSearchResults([c("Zakupy - inne"), c("Zakupy online"), c("Zabawki")], "za")))
      .toEqual(["Zabawki", "Zakupy online", "Zakupy - inne"]);
  });
  it("matches nothing for an empty query", () => {
    expect(rankSearchResults(all, "  ")).toEqual([]);
  });
});

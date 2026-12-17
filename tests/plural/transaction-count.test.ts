import { describe, expect, it } from "vitest";
import { transactionCount } from "../../supabase/functions/_shared/plural.ts";

// #83 (/pm-cpo ruling, 2026-10-06): the multi-select heading „{N} transakcje” uses Polish plural forms —
// 1 transakcja; n%10 in 2..4 and n%100 not in 12..14 → transakcje; otherwise transakcji.
describe("transactionCount", () => {
  it.each([
    [1, "1 transakcja"], [2, "2 transakcje"], [4, "4 transakcje"], [5, "5 transakcji"],
    [12, "12 transakcji"], [14, "14 transakcji"], [21, "21 transakcji"], [22, "22 transakcje"],
    [24, "24 transakcje"], [25, "25 transakcji"], [112, "112 transakcji"], [122, "122 transakcje"], [0, "0 transakcji"],
  ])("%i → %s", (n, text) => {
    expect(transactionCount(n)).toBe(text);
  });
});

import { describe, expect, it } from "vitest";
import { detailsReturn } from "../../src/lib/transakcje/details-return.ts";

// #184 (audit F1), written by /cto from F1a–F1d of `.ai/review/audit-f1-impl.md`: details opened from Budżet or a
// budget item go back there, and the one allow-list still refuses anything that is not one of the app's own screens.

const ITEM = "/miesiac/budzet/pozycja/0b9f6a52-3c1d-4e2f-8a7b-1c2d3e4f5a6b";

describe("#184 F1a/F1b: Budżet and an item screen are honoured with their labels", () => {
  it.each([
    ["/miesiac/budzet", "Budżet"],
    ["/miesiac/budzet?miesiac=2026-10", "Budżet"],
    [ITEM, "Pozycja"],
    [`${ITEM}?miesiac=2026-10`, "Pozycja"],
  ])("%s → ‹ %s, to exactly that address", (href, label) => {
    expect(detailsReturn(href)).toEqual({ href, label });
  });
});

describe("#184 F1d: today's screens unchanged", () => {
  it.each([
    ["/", "Home"],
    ["/transakcje", "Transakcje"],
    ["/transakcje?miesiac=2026-10&kategoria=x", "Transakcje"],
    ["/miesiac", "Miesiąc"],
    ["/miesiac?miesiac=2026-09", "Miesiąc"],
  ])("%s → ‹ %s", (href, label) => {
    expect(detailsReturn(href)).toEqual({ href, label });
  });
});

describe("#184 F1d: anything else falls back (null)", () => {
  it.each([
    undefined,
    "",
    "   ",
    "//evil.example/transakcje",
    "https://evil.example/miesiac/budzet",
    "javascript:alert(1)",
    "/miesiac/budzetX",
    "/miesiac/budzet/pozycja/not-a-uuid",
    `${ITEM}/edytuj`,
    "/miesiac/budzet/pozycja/nowa",
    "/wiecej",
    "/transakcje/0b9f6a52-3c1d-4e2f-8a7b-1c2d3e4f5a6b",
    "/miesiac/budzet#x",
    "/transakcje?x=1#frag",
  ])("%j → null", (href) => {
    expect(detailsReturn(href as string | undefined)).toBeNull();
  });
});

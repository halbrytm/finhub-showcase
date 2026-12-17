import { describe, expect, it } from "vitest";
import { cashReturn } from "@/lib/transakcje/cash-return";

const month = "2026-07";
const fallback = "/transakcje?miesiac=2026-07";
const id = "11111111-2222-4333-8444-555555555555";

describe("#82 cash-screen return address", () => {
  it.each([
    ["/", "Home"],
    ["/transakcje?miesiac=2026-06&q=invented", "Transakcje"],
    ["/miesiac?miesiac=2026-06", "Miesiąc"],
  ])("returns to an allowed list %s after save or delete", (address, label) => {
    expect(cashReturn(address, month)).toEqual({
      backHref: address, backLabel: label, deletedHref: address,
    });
  });

  it("returns to details after edit but to its original list after delete", () => {
    const details = `/transakcje/${id}?wroc=${encodeURIComponent("/transakcje?miesiac=2026-06&q=invented")}`;
    expect(cashReturn(details, month)).toEqual({
      backHref: details, backLabel: "Transakcja",
      deletedHref: "/transakcje?miesiac=2026-06&q=invented",
    });
  });

  it.each([
    undefined, "https://invented.invalid/transakcje", "//invented.invalid/transakcje",
    "/wiecej", "/%74ransakcje", "/transakcje%2F..%2Fwiecej",
    "/transakcje#fragment", "/transakcje?miesiac=2026-07#fragment",
    "/transakcje/relative", "/miesiac/../wiecej",
  ])("rejects a non-list return address %s", (address) => {
    expect(cashReturn(address, month)).toEqual({
      backHref: fallback, backLabel: "Transakcje", deletedHref: fallback,
    });
  });

  it.each([
    "https://invented.invalid", "//invented.invalid", "/wiecej", "/%74ransakcje",
    `/transakcje/${id}`,
  ])("does not follow a details address's unsafe inner return %s", (inner) => {
    const details = `/transakcje/${id}?wroc=${encodeURIComponent(inner)}`;
    expect(cashReturn(details, month)).toEqual({
      backHref: details, backLabel: "Transakcja", deletedHref: fallback,
    });
  });
});

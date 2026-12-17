import { describe, expect, it } from "vitest";
import {
  bankDataTitle, inMonth, lastDayOfMonth, monthGenitive, monthNominative,
  periodLine,
} from "../../supabase/functions/_shared/month/labels.ts";

describe("Miesiąc Polish labels from §4.7", () => {
  it("uses the required cases for every month, including we wrześniu", () => {
    const forms = [
      ["styczeń", "stycznia", "w styczniu"], ["luty", "lutego", "w lutym"],
      ["marzec", "marca", "w marcu"], ["kwiecień", "kwietnia", "w kwietniu"],
      ["maj", "maja", "w maju"], ["czerwiec", "czerwca", "w czerwcu"],
      ["lipiec", "lipca", "w lipcu"], ["sierpień", "sierpnia", "w sierpniu"],
      ["wrzesień", "września", "we wrześniu"], ["październik", "października", "w październiku"],
      ["listopad", "listopada", "w listopadzie"], ["grudzień", "grudnia", "w grudniu"],
    ];
    forms.forEach(([nominative, genitive, locative], index) => {
      const month = `2026-${String(index + 1).padStart(2, "0")}`;
      expect(monthNominative(month)).toBe(nominative);
      expect(monthGenitive(month)).toBe(genitive);
      expect(inMonth(month)).toBe(locative);
    });
  });

  it("distinguishes current from past-open and uses the real last day, including leap February", () => {
    expect(periodLine({ month: "2026-10", kind: "current", today: "2026-10-01" }))
      .toBe("do dziś · 1–1 października, miesiąc w toku");
    expect(periodLine({ month: "2026-09", kind: "past-open", today: "2026-10-01" }))
      .toBe("cały miesiąc · 1–30 września · otwarty");
    expect(bankDataTitle("2026-09")).toBe("Dane z banków do 30.09");
    expect(lastDayOfMonth("2028-02")).toBe(29);
    expect(bankDataTitle("2028-02")).toBe("Dane z banków do 29.02");
  });
});

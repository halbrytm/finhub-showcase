import { describe, expect, it } from "vitest";
import {
  categoryErrorMessage,
  categoryRowText,
  categoriesSummary,
  COLOR_GROUP_LABELS,
  deactivateQuestion,
  orderCategories,
  pairsRememberLine,
} from "../../supabase/functions/_shared/categories/kategorie.ts";

describe("Job 4 Kategorie wording and order", () => {
  it("puts active categories by descending current-month count, then Polish name, and inactive last", () => {
    const rows = [
      { name: "Żaba", active: true, monthCount: 1 },
      { name: "Nieczynna", active: false, monthCount: 99 },
      { name: "Źrebak", active: true, monthCount: 2 },
      { name: "Ącki", active: true, monthCount: 2 },
      { name: "Aktywny", active: true, monthCount: 0 },
    ];
    expect(orderCategories(rows).map((row) => row.name)).toEqual([
      "Ącki", "Źrebak", "Żaba", "Aktywny", "Nieczynna",
    ]);
    expect(rows[0]?.name).toBe("Żaba"); // caller's data is not reordered
  });

  it("uses the locative month, year for inactive, and own-transfer explanation", () => {
    expect(categoryRowText({ active: true, isOwnTransfer: false, monthCount: 1, yearCount: 8 }, "2026-09", 2026))
      .toBe("1 transakcja we wrześniu");
    expect(categoryRowText({ active: true, isOwnTransfer: false, monthCount: 2, yearCount: 8 }, "2026-10", 2026))
      .toBe("2 transakcje w październiku");
    expect(categoryRowText({ active: true, isOwnTransfer: true, monthCount: 9, yearCount: 9 }, "2026-10", 2026))
      .toBe("nie liczy się do sum");
    expect(categoryRowText({ active: false, isOwnTransfer: false, monthCount: 0, yearCount: 5 }, "2026-10", 2026))
      .toBe("nieaktywna · 5 transakcji w 2026");
  });

  it("inflects both category counts and pair warnings in Polish", () => {
    expect(categoriesSummary(1, 2)).toBe("1 aktywna · 2 nieaktywne");
    expect(categoriesSummary(5, 1)).toBe("5 aktywnych · 1 nieaktywna");
    expect(categoriesSummary(22, 0)).toBe("22 aktywne · 0 nieaktywnych");
    expect(pairsRememberLine(1)).toBe("1 sprzedawca pamięta tę kategorię");
    expect(pairsRememberLine(2)).toBe("2 sprzedawcy pamiętają tę kategorię");
    expect(pairsRememberLine(5)).toBe("5 sprzedawców pamięta tę kategorię");
    expect(deactivateQuestion("Wymyślona")).toBe("Dezaktywować Wymyślona?");
  });

  it("says separately why empty, long, active-duplicate, and inactive-duplicate names fail", () => {
    expect(categoryErrorMessage("FH001", "add")).toBe("Podaj nazwę kategorii");
    expect(categoryErrorMessage("FH002", "rename")).toBe("Nazwa może mieć najwyżej 40 znaków");
    expect(categoryErrorMessage("FH003", "add")).toBe("Taka kategoria już istnieje");
    expect(categoryErrorMessage("FH004", "rename")).toBe("Taka kategoria już istnieje (nieaktywna)");
    expect(categoryErrorMessage("23514", "deactivate")).toMatch(/przelew własny/);
  });

  it("offers the owner's Inne name for the nieskat swatch", () => {
    expect(COLOR_GROUP_LABELS).toHaveLength(13);
    expect(COLOR_GROUP_LABELS.find(([slug]) => slug === "nieskat")?.[1]).toBe("Inne");
  });
});

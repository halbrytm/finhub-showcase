/**
 * One name order for the whole app (/pm-cpo 2026-10-28 „later, not now”; owner's go 2026-10-29): Polish alphabetical
 * order, and a run of digits compares by value, so „Pozycja 2” comes before „Pozycja 10”. Every name sort goes through
 * `compareNames`, so two lists of the same names never disagree.
 */
import { describe, expect, it } from "vitest";
import { compareNames } from "../../supabase/functions/_shared/text/names.ts";
import { orderInGroup } from "../../supabase/functions/_shared/categorise/order.ts";

const sorted = (names: string[]) => [...names].sort(compareNames);

describe("compareNames", () => {
  it("orders numbers inside names by value", () => {
    expect(sorted(["Pozycja 10", "Pozycja 2", "Pozycja 1"])).toEqual(["Pozycja 1", "Pozycja 2", "Pozycja 10"]);
    expect(sorted(["Rata 12/2026", "Rata 3/2026"])).toEqual(["Rata 3/2026", "Rata 12/2026"]);
  });

  it("keeps Polish alphabetical order", () => {
    expect(sorted(["Żywność", "Łódź", "Lato", "Śniadanie", "Sport", "Tankowanie", "Ćwiczenia", "Cukier"]))
      .toEqual(["Cukier", "Ćwiczenia", "Lato", "Łódź", "Sport", "Śniadanie", "Tankowanie", "Żywność"]);
  });

  it("is 0 only for the same name", () => {
    expect(compareNames("Czynsz", "Czynsz")).toBe(0);
    expect(compareNames("Czynsz", "Czynsz 2")).toBeLessThan(0);
  });

  it("is the order the category screen uses", () => {
    const names = orderInGroup([
      { id: "a", name: "Kurs 10" }, { id: "b", name: "Kurs 2" }, { id: "c", name: "Kursy - inne" },
    ]).map((c) => c.name);
    expect(names).toEqual(["Kurs 2", "Kurs 10", "Kursy - inne"]);
  });
});

/** Drawer defaults and visibility from §4.4, independently of the client. */
import { describe, expect, it } from "vitest";
import { drawerToggle, type DrawerToggleInput } from "../../supabase/functions/_shared/categorise/toggle.ts";

const base: DrawerToggleInput = {
  origin: "bank", merchantKey: "INVENTED MERCHANT", merchantSource: "description",
  descriptionRaw: "Invented receipt 41", plainPairCategoryName: null,
  isMixed: false, titlePairExists: false,
};

describe("§4.4 remember toggle", () => {
  it("starts on for a new merchant, off for a known merchant", () => {
    expect(drawerToggle(base)).toEqual({ visible: true, defaultOn: true, subline: "nowy sprzedawca" });
    expect(drawerToggle({ ...base, plainPairCategoryName: "Invented food" })).toEqual({
      visible: true, defaultOn: false, subline: "teraz: Invented food",
    });
  });
  it("treats an unknown title at a mixed transfer as new, but a known title as remembered", () => {
    const mixed = { ...base, merchantSource: "counterparty" as const, isMixed: true,
      plainPairCategoryName: "Invented plain" };
    expect(drawerToggle(mixed)).toEqual({ visible: true, defaultOn: true,
      subline: "sprzedawca mieszany · zapamięta z tytułem" });
    expect(drawerToggle({ ...mixed, titlePairExists: true })).toMatchObject({
      visible: true, defaultOn: false,
    });
  });
  it("hides the switch for a cash entry, missing merchant key and title-less transfer", () => {
    for (const input of [
      { ...base, origin: "manual" as const },
      { ...base, merchantKey: null },
      { ...base, merchantSource: "counterparty" as const, descriptionRaw: null },
      { ...base, merchantSource: "counterparty" as const, descriptionRaw: "  " },
    ]) expect(drawerToggle(input)).toEqual({ visible: false });
  });
});

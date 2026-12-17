/** Step 2.5 §4.5/§6.7: these expectations come from the specification, not UI code. */
import { describe, expect, it } from "vitest";
import { bulkToggle, overwriteWarning } from "../../supabase/functions/_shared/categorise/bulk.ts";

// A copy outside the repository may be selected for a mutation check; the ordinary run
// imports the implementation in the tree. No production data or credentials are involved.
const ownModule = await import(process.env.FINHUB_OWN_TRANSFER_COPY ??
  "../../supabase/functions/_shared/categorise/own-transfer.ts");
const chooseOwnTransferCategory = ownModule.chooseOwnTransferCategory as
  (values: { id: string; name: string; active: boolean; isOwnTransfer: boolean }[]) => string | null;

describe("2.5 bulk drawer wording and own-transfer choice", () => {
  it("AC27 warns exactly when any selected row already has a category", () => {
    expect(overwriteWarning(0, 3)).toBeNull();
    expect(overwriteWarning(1, 3)).toBe("1 z 3 ma już kategorię — zostaną nadpisane wybraną.");
    expect(overwriteWarning(3, 3)).toBe("3 z 3 mają już kategorię — zostaną nadpisane wybraną.");
  });

  it("§4.5 has a remember toggle off by default and explains present versus future writes", () => {
    expect(bulkToggle(2, 3)).toEqual({
      visible: true,
      defaultOn: false,
      label: "Zapamiętaj 2 sprzedawców",
      subline: "Wyłączone: zmienia tylko te 3 transakcje. Włączone: przyszłe transakcje tych sprzedawców też dostaną tę kategorię.",
    });
    expect(bulkToggle(0, 3)).toEqual({ visible: false });
  });

  it("AC28 chooses the active flagged Przelew własny, not an arbitrary own-transfer or inactive/unflagged category", () => {
    expect(chooseOwnTransferCategory([
      { id: "card", name: "Spłata karty kredytowej", active: true, isOwnTransfer: true },
      { id: "own", name: "Przelew własny", active: true, isOwnTransfer: true },
      { id: "fake", name: "Przelew własny", active: true, isOwnTransfer: false },
    ])).toBe("own");
    expect(chooseOwnTransferCategory([
      { id: "inactive", name: "Przelew własny", active: false, isOwnTransfer: true },
      { id: "other", name: "Unrelated", active: true, isOwnTransfer: false },
    ])).toBeNull();
    // #180 S2 re-expression: this used to expect null ("a sole remaining flagged category can instead mean
    // credit-card repayment or savings"). S2 now decides it: the single active is_own_transfer category is
    // chosen, whatever its name. (Through the app this shape cannot arise — AC8 keeps flagged categories
    // active — only by an out-of-band write.)
    expect(chooseOwnTransferCategory([
      { id: "card", name: "Spłata karty kredytowej", active: true, isOwnTransfer: true },
      { id: "inactive", name: "Przelew własny", active: false, isOwnTransfer: true },
    ])).toBe("card");
  });
});

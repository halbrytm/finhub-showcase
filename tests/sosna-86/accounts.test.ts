/** AC16: invented account labels and colours; no database or bank connection. */
import { expect, it } from "vitest";
import { accountColour, accountLabel } from "../../src/lib/transakcje/accounts";

it("AC16: an uploaded account has its registered display name and Sosna colour", () => {
  expect(accountLabel(null, "savings", "Sosna Bank Fikcyjne")).toBe("Sosna Bank Fikcyjne");
  expect(accountColour(null, "savings", "Sosna Bank Fikcyjne")).toBe("sosna");
});

it("AC16: existing bank colours stay distinct from Sosna", () => {
  expect(accountColour("Lazur", "current", "Wymyślona osoba")).toBe("elazur");
  expect(accountColour("Lazur", "card", "Wymyślona osoba")).toBe("karta");
  expect(accountColour("Orbita", "current", "Wymyślona osoba")).toBe("orbita");
});

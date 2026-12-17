import { describe, expect, it } from "vitest";
import { describeOutcome } from "../../src/app/(app)/wiecej/polaczenia/outcome.ts";

describe("Sosna #84: words the member sees after choosing an invented file", () => {
  it("AC10 shows added/present counts, balance and its date", () => {
    expect(describeOutcome({
      kind: "added", accountId: "invented-account", uploadId: "invented-upload",
      accountName: "Sosna Bank Fikcyjna", rowsAdded: 2, rowsPresent: 3,
      balanceMinor: 40101, balanceAsOf: "2026-04-10",
    })).toEqual({
      tone: "ok", title: "Sosna Bank Fikcyjna",
      body: "Dodano 2 nowe · 3 już były · stan na 10.04: 401,01 zł",
    });
  });

  it("AC5, AC6, AC7 and AC9 give their distinct refusals", () => {
    expect(describeOutcome({ kind: "not-sosna" }).title).toBe("To nie jest wyciąg XML z Sosna Bank");
    expect(describeOutcome({ kind: "currency", currency: "CHF" }).title).toContain("CHF");
    expect(describeOutcome({ kind: "empty" }).title).toBe("Plik nie zawiera operacji");
    expect(describeOutcome({ kind: "unknown-account", lastFour: "4444" })).toEqual({
      tone: "warn", title: "Nieznane konto •••• 4444 — nic nie dodano",
    });
    expect(describeOutcome({ kind: "failed" })).toEqual({
      tone: "warn", title: "Nie udało się wgrać pliku", body: "Nic nie dodano. Spróbuj jeszcze raz.",
    });
  });
});

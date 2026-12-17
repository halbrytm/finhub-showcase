/**
 * AC32 — "WHEN a connection is bootstrapped, the system shall store one row
 * per account in the `POST /sessions` response, carrying that account's uid,
 * name, product and currency. A later sync shall not overwrite those fields."
 *
 * This file tests the first sentence. The second is about the sync, which is
 * step 1.4 and does not exist yet; there is nothing here that could overwrite
 * anything, so it is reported as not testable at this step rather than faked.
 *
 * The end-to-end half — that the rows actually reach `public.accounts` — is in
 * `bootstrap-end-to-end.test.ts`, which runs the real script against the real
 * local database.
 *
 * Every account uid, name and product below is invented.
 */
import { describe, expect, it } from "vitest";

import { mapSessionCreateResponse } from "../../supabase/functions/_shared/eb/session.ts";
import { sessionsPostBody } from "./support.ts";

describe("AC32 — the accounts come from the POST /sessions response", () => {
  it("produces one entry per account, carrying uid, name, product and currency", () => {
    const body = sessionsPostBody("test-sesja-ac32");

    const mapped = mapSessionCreateResponse(body);

    expect(mapped.ebSessionId).toBe("test-sesja-ac32");
    expect(mapped.accounts).toHaveLength(3);
    expect(mapped.accounts[0]).toEqual({
      ebAccountUid: "test-uid-konto-osobiste",
      name: "Konto wymyślone A",
      product: "Konto osobiste wymyślone",
      currency: "PLN",
      identificationHash: null,
    });
    expect(mapped.accounts[1]).toEqual({
      ebAccountUid: "test-uid-karta",
      name: "Karta wymyślona",
      product: "Karta kredytowa wymyślona",
      currency: "PLN",
      identificationHash: null,
    });
    // The Orbita-shaped case: `product` is empty on that bank's account (§6).
    expect(mapped.accounts[2]?.ebAccountUid).toBe("test-uid-bez-produktu");
    expect(mapped.accounts[2]?.name).toBe("Konto wymyślone C");
    expect(mapped.accounts[2]?.currency).toBe("EUR");
    expect(mapped.accounts[2]?.product ?? "").toBe("");
  });

  it("keeps each account's own currency rather than one currency for the connection", () => {
    const body = {
      session_id: "test-sesja-waluty",
      accounts: [
        { uid: "test-uid-pln", name: "Konto PLN", product: "Osobiste", currency: "PLN" },
        { uid: "test-uid-eur", name: "Konto EUR", product: "Osobiste", currency: "EUR" },
        { uid: "test-uid-gbp", name: "Konto GBP", product: "Osobiste", currency: "GBP" },
      ],
    };

    const mapped = mapSessionCreateResponse(body);

    expect(mapped.accounts.map((account) => account.currency)).toEqual(["PLN", "EUR", "GBP"]);
  });

  it("carries an empty `product` and a null `product` through as the same absence", () => {
    const mapped = mapSessionCreateResponse({
      session_id: "test-sesja-produkt",
      accounts: [
        { uid: "test-uid-pusty", name: "Konto puste", product: "", currency: "PLN" },
        { uid: "test-uid-null", name: "Konto null", product: null, currency: "PLN" },
        { uid: "test-uid-brak", name: "Konto bez pola", currency: "PLN" },
      ],
    });

    expect(mapped.accounts.map((account) => account.product ?? "")).toEqual(["", "", ""]);
    expect(mapped.accounts.map((account) => account.name)).toEqual([
      "Konto puste",
      "Konto null",
      "Konto bez pola",
    ]);
  });

  it("produces no accounts, and does not fail, when the bank returns none", () => {
    const mapped = mapSessionCreateResponse({ session_id: "test-sesja-puste", accounts: [] });

    expect(mapped.ebSessionId).toBe("test-sesja-puste");
    expect(mapped.accounts).toEqual([]);
  });

  it("keeps a duplicated uid as two entries rather than silently folding them", () => {
    // AC32 says one row per account in the response. Two entries sharing a uid
    // cannot both become a row (the schema is unique on
    // (connection_id, eb_account_uid)); what matters here is that the mapper
    // does not quietly drop one, which would lose an account without a word.
    const mapped = mapSessionCreateResponse({
      session_id: "test-sesja-duplikat",
      accounts: [
        { uid: "test-uid-ten-sam", name: "Konto pierwsze", product: "A", currency: "PLN" },
        { uid: "test-uid-ten-sam", name: "Konto drugie", product: "B", currency: "PLN" },
      ],
    });

    expect(mapped.accounts).toHaveLength(2);
    expect(mapped.accounts.map((account) => account.name)).toEqual([
      "Konto pierwsze",
      "Konto drugie",
    ]);
  });

  describe("a malformed response is refused rather than half-stored", () => {
    it("refuses an account with no uid", () => {
      expect(() =>
        mapSessionCreateResponse({
          session_id: "test-sesja-bez-uid",
          accounts: [{ name: "Konto bez uid", product: "A", currency: "PLN" }],
        }),
      ).toThrow(/uid/);
    });

    it("refuses an account with an empty uid", () => {
      expect(() =>
        mapSessionCreateResponse({
          session_id: "test-sesja-pusty-uid",
          accounts: [{ uid: "", name: "Konto", product: "A", currency: "PLN" }],
        }),
      ).toThrow(/uid/);
    });

    it("refuses a response with no session_id", () => {
      expect(() => mapSessionCreateResponse({ accounts: [] })).toThrow(/session_id/);
    });

    it("refuses a response whose accounts is not an array", () => {
      expect(() =>
        mapSessionCreateResponse({ session_id: "test-sesja-zle", accounts: { uid: "x" } }),
      ).toThrow(/accounts/);
    });

    it("refuses a body that is not an object at all", () => {
      expect(() => mapSessionCreateResponse(null)).toThrow();
      expect(() => mapSessionCreateResponse("{}")).toThrow();
      expect(() => mapSessionCreateResponse([])).toThrow();
    });
  });

  it("ignores unrelated fields while retaining the cross-session hash", () => {
    // cash_account_type and credit_limit belong to AC34 (step 1.6). They are
    // present in the real response and must not make the mapper fail.
    const mapped = mapSessionCreateResponse({
      session_id: "test-sesja-dodatkowe",
      accounts: [
        {
          uid: "test-uid-dodatkowe",
          name: "Konto wymyślone",
          product: "Osobiste",
          currency: "PLN",
          cash_account_type: "CACC",
          credit_limit: { amount: "500.00", currency: "PLN" },
          identification_hash: "test-hash",
        },
      ],
    });

    expect(mapped.accounts).toEqual([
      {
        ebAccountUid: "test-uid-dodatkowe",
        name: "Konto wymyślone",
        product: "Osobiste",
        currency: "PLN",
        identificationHash: "test-hash",
      },
    ]);
  });
});

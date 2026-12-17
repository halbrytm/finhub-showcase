/**
 * AC36 — "WHEN a connection is bootstrapped, the system shall record its
 * consent expiry and status from `GET /sessions/{id}`, not from the
 * institution's advertised maximum."
 *
 * The criterion has two halves. The first is a mapping: `AUTHORIZED` becomes
 * `active`, anything else becomes `rejected` (§7.0), and the expiry is
 * whatever `access.valid_until` says. The second is the one that has already
 * cost this project a day once — the expiry must never be computed from the
 * length that was *requested*. §7.2 requests 180 days for Lazur; a bank that
 * answers 90 must produce 90. `docs/decisions.md`, 2026-09-16, "Advertised
 * consent validity is not a promise": `GET /aspsps` advertises 180 for both
 * banks and Orbita granted 90.
 *
 * That second half is proved end to end in `bootstrap-end-to-end.test.ts`,
 * where the script requests 180 and the stubbed GET answers 90.
 *
 * Every date and session id below is invented.
 */
import { describe, expect, it } from "vitest";

import {
  bankConsentConfig,
  requestedValidUntil,
  SUPPORTED_BANKS,
} from "../../supabase/functions/_shared/eb/consent.ts";
import { mapSessionStatusResponse } from "../../supabase/functions/_shared/eb/session.ts";
import { sessionsGetBody } from "./support.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

describe("AC36 — status and expiry come from GET /sessions/{id}", () => {
  it("maps AUTHORIZED to active and keeps the expiry the bank reported", () => {
    const mapped = mapSessionStatusResponse(
      sessionsGetBody("AUTHORIZED", "2026-12-18T09:15:00Z"),
    );

    expect(mapped.status).toBe("active");
    expect(mapped.consentValidUntil.toISOString()).toBe("2026-12-18T09:15:00.000Z");
  });

  it.each(["PENDING", "REVOKED", "CANCELLED", "EXPIRED", "authorized", "Authorized", "AUTHORISED"])(
    "maps %s to rejected",
    (status) => {
      const mapped = mapSessionStatusResponse(sessionsGetBody(status, "2026-12-18T09:15:00Z"));

      expect(mapped.status).toBe("rejected");
    },
  );

  it("reads the expiry from the GET body and from nowhere else", () => {
    // The only input is the GET body: the same function called twice with two
    // different bodies yields two different expiries, and nothing about the
    // bank, the clock or the requested length can reach it.
    const ninety = mapSessionStatusResponse(sessionsGetBody("AUTHORIZED", "2026-12-18T00:00:00Z"));
    const oneEighty = mapSessionStatusResponse(
      sessionsGetBody("AUTHORIZED", "2027-03-18T00:00:00Z"),
    );

    expect(ninety.consentValidUntil.toISOString()).toBe("2026-12-18T00:00:00.000Z");
    expect(oneEighty.consentValidUntil.toISOString()).toBe("2027-03-18T00:00:00.000Z");
  });

  it("accepts the instant format Enable Banking sends, including an offset", () => {
    expect(
      mapSessionStatusResponse(sessionsGetBody("AUTHORIZED", "2026-12-18T09:15:00+02:00"))
        .consentValidUntil.toISOString(),
    ).toBe("2026-12-18T07:15:00.000Z");
  });

  describe("a GET that cannot be trusted is refused rather than guessed at", () => {
    it("refuses a body with no access.valid_until", () => {
      expect(() =>
        mapSessionStatusResponse({ status: "AUTHORIZED", access: {} }),
      ).toThrow(/valid_until/);
    });

    it("refuses a body with no access object", () => {
      expect(() => mapSessionStatusResponse({ status: "AUTHORIZED" })).toThrow(/access/);
    });

    it("refuses an unparseable valid_until rather than storing an invalid date", () => {
      expect(() =>
        mapSessionStatusResponse(sessionsGetBody("AUTHORIZED", "za pół roku")),
      ).toThrow(/valid_until/);
    });

    it("refuses a body with no status", () => {
      expect(() =>
        mapSessionStatusResponse({ access: { valid_until: "2026-12-18T00:00:00Z" } }),
      ).toThrow(/status/);
    });
  });
});

describe("§7.2 — the requested consent length is per bank", () => {
  it("requests 180 days for Lazur", () => {
    expect(bankConsentConfig("Lazur").requestedDays).toBe(180);
  });

  it("requests 150 days for Orbita, which refused 180 (2026-09-16) and granted 150 (2026-12-04)", () => {
    expect(bankConsentConfig("Orbita").requestedDays).toBe(150);
  });

  it("knows exactly the original two banks plus Iskra (Iskra spec §4.1)", () => {
    expect(Object.keys(SUPPORTED_BANKS).sort()).toEqual(["Iskra Bank", "Orbita", "Lazur"]);
    expect(bankConsentConfig("Iskra Bank")).toEqual({ name: "Iskra Bank", country: "PL", requestedDays: 180 });
    expect(() => bankConsentConfig("PKO")).toThrow();
    expect(() => bankConsentConfig("")).toThrow();
  });

  it("turns a length in days into the instant to send, without touching the clock itself", () => {
    const now = new Date("2026-09-19T10:30:00.000Z");

    expect(requestedValidUntil(now, 180)).toBe("2027-03-18T10:30:00Z");
    expect(requestedValidUntil(now, 90)).toBe("2026-12-18T10:30:00Z");
    expect(new Date(requestedValidUntil(now, 180)).getTime() - now.getTime()).toBe(180 * DAY_MS);
    expect(new Date(requestedValidUntil(now, 90)).getTime() - now.getTime()).toBe(90 * DAY_MS);
  });

  it("formats without fractional seconds, as the bank's API expects", () => {
    expect(requestedValidUntil(new Date("2026-09-19T10:30:00.456Z"), 90)).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/,
    );
  });

  it("crosses a leap day and a year end without drifting", () => {
    expect(requestedValidUntil(new Date("2027-12-31T23:00:00.000Z"), 90)).toBe(
      "2028-03-30T23:00:00Z",
    );
    expect(requestedValidUntil(new Date("2028-01-01T00:00:00.000Z"), 180)).toBe(
      "2028-06-29T00:00:00Z",
    );
  });
});

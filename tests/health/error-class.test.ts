/**
 * AC9 of .ai/specs/2026-09-29-job3-trust-the-data.md (job 3 step 1.1): "The error class shall
 * follow §4.1's mapping for each stored `last_error` code." `last_error` is stored as
 * "{code} {endpoint}". Expectations come from §4.1's list, written out here, not from the code.
 */
import { describe, expect, it } from "vitest";

import { errorClassOf } from "../../supabase/functions/_shared/health/errorClass.ts";

const RATE = "limit zapytań banku";
const REJECTED = "bank odrzucił zapytanie lub miał awarię";
const NETWORK = "brak połączenia z bankiem";
const UNKNOWN = "nieznany błąd";

const ENDPOINT = "/accounts/invented-uid/transactions";

describe("AC9 — the error class of each stored last_error code (§4.1)", () => {
  it("http_429 -> limit zapytań banku", () => {
    expect(errorClassOf(`http_429 ${ENDPOINT}`)).toBe(RATE);
  });

  it("http_400 -> bank odrzucił zapytanie lub miał awarię (the 2026-09-29 ASPSP_ERROR case)", () => {
    expect(errorClassOf(`http_400 ${ENDPOINT}`)).toBe(REJECTED);
  });

  it.each([500, 501, 502, 503, 504, 550, 598, 599])("http_%i -> bank odrzucił…", (status) => {
    expect(errorClassOf(`http_${status} ${ENDPOINT}`)).toBe(REJECTED);
  });

  it("network_error -> brak połączenia z bankiem", () => {
    expect(errorClassOf(`network_error ${ENDPOINT}`)).toBe(NETWORK);
  });

  it.each([
    "body_read_failed",
    "invalid_json",
    "raw_payload_write_failed",
    "page_limit_exceeded",
    "unresolvable_account",
    "unexpected_error",
    "unknown_error",
  ])("%s -> nieznany błąd", (code) => {
    expect(errorClassOf(`${code} ${ENDPOINT}`)).toBe(UNKNOWN);
  });

  it.each([
    "http_401",
    "http_403",
    "http_404",
    "http_408",
    "http_399",
    "http_428",
    "http_430",
    "http_499",
    "http_600",
    "http_200",
    "http_300",
  ])("other http code %s -> nieznany błąd", (code) => {
    expect(errorClassOf(`${code} ${ENDPOINT}`)).toBe(UNKNOWN);
  });

  describe("near-misses are not the listed codes", () => {
    it.each([
      ["http_4290", "four digits starting 429"],
      ["http_0429", "leading zero"],
      ["http_4000", "four digits starting 400"],
      ["http_5000", "four digits starting 500"],
      ["http_40", "two digits"],
      ["http_429x", "suffix"],
      ["xhttp_429", "prefix"],
      ["HTTP_429", "upper case"],
      ["http-429", "hyphen"],
      ["http_", "no status"],
      ["network_errors", "suffixed network_error"],
      ["network", "truncated network_error"],
    ])("%s (%s) -> nieznany błąd", (code) => {
      expect(errorClassOf(`${code} ${ENDPOINT}`)).toBe(UNKNOWN);
    });
  });

  describe("a bare code with no endpoint is still classified by its code", () => {
    it.each([
      ["http_429", RATE],
      ["http_400", REJECTED],
      ["http_503", REJECTED],
      ["network_error", NETWORK],
      ["invalid_json", UNKNOWN],
      ["http_401", UNKNOWN],
    ])("%s -> %s", (code, expected) => {
      expect(errorClassOf(code)).toBe(expected);
    });
  });

  it("the endpoint is never read: an endpoint containing another code does not change the class", () => {
    expect(errorClassOf("invalid_json /http_429/network_error")).toBe(UNKNOWN);
    expect(errorClassOf("http_401 network_error")).toBe(UNKNOWN);
    expect(errorClassOf("network_error http_429")).toBe(NETWORK);
  });
});

// #196 (Codex A2-1) E3: "Map the code to a Polish label … („bank nie udostępnił żadnych kont”)."
describe("#196 E3 — no_accounts has its own Polish label", () => {
  const NO_ACCOUNTS = "bank nie udostępnił żadnych kont";

  it.each(["no_accounts accounts", "no_accounts", `no_accounts ${ENDPOINT}`])("%s -> bank nie udostępnił żadnych kont", (stored) => {
    expect(errorClassOf(stored)).toBe(NO_ACCOUNTS);
  });

  it.each(["no_accounts_x accounts", "no_account accounts", "NO_ACCOUNTS accounts", "xno_accounts accounts"])(
    "read as a whole code, never a prefix or a case variant: %s -> nieznany błąd",
    (stored) => {
      expect(errorClassOf(stored)).toBe(UNKNOWN);
    },
  );

  it("an endpoint that says no_accounts does not make another code no_accounts", () => {
    expect(errorClassOf("http_503 no_accounts")).toBe(REJECTED);
  });
});

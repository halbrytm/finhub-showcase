/**
 * AC43 — "IF the bank refuses the requested consent length, THEN the bootstrap
 * shall report the refusal and the value it requested, and shall not silently
 * retry at a different length."
 *
 * The refusal does not arrive as an HTTP error. On 2026-09-16 Orbita refused
 * a 180-day consent with `error=invalid_request` **on the redirect URL**, and
 * accepted 90 on an otherwise identical call (`docs/decisions.md`, "Advertised
 * consent validity is not a promise"; spec §7.0). So the first half of the
 * criterion is a property of the redirect parser, and the second half — "shall
 * not silently retry" — is a property of the script.
 *
 * This file proves the parser reports the refusal, and reads the script's
 * source for a second `/auth` call, a loop over consent lengths or a fallback
 * value. The behavioural proof of the no-retry half — one `POST /auth` and no
 * `POST /sessions` on a real refused run — is in `bootstrap-end-to-end.test.ts`.
 *
 * Every URL below is invented and points at `.invalid`.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { parseRedirectUrl } from "../../supabase/functions/_shared/eb/redirect.ts";

const SCRIPT_SOURCE = readFileSync(
  fileURLToPath(new URL("../../scripts/bootstrap-connection/index.ts", import.meta.url)),
  "utf8",
);

/**
 * The script's code with its comments removed. The comments say what the
 * author intended; only the code says what runs, and the word "retry" appears
 * in a comment promising not to.
 */
const SCRIPT_CODE = SCRIPT_SOURCE.replace(/\/\*[\s\S]*?\*\//g, "")
  .split("\n")
  .filter((line) => !line.trim().startsWith("//"))
  .join("\n");

describe("AC43 — a refusal on the redirect URL is reported as a refusal", () => {
  it("reports `error=invalid_request`, the exact value the bank sent", () => {
    const parsed = parseRedirectUrl(
      "https://localhost.invalid/finhub/callback?error=invalid_request&state=test-stan",
    );

    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.reason).toBe("bank_error");
    if (parsed.reason !== "bank_error") return;
    expect(parsed.error).toBe("invalid_request");
    expect(parsed.state).toBe("test-stan");
  });

  it("reports the refusal even when a `code` is present alongside the error", () => {
    // A redirect carrying both must never be read as a success: the refusal is
    // the more consequential of the two and the code would be exchanged for a
    // session that the owner never approved at the length that was asked for.
    const parsed = parseRedirectUrl(
      "https://localhost.invalid/finhub/callback?code=test-kod&error=invalid_request&state=test-stan",
    );

    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.reason).toBe("bank_error");
  });

  it("reports the refusal when the redirect carries no state at all", () => {
    const parsed = parseRedirectUrl(
      "https://localhost.invalid/finhub/callback?error=access_denied",
    );

    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.reason).toBe("bank_error");
    if (parsed.reason !== "bank_error") return;
    expect(parsed.error).toBe("access_denied");
    expect(parsed.state).toBeNull();
  });

  it.each([
    "invalid_request",
    "access_denied",
    "server_error",
    "temporarily_unavailable",
    "consent_invalid",
  ])("passes through `%s` verbatim rather than flattening every refusal into one word", (code) => {
    const parsed = parseRedirectUrl(
      `https://localhost.invalid/finhub/callback?error=${code}&state=test-stan`,
    );

    expect(parsed.ok).toBe(false);
    if (parsed.ok || parsed.reason !== "bank_error") throw new Error("expected a bank_error");
    expect(parsed.error).toBe(code);
  });

  it("reports a refusal that also carries the bank's description, without losing the code", () => {
    const parsed = parseRedirectUrl(
      "https://localhost.invalid/finhub/callback?error=invalid_request" +
        "&error_description=Requested%20consent%20validity%20exceeds%20the%20maximum&state=test-stan",
    );

    if (parsed.ok || parsed.reason !== "bank_error") throw new Error("expected a bank_error");
    expect(parsed.error).toBe("invalid_request");
  });
});

describe("AC43 — a redirect pasted by hand into a terminal", () => {
  it("accepts a URL with surrounding whitespace", () => {
    const parsed = parseRedirectUrl(
      "   https://localhost.invalid/finhub/callback?code=test-kod&state=test-stan  ",
    );

    if (!parsed.ok) throw new Error(`expected a code, got ${parsed.reason}`);
    expect(parsed.code).toBe("test-kod");
    expect(parsed.state).toBe("test-stan");
  });

  it("accepts a URL with a trailing newline", () => {
    const parsed = parseRedirectUrl(
      "https://localhost.invalid/finhub/callback?code=test-kod&state=test-stan\n",
    );

    if (!parsed.ok) throw new Error(`expected a code, got ${parsed.reason}`);
    expect(parsed.code).toBe("test-kod");
  });

  it("reassembles a URL broken by a terminal line wrap rather than truncating the code", () => {
    // A copy out of a wrapped terminal can carry newlines inside the URL. The
    // WHATWG URL parser strips ASCII tab and newline from its input, so the
    // code survives intact — which is the outcome that matters: a truncated
    // code would be exchanged and fail with an opaque error from the bank.
    const parsed = parseRedirectUrl(
      "https://localhost.invalid/finhub/callback?code=test-kod-bardzo\n-dlugi&state=test-stan",
    );

    if (!parsed.ok) throw new Error(`expected a code, got ${parsed.reason}`);
    expect(parsed.code).toBe("test-kod-bardzo-dlugi");
  });

  it("refuses something that is not a URL at all", () => {
    const parsed = parseRedirectUrl("tak, zalogowałem się");

    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.reason).toBe("not_a_url");
  });

  it("refuses a URL carrying neither a code nor an error", () => {
    const parsed = parseRedirectUrl("https://localhost.invalid/finhub/callback?state=test-stan");

    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.reason).toBe("missing_code");
    if (parsed.reason !== "missing_code") return;
    expect(parsed.state).toBe("test-stan");
  });

  it("reports a missing state as null rather than as an empty string", () => {
    const parsed = parseRedirectUrl("https://localhost.invalid/finhub/callback?code=test-kod");

    if (!parsed.ok) throw new Error(`expected a code, got ${parsed.reason}`);
    expect(parsed.state).toBeNull();
  });

  it("does not confuse an empty state with a missing one", () => {
    const parsed = parseRedirectUrl("https://localhost.invalid/finhub/callback?code=test-kod&state=");

    if (!parsed.ok) throw new Error(`expected a code, got ${parsed.reason}`);
    expect(parsed.state).toBe("");
  });

  it("LI-1: refuses a present-but-empty `code=`, preserving the state that was present", () => {
    // A pasted redirect carrying `code=` with the empty string as its value is
    // as unusable as one carrying no `code` at all: it must be refused locally,
    // not handed to the session endpoint.
    const parsed = parseRedirectUrl("https://localhost.invalid/finhub/callback?code=&state=test-stan");

    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.reason).toBe("missing_code");
    if (parsed.reason !== "missing_code") return;
    expect(parsed.state).toBe("test-stan");
  });

  it("LI-1: refuses a present-but-empty `code=` with no state, reporting state as null", () => {
    const parsed = parseRedirectUrl("https://localhost.invalid/finhub/callback?code=");

    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.reason).toBe("missing_code");
    if (parsed.reason !== "missing_code") return;
    expect(parsed.state).toBeNull();
  });

  it("LI-1: does not treat a non-empty whitespace code as equivalent to an empty one", () => {
    // `code=%20` is a single space, not the empty string. LI-1 governs only the
    // empty string exactly; a code that merely looks blank must still succeed.
    const parsed = parseRedirectUrl("https://localhost.invalid/finhub/callback?code=%20&state=test-stan");

    if (!parsed.ok) throw new Error(`expected a code, got ${parsed.reason}`);
    expect(parsed.code).toBe(" ");
  });

  it("LI-1: an `error` alongside an empty `code=` is still reported as the bank's refusal", () => {
    // Priority of `error` over `code` (D-E) must survive LI-1 unchanged: this
    // must resolve to `bank_error`, never to `missing_code`.
    const parsed = parseRedirectUrl(
      "https://localhost.invalid/finhub/callback?code=&error=invalid_request&state=test-stan",
    );

    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.reason).toBe("bank_error");
  });
});

describe("AC43 — the script has no second attempt at a different length", () => {
  it("calls POST /auth in exactly one place", () => {
    const authCalls = SCRIPT_CODE.match(/"\/auth"/g) ?? [];

    expect(authCalls).toHaveLength(1);
  });

  it("takes the requested length only from the per-bank table, never from an argument", () => {
    expect(SCRIPT_CODE).toMatch(/bankConfig\.requestedDays/);
    // A flag would be a way to retry at another length, which §7.2 forbids:
    // the value is not negotiable by trying.
    expect(SCRIPT_CODE).not.toMatch(/--days|--consent|requestedDays\s*=[^=]/);
  });

  it("names no consent length of its own — no fallback, no second value", () => {
    // 180 and 90 live in the per-bank table in _shared/eb/consent.ts. If either
    // number appears in the script, something in the I/O shell is deciding a
    // consent length, which is exactly what must not happen.
    expect(SCRIPT_CODE).not.toMatch(/\b180\b/);
    expect(SCRIPT_CODE).not.toMatch(/\b90\b/);
  });

  it("has no loop, no recursion and no retry around the authorisation call", () => {
    const authIndex = SCRIPT_CODE.indexOf('"/auth"');
    expect(authIndex).toBeGreaterThan(-1);
    const surrounding = SCRIPT_CODE.slice(Math.max(0, authIndex - 1500), authIndex + 1500);

    expect(surrounding).not.toMatch(/\bfor\s*\(|\bwhile\s*\(|\.forEach\(|\bretry\b/i);
    // `main()` calling itself again would be a retry by another name: the only
    // invocation is the one at the bottom of the file.
    expect(SCRIPT_CODE.match(/(?<!function )\bmain\(\)/g) ?? []).toHaveLength(1);
  });

  it("writes the consent expiry from the mapped GET response, never from the requested value", () => {
    // AC36's other half, read in the one place where both values are in scope:
    // `requestedValidUntil` must reach the POST /auth body and nothing else.
    const requestedUses = SCRIPT_CODE.match(/requestedValidUntil/g) ?? [];

    expect(requestedUses.length).toBeLessThanOrEqual(2); // the import and the one call
    expect(SCRIPT_CODE).toMatch(/consent_valid_until/);
    expect(SCRIPT_CODE).not.toMatch(/consent_valid_until[\s\S]{0,400}validUntil\b/);
  });
});

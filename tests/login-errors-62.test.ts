/** #62 AC1/AC3: GoTrue status/code mapping and account-neutral Polish messages. */
import { describe, expect, it } from "vitest";
const { signInErrorMessage } = await import(
  process.env.FINHUB_VERIFIER_SIGNIN_ERROR_COPY ?? "../supabase/functions/_shared/auth/signInError.ts"
);

const rate = "Zbyt wiele prób. Spróbuj ponownie za kilka minut.";
const outage = "Logowanie chwilowo nie działa. Spróbuj ponownie za chwilę.";
const wrongCredentials = "Nieprawidłowy e-mail lub hasło";
const wrongCode = "Nieprawidłowy kod";

describe("#62 AC1/AC3 — one pure mapping", () => {
  for (const error of [
    { status: 429 },
    { status: 400, code: "over_request_rate_limit" },
    { status: 400, code: "over_email_send_rate_limit" },
    { status: 400, code: "over_sms_send_rate_limit" },
    { status: 503, code: "over_request_rate_limit" },
  ]) it(`maps ${JSON.stringify(error)} to the exact rate-limit copy`, () => {
    expect(signInErrorMessage(error, wrongCredentials)).toBe(rate);
  });
  for (const status of [500, 503, 599, 0, undefined]) {
    it(`maps status ${String(status)} to the exact outage copy`, () => {
      expect(signInErrorMessage({ status }, wrongCredentials)).toBe(outage);
    });
  }
  for (const error of [{ status: 400, code: "invalid_credentials" }, { status: 422 }]) {
    it(`preserves the caller's wrong-credential/wrong-code fallback for ${JSON.stringify(error)}`, () => {
      expect(signInErrorMessage(error, wrongCredentials)).toBe(wrongCredentials);
      expect(signInErrorMessage(error, wrongCode)).toBe(wrongCode);
    });
  }
  it("neither new message reveals an account or e-mail", () => {
    for (const message of [rate, outage]) {
      expect(message).not.toMatch(/konto|e-mail|adres|istnieje|użytkownik/i);
      expect(message).not.toContain("invented@example.invalid");
    }
  });
});

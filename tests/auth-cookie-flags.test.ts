import { describe, expect, it } from "vitest";
import { sessionCookieOptions } from "../src/lib/supabase/cookie-options";

describe("auth session cookie protocol flags", () => {
  it("keeps HttpOnly on plain HTTP and does not force Secure", () => {
    expect(sessionCookieOptions(null, "http:")).toMatchObject({ httpOnly: true, secure: false });
    expect(sessionCookieOptions("http", "https:")).toMatchObject({ httpOnly: true, secure: false });
  });

  it("sets Secure for a forwarded HTTPS request, including a comma-separated proxy chain", () => {
    expect(sessionCookieOptions("https", "http:")).toMatchObject({ httpOnly: true, secure: true });
    expect(sessionCookieOptions(" https , http ", "http:")).toMatchObject({ httpOnly: true, secure: true });
    expect(sessionCookieOptions(null, "https:")).toMatchObject({ httpOnly: true, secure: true });
  });

  it("does not let a later untrusted proxy value override the first protocol", () => {
    expect(sessionCookieOptions("http,https", "https:")).toMatchObject({ httpOnly: true, secure: false });
    expect(sessionCookieOptions("HTTPS", "http:")).toMatchObject({ httpOnly: true, secure: false });
  });

  it("does not override the existing cookie name, lifetime, path or SameSite defaults", () => {
    expect(Object.keys(sessionCookieOptions("https", "http:")).sort()).toEqual(["httpOnly", "secure"]);
  });
});

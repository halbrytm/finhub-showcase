import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";

const auth = vi.hoisted(() => ({ signedIn: true, deleting: false, writeCookies: true }));

vi.mock("@supabase/ssr", () => ({
  createServerClient: (_url: string, _key: string, config: {
    cookieOptions: { httpOnly: boolean; secure: boolean };
    cookies: { setAll: (cookies: { name: string; value: string; options: Record<string, unknown> }[], headers: Record<string, string>) => void };
  }) => ({
    auth: {
      getClaims: async () => {
        // Model the cookie write caused by a successful token refresh. The
        // transport flags come from the production proxy's supplied options.
        if (auth.writeCookies) config.cookies.setAll([{
          name: "sb-invented-auth-token",
          value: auth.deleting ? "" : "invented-renewed-session",
          options: { ...config.cookieOptions, path: "/", sameSite: "lax", maxAge: auth.deleting ? 0 : 34_560_000 },
        }], { "Cache-Control": "private, no-store", "Expires": "Thu, 01 Jan 1970 00:00:00 GMT" });
        return { data: { claims: auth.signedIn ? { sub: "invented-member" } : null } };
      },
    },
  }),
}));

import { refreshSession } from "../src/lib/supabase/proxy";
import { config, proxy } from "../src/proxy";

beforeEach(() => {
  auth.signedIn = true;
  auth.deleting = false;
  auth.writeCookies = true;
  vi.stubEnv("SUPABASE_URL", "http://127.0.0.1:54321");
  vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "invented-local-publishable-key");
});

describe("auth refresh on a proxy redirect", () => {
  beforeEach(() => {
    process.env.SUPABASE_URL = "http://127.0.0.1:54321";
    process.env.SUPABASE_PUBLISHABLE_KEY = "invented-local-publishable-key";
  });

  it("carries a refreshed HTTPS session cookie, including Secure and HttpOnly", async () => {
    const request = new NextRequest("http://localhost:3100/transakcje", {
      headers: { "x-forwarded-proto": "https" },
    });
    const refreshed = await refreshSession(request);
    expect(refreshed.signedIn).toBe(true);
    const redirect = refreshed.redirectTo("/login", request);
    expect(new URL(redirect.headers.get("location")!).pathname).toBe("/login");
    const cookie = redirect.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/^sb-invented-auth-token=/);
    expect(cookie).toMatch(/(?:^|;)\s*HttpOnly(?:;|$)/i);
    expect(cookie).toMatch(/(?:^|;)\s*Secure(?:;|$)/i);
    expect(cookie).toMatch(/(?:^|;)\s*Path=\/(?:;|$)/i);
    expect(cookie).toMatch(/(?:^|;)\s*SameSite=lax(?:;|$)/i);
  });
});

const protectedPaths = ["/", "/transakcje", "/miesiac", "/wiecej", "/wiecej/kategorie",
  "/wiecej/sprzedawcy", "/wiecej/polaczenia", "/wiecej/gotowka", "/wiecej/aktualizacja-salda",
  "/transakcje/invented-id", "/transakcje/szukaj", "/login-lookalike", "/brak-dostepux"];

describe("Task 03 L3/L4: proxy refuses absent sessions before any page or action runs", () => {
  for (const path of protectedPaths) {
    it.each([
      { method: "GET", headers: {}, suffix: "", status: 307, kind: "document" },
      { method: "GET", headers: { "Next-Url": "/" }, suffix: "", status: 401, kind: "forged document" },
      { method: "GET", headers: { RSC: "1" }, suffix: "?_rsc", status: 307, kind: "raw RSC" },
      { method: "GET", headers: { RSC: "1", "Next-Url": "/" }, suffix: "?_rsc", status: 401, kind: "router RSC" },
      { method: "POST", headers: { "Next-Action": "invented-action", "Next-Url": "/login" }, suffix: "", status: 307, kind: "forged Server Action" },
      { method: "HEAD", headers: { "Next-Url": "/" }, suffix: "", status: 307, kind: "HEAD" },
    ])(`${path}: $kind cannot reach implementation`, async ({ method, headers, suffix, status }) => {
      auth.signedIn = false;
      auth.deleting = true;
      const request = new NextRequest(`https://invented.example${path}${suffix}`, { method, headers: headers as HeadersInit });
      const result = await proxy(request);
      expect(result.status).toBe(status);
      expect(result.headers.get("x-middleware-next")).toBeNull();
      expect(result.headers.get("x-middleware-rewrite")).toBeNull();
      expect(await result.text()).toBe("");
      expect(result.headers.get("cache-control")).toBe("private, no-store");
      expect(result.headers.get("set-cookie")).toMatch(/sb-invented-auth-token=;.*Max-Age=0/i);
      expect(result.headers.get("set-cookie")).toMatch(/HttpOnly/i);
      expect(result.headers.get("set-cookie")).toMatch(/Secure/i);
      expect(result.headers.get("expires")).toBe("Thu, 01 Jan 1970 00:00:00 GMT");
      expect(result.headers.get("location")).toBe(status === 307 ? "https://invented.example/login" : null);
    });
  }

  it.each(["/login", "/login/kod", "/login/wlacz-kod", "/brak-dostepu", "/brak-dostepu/wyloguj"])(
    "L3: public auth route %s stays reachable with or without a router header", async path => {
      auth.signedIn = false;
      for (const headers of [{}, { "Next-Url": "/wiecej" }]) {
        const result = await proxy(new NextRequest(`https://invented.example${path}`, { headers: headers as HeadersInit }));
        expect(result.headers.get("x-middleware-next")).toBe("1");
        expect(result.headers.get("location")).toBeNull();
        expect(result.headers.get("cache-control")).toBe("private, no-store");
      }
    });

  it.each(["", "/", "/login", "https://evil.example.invalid", " "])(
    "L4: attacker-controlled Next-Url value %j never grants access", async value => {
      auth.signedIn = false;
      const result = await proxy(new NextRequest("https://invented.example/transakcje", { headers: { "Next-Url": value } }));
      expect(result.status).toBe(401);
      expect(result.headers.get("x-middleware-next")).toBeNull();
      expect(await result.text()).toBe("");
    });

  it.each(protectedPaths)("L3: signed-in document, prefetch and POST to %s retain refreshed cookies", async path => {
    for (const method of ["GET", "POST"]) {
      for (const headers of [{}, { "Next-Url": "/", RSC: "1", "Next-Router-Prefetch": "1" }]) {
        const result = await proxy(new NextRequest(`https://invented.example${path}`, { method, headers: headers as HeadersInit }));
        expect(result.status).toBe(200);
        expect(result.headers.get("x-middleware-next")).toBe("1");
        expect(result.headers.get("location")).toBeNull();
        expect(result.headers.get("cache-control")).toBe("private, no-store");
        expect(result.headers.get("set-cookie")).toContain("invented-renewed-session");
      }
    }
  });

  it("L3: real Next matcher excludes ingest and includes adjacent application routes", () => {
    for (const url of ["/ingest", "/ingest/", "/ingest/e/", "/ingest/static/invented.js"])
      expect(unstable_doesMiddlewareMatch({ config, url })).toBe(false);
    for (const url of [...protectedPaths, "/ingestion", "/ingest-other"])
      expect(unstable_doesMiddlewareMatch({ config, url })).toBe(true);
  });

  it("L3: no-store also covers requests that neither refresh nor clear a cookie", async () => {
    auth.writeCookies = false;
    for (const signedIn of [false, true]) {
      auth.signedIn = signedIn;
      for (const path of ["/login", "/brak-dostepu", "/transakcje"]) {
        for (const headers of [{}, { "Next-Url": "/" }]) {
          const result = await proxy(new NextRequest(`https://invented.example${path}`, { headers: headers as HeadersInit }));
          expect(result.headers.get("cache-control")).toBe("private, no-store");
          expect(result.headers.get("set-cookie")).toBeNull();
        }
      }
    }
  });
});

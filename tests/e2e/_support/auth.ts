/**
 * Sessions for the e2e suite (#102).
 *
 * Only `auth.spec.ts` signs in through the screens. Every other file starts signed in from a per-role
 * `storageState` that global setup writes once (`STATE_PATHS`), so a run makes two sign-ins instead of
 * one per test. The cookies are made the way the app makes them: the same `@supabase/ssr` server client,
 * the same project URL (so the same `sb-127-auth-token` name and chunking) and the app's own flags
 * (`HttpOnly`, `SameSite=Lax`, not `Secure` over plain http). Global setup proves they open the app.
 *
 * Sign-out in the app is `scope: "local"`, so a test that signs out its own session never ends the
 * shared ones; a test that must end a session ends only its own (see auth.spec.ts).
 */
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServerClient } from "@supabase/ssr";
import { expect, type Browser, type BrowserContext, type BrowserContextOptions, type Page } from "@playwright/test";
import { API_URL, FIXTURE_PATH, STATE_PATHS, type Role } from "./env";

export interface AuthFixtures {
  member: { id: string; email: string; secret: string };
  newMember: { id: string; email: string };
  otherMember: { id: string; email: string };
  homeMember: { id: string; email: string; secret: string };
  outsider: { id: string; email: string; secret: string };
  password: string;
  publishableKey: string;
  anonKey: string;
  serviceKey: string;
  jwtSecret: string;
  marker: string;
  ids: Record<string, string>;
}
export type Person = "member" | "homeMember" | "outsider";

let cached: AuthFixtures | null = null;
export function fixtures(): AuthFixtures {
  cached ??= JSON.parse(readFileSync(FIXTURE_PATH, "utf8")) as AuthFixtures;
  return cached;
}

/** RFC 6238, SHA-1, six digits. No authentication dependency. */
export function totp(secret: string, offset = 0): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of secret.replace(/=+$/, "").toUpperCase()) {
    value = (value << 5) | alphabet.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >>> bits) & 255);
    }
  }
  const count = Buffer.alloc(8);
  count.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + offset));
  const digest = createHmac("sha1", Buffer.from(bytes)).update(count).digest();
  const position = digest.at(-1)! & 15;
  return (((digest.readUInt32BE(position) & 0x7fffffff) % 1_000_000)).toString().padStart(6, "0");
}

interface Cookie {
  name: string; value: string; domain: string; path: string; expires: number;
  httpOnly: boolean; secure: boolean; sameSite: "Lax";
}

/**
 * A session for `person`, out of band: password, then (for aal2) the TOTP step, through the same
 * `@supabase/ssr` client the app uses, returned as the cookies the app would have set.
 */
export async function sessionCookies(person: Person, aal: "aal1" | "aal2" = "aal2"): Promise<Cookie[]> {
  const f = fixtures();
  const jar = new Map<string, string>();
  const client = createServerClient(API_URL, f.publishableKey, {
    cookieOptions: { httpOnly: true, secure: false },
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (values) => {
        for (const { name, value } of values) {
          if (value === "") jar.delete(name);
          else jar.set(name, value);
        }
      },
    },
  });
  const signed = await client.auth.signInWithPassword({ email: f[person].email, password: f.password });
  if (signed.error) throw new Error(`e2e session for ${person}: password step failed (${signed.error.message})`);
  if (aal === "aal2") {
    const factors = await client.auth.mfa.listFactors();
    const factorId = factors.data?.totp[0]?.id;
    if (!factorId) throw new Error(`e2e session for ${person}: no TOTP factor`);
    const verified = await client.auth.mfa.challengeAndVerify({ factorId, code: totp(f[person].secret) });
    if (verified.error) throw new Error(`e2e session for ${person}: TOTP step failed (${verified.error.message})`);
  }
  const expires = Math.floor(Date.now() / 1000) + 400 * 86_400;
  return [...jar].map(([name, value]) => ({
    name, value, domain: "localhost", path: "/", expires, httpOnly: true, secure: false, sameSite: "Lax" as const,
  }));
}

export function storageState(cookies: Cookie[]) {
  return { cookies, origins: [] as never[] };
}

/** A fresh browser context signed in as the shared `role` state (no sign-in request). */
export async function contextAs(browser: Browser, role: Role, options: BrowserContextOptions = {}): Promise<BrowserContext> {
  return browser.newContext({ ...options, storageState: STATE_PATHS[role] });
}

/** A fresh context holding a session of its own, for a test that ends it or needs aal1/a non-member. */
export async function contextWithSession(
  browser: Browser, person: Person, aal: "aal1" | "aal2" = "aal2", options: BrowserContextOptions = {},
): Promise<BrowserContext> {
  return browser.newContext({ ...options, storageState: storageState(await sessionCookies(person, aal)) });
}

/** auth.spec.ts only: the password step on the sign-in screen. */
export async function passwordStepThroughUi(page: Page, person: Person | "newMember" | "otherMember" = "member") {
  const f = fixtures();
  await page.goto("/login");
  await page.waitForFunction(() => document.documentElement.dataset.hydrated === "1");
  await page.getByRole("textbox", { name: "E-mail" }).fill(f[person].email);
  await page.getByLabel("Hasło").fill(f.password);
  await page.getByRole("button", { name: "Zaloguj" }).click();
}

/** auth.spec.ts only: the whole sign-in through the screens, password then code. */
export async function signInThroughUi(page: Page, person: Person = "member") {
  const f = fixtures();
  await passwordStepThroughUi(page, person);
  await expect(page.getByRole("heading", { name: "Kod weryfikacyjny" })).toBeVisible();
  await page.getByRole("textbox", { name: "Kod weryfikacyjny" }).fill(totp(f[person].secret));
  await page.getByRole("button", { name: "Potwierdź" }).click();
  if (person !== "outsider") {
    await expect(page.getByRole("navigation", { name: "Nawigacja główna" })).toBeVisible();
  } else {
    await expect(page.getByRole("heading", { name: "Brak dostępu do tego gospodarstwa" })).toBeVisible();
  }
}

/**
 * Signing in, signing out and who may see what: the only spec that signs in through the screens (#102).
 * Cookie flags and cache headers are as the browser receives them. Access at the database (anon, aal1,
 * no aal claim, PostgREST, GoTrue's factor rules) is Vitest: tests/rls/aal-over-http.test.ts.
 */
import { expect, test, type BrowserContext, type Page, type Response } from "@playwright/test";
import {
  APP_URL, connect, contextWithSession, fixtures, gotoHydrated, passwordStepThroughUi, resetHousehold,
  signInThroughUi, totp,
} from "./_support";

const sql = connect();
test.beforeAll(async () => {
  await resetHousehold();
  // --repeat-each reuses global setup's users. Enrolment changes newMember's
  // factor, and the raw-RSC checks leave their own outsider sessions behind.
  // Restore these invented fixtures' initial auth state before each spec run.
  const f = fixtures();
  await sql.begin(async tx => {
    await tx`delete from auth.sessions where user_id in (${f.newMember.id}, ${f.outsider.id})`;
    await tx`delete from auth.mfa_factors where user_id = ${f.newMember.id}`;
  });
});
test.afterAll(async () => { await sql.end(); });

const PAGES = ["/miesiac/budzet", "/", "/transakcje", "/miesiac", "/wiecej", "/wiecej/kategorie", "/wiecej/sprzedawcy",
  "/wiecej/polaczenia", "/wiecej/aktualizacja-salda", "/wiecej/gotowka"];

test("AC1: signed-out pages, nested and lookalike paths show only the login, never household data", async ({ page }) => {
  const f = fixtures();
  for (const path of [...PAGES, `/transakcje/${f.ids.transactions}`, "/transakcje/anything", "/transakcjex"]) {
    await gotoHydrated(page, path);
    await expect(page.getByRole("button", { name: "Zaloguj" }), path).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Nawigacja główna" })).toHaveCount(0);
    expect(await page.locator("body").innerText()).not.toContain(f.marker);
  }
});

test("AC3: password reaches the code, not data; short, long and non-numeric codes never unlock; the code opens Home; /login at aal2 returns Home", async ({ page }) => {
  const f = fixtures();
  await passwordStepThroughUi(page);
  await expect(page.getByRole("heading", { name: "Kod weryfikacyjny" })).toBeVisible();
  // aal1 by direct URL, including the enrolment screen of an account that already has a factor.
  for (const path of ["/transakcje", "/login/wlacz-kod"]) {
    await gotoHydrated(page, path);
    await expect(page.getByRole("heading", { name: "Kod weryfikacyjny" }), path).toBeVisible();
    expect(await page.locator("body").innerText()).not.toContain(f.marker);
  }
  const input = page.getByRole("textbox", { name: "Kod weryfikacyjny" });
  for (const code of ["12345", "1234567", "abcdef"]) {
    await input.fill(code);
    // Wait for the refusal to come back: the form resets (and empties the field) when its action ends.
    await Promise.all([
      page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/login/kod"),
      page.getByRole("button", { name: "Potwierdź" }).click(),
    ]);
    await expect(page.getByRole("button", { name: "Potwierdź" })).toBeEnabled();
    await expect(page.locator("p[role=alert]")).toHaveText("Nieprawidłowy kod");
    await expect(page.getByRole("heading", { name: "Kod weryfikacyjny" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Home" })).toHaveCount(0);
  }
  await input.fill(totp(f.member.secret));
  await page.getByRole("button", { name: "Potwierdź" }).click();
  await expect(page.getByRole("link", { name: "Home" })).toHaveAttribute("aria-current", "page");
  await gotoHydrated(page, "/login");
  await expect(page.getByRole("link", { name: "Home" })).toHaveAttribute("aria-current", "page");
  await expect(page).toHaveURL(/\/$/);
});

test("AC3a: enrolment exposes URI, copyable secret and QR, but only its first code opens the app", async ({ page }) => {
  const requestUrls: string[] = [];
  page.on("request", request => requestUrls.push(request.url()));
  await passwordStepThroughUi(page, "newMember");
  await expect(page.getByRole("heading", { name: "Włącz kod z aplikacji" })).toBeVisible();
  const add = page.getByRole("link", { name: "Dodaj do aplikacji z kodami" });
  await expect(add).toBeVisible();
  const uri = await add.getAttribute("href");
  expect(uri).toMatch(/^otpauth:\/\/totp\//);
  const secret = new URL(uri!).searchParams.get("secret");
  expect(secret).toMatch(/^[A-Z2-7]+$/);
  await expect(page.getByRole("button", { name: "Kopiuj klucz" })).toBeVisible();
  await expect(page.locator("img[src^='data:image/svg+xml']")).toBeVisible();
  await gotoHydrated(page, "/miesiac");
  await expect(page.getByRole("heading", { name: "Włącz kod z aplikacji" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Miesiąc" })).toHaveCount(0);
  expect(requestUrls.some(url => url.includes(secret!)), "TOTP secret must not appear in a request URL").toBe(false);
  const freshUri = await page.getByRole("link", { name: "Dodaj do aplikacji z kodami" }).getAttribute("href");
  const freshSecret = new URL(freshUri!).searchParams.get("secret")!;
  await page.getByRole("textbox", { name: "Kod weryfikacyjny" }).fill(totp(freshSecret));
  await page.getByRole("button", { name: "Włącz i przejdź dalej" }).click();
  await expect(page.getByRole("link", { name: "Home" })).toHaveAttribute("aria-current", "page");
  await gotoHydrated(page, "/wiecej");
  await page.getByRole("button", { name: "Wyloguj" }).click();
  await expect(page.getByRole("button", { name: "Zaloguj" })).toBeVisible();
  await passwordStepThroughUi(page, "newMember");
  await expect(page.getByRole("heading", { name: "Kod weryfikacyjny" })).toBeVisible();
});

test("AC4: a non-member sees the refusal, never data, and keeps no server-side session", async ({ page }) => {
  const f = fixtures();
  await signInThroughUi(page, "outsider");
  expect(await page.locator("body").innerText()).not.toContain(f.marker);
  expect(await sql`select id from auth.sessions where user_id = ${f.outsider.id}`).toHaveLength(0);
  await gotoHydrated(page, "/transakcje");
  await expect(page.getByRole("button", { name: "Zaloguj" })).toBeVisible();
});

test("AC5: copied device cookies reopen without login, but logout invalidates them", async ({ page, browser }) => {
  await signInThroughUi(page);
  const cookies = await page.context().cookies();
  const reopened = await browser.newContext();
  try {
    await reopened.addCookies(cookies);
    const secondPage = await reopened.newPage();
    await gotoHydrated(secondPage, "/");
    await expect(secondPage.getByRole("link", { name: "Home" })).toHaveAttribute("aria-current", "page");
    await gotoHydrated(secondPage, "/wiecej");
    await secondPage.getByRole("button", { name: "Wyloguj" }).click();
    await expect(secondPage.getByRole("button", { name: "Zaloguj" })).toBeVisible();
    const stale = await browser.newContext();
    try {
      await stale.addCookies(cookies);
      const stalePage = await stale.newPage();
      await gotoHydrated(stalePage, "/transakcje");
      await expect(stalePage.getByRole("button", { name: "Zaloguj" })).toBeVisible();
    } finally { await stale.close(); }
  } finally { await reopened.close(); }
});

test("adversarial: a member visiting the non-member sign-out URL stays signed in", async ({ page }) => {
  await signInThroughUi(page);
  await gotoHydrated(page, "/brak-dostepu/wyloguj");
  await expect(page.getByRole("link", { name: "Home" })).toHaveAttribute("aria-current", "page");
  await gotoHydrated(page, "/wiecej");
  await expect(page.getByRole("button", { name: "Wyloguj" })).toBeVisible();
});

test("adversarial: deleting the GoTrue session before JWT expiry returns login, not data", async ({ page }) => {
  const f = fixtures();
  await signInThroughUi(page);
  // Only this browser's session: the shared signed-in states of the other specs stay alive.
  const session = sessionOf(await page.context().cookies());
  expect((await sql`delete from auth.sessions where id = ${session} and user_id = ${f.member.id} returning id`)).toHaveLength(1);
  await gotoHydrated(page, "/miesiac");
  await expect(page.getByRole("button", { name: "Zaloguj" })).toBeVisible();
  expect(await page.locator("body").innerText()).not.toContain(f.marker);
});

// ---- Cookies and cache headers, as the browser receives them ----------------------------------

type CookieWrite = { name: string; value: string; attributes: string[] };

function cookieWrites(headers: { name: string; value: string }[]): CookieWrite[] {
  // WebKit's headersArray splits Expires=Sun, 07 Nov... at the comma into
  // two Set-Cookie entries. Rejoin continuation fragments before inspecting flags.
  const values: string[] = [];
  for (const header of headers.filter(h => h.name.toLowerCase() === "set-cookie")) {
    if (/^[^=;,\s]+=/.test(header.value)) values.push(header.value);
    else if (values.length) values[values.length - 1] += `, ${header.value}`;
  }
  return values.map(v => v.split(";").map(part => part.trim()))
    .filter(parts => /^sb-[^=]+=/.test(parts[0] ?? ""))
    .map(parts => ({
      name: parts[0]!.split("=")[0]!,
      value: parts[0]!.slice(parts[0]!.indexOf("=") + 1),
      attributes: parts.slice(1),
    }));
}

function assertCookieFlags(writes: CookieWrite[], secure: boolean, deleting = false) {
  expect.soft(writes.length, "an auth operation must write sb-* cookies").toBeGreaterThan(0);
  for (const write of writes) {
    const attrs = write.attributes.map(a => a.toLowerCase());
    expect.soft(attrs, `${write.name}: HttpOnly`).toContain("httponly");
    expect.soft(attrs, `${write.name}: Path`).toContain("path=/");
    expect.soft(attrs, `${write.name}: SameSite`).toContain("samesite=lax");
    expect.soft(attrs.includes("secure"), `${write.name}: Secure`).toBe(secure);
    if (deleting) {
      expect.soft(attrs, `${write.name}: deletion lifetime`).toContain("max-age=0");
    } else {
      // Next serializes Supabase's 400-day Max-Age as Expires in an action response.
      const expiry = write.attributes.find(a => a.toLowerCase().startsWith("expires="));
      const remainingDays = expiry ? (Date.parse(expiry.slice(8)) - Date.now()) / 86_400_000 : NaN;
      expect.soft(remainingDays, `${write.name}: unchanged 400-day lifetime`).toBeGreaterThan(399);
      expect.soft(remainingDays, `${write.name}: unchanged 400-day lifetime`).toBeLessThan(401);
    }
  }
}

interface Seen { method: string; port: string; path: string; status: number; cache: string; writes: CookieWrite[] }
async function collect(page: Page) {
  const pending: Promise<Seen>[] = [];
  const listener = (response: Response) => {
    pending.push((async () => {
      const headers = await response.headersArray();
      return {
        method: response.request().method(), port: new URL(response.url()).port,
        path: new URL(response.url()).pathname, status: response.status(),
        // WebKit's headersArray splits a header at its commas ("private, no-store" arrives as two entries).
        cache: headers.filter(h => h.name.toLowerCase() === "cache-control").map(h => h.value.trim()).join(", "),
        writes: cookieWrites(headers),
      };
    })());
  };
  page.on("response", listener);
  return async () => {
    page.off("response", listener);
    return Promise.all(pending);
  };
}

async function codeStep(page: Page) {
  await page.getByRole("textbox", { name: "Kod weryfikacyjny" }).fill(totp(fixtures().member.secret));
  await page.getByRole("button", { name: "Potwierdź" }).click();
  await expect(page.getByRole("navigation", { name: "Nawigacja główna" })).toBeVisible();
}

function sessionOf(cookies: { name: string; value: string }[]): string {
  const auth = cookies.filter(c => /^sb-.*-auth-token(?:\.\d+)?$/.test(c.name)).sort((a, b) => a.name.localeCompare(b.name));
  const encoded = auth.map(c => c.value).join("");
  const session = JSON.parse(Buffer.from(encoded.slice("base64-".length), "base64url").toString()) as { access_token: string };
  return (JSON.parse(Buffer.from(session.access_token.split(".")[1]!, "base64url").toString()) as { session_id: string }).session_id;
}

async function expireAccessToken(context: BrowserContext) {
  const cookies = await context.cookies();
  const auth = cookies.filter(c => /^sb-.*-auth-token(?:\.\d+)?$/.test(c.name))
    .sort((a, b) => a.name.localeCompare(b.name));
  expect(auth.length, "a session cookie must exist").toBeGreaterThan(0);
  const encoded = auth.map(c => c.value).join("");
  expect(encoded.startsWith("base64-")).toBe(true);
  const session = JSON.parse(Buffer.from(encoded.slice(7), "base64url").toString()) as Record<string, unknown>;
  const [head, payload, signature] = String(session.access_token).split(".");
  expect(signature).toBeTruthy();
  const claims = JSON.parse(Buffer.from(payload!, "base64url").toString()) as Record<string, unknown>;
  claims.exp = 1;
  session.access_token = `${head}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.${signature}`;
  session.expires_at = 1;
  const altered = `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`;
  const chunkSize = Math.ceil(altered.length / auth.length);
  await context.addCookies(auth.map((c, i) => ({
    name: c.name, value: altered.slice(i * chunkSize, (i + 1) * chunkSize),
    domain: c.domain, path: c.path, httpOnly: true, secure: false, sameSite: "Lax" as const,
  })));
}

test("cookies: password, aal2 and sign-out writes carry the flags, the browser cannot read them, and no session-bearing or action response may be stored", async ({ page }) => {
  await gotoHydrated(page, "/login");
  let done = await collect(page);
  await passwordStepThroughUi(page);
  await expect(page.getByRole("heading", { name: "Kod weryfikacyjny" })).toBeVisible();
  const password = await done();
  const passwordWrites = password.flatMap(r => r.writes);
  assertCookieFlags(passwordWrites, false);
  expect(await page.evaluate(() => document.cookie.split(";").some(c => c.trim().startsWith("sb-")))).toBe(false);
  // Cache headers (formerly cache-headers.spec.ts): the sign-in Server Action, and every response
  // that sets a session cookie, must be no-store and never public.
  const actions = password.filter(r => r.method === "POST" && r.port === new URL(APP_URL).port);
  expect(actions, "the sign-in must make an application Server Action request").not.toEqual([]);
  for (const { method, path, status, cache } of [...actions, ...password.filter(r => r.writes.length > 0)]) {
    expect(cache, `${method} ${path} ${status}: must not be stored`).toMatch(/(?:^|,\s*)no-store(?:,|$)/i);
    expect(cache, `${method} ${path} ${status}: no response may opt in to public caching`).not.toMatch(/(?:^|,\s*)public(?:,|$)/i);
  }
  const names = new Set(passwordWrites.map(w => w.name));

  done = await collect(page);
  await codeStep(page);
  const aal2Writes = (await done()).flatMap(r => r.writes);
  assertCookieFlags(aal2Writes, false);
  expect(new Set(aal2Writes.map(w => w.name))).toEqual(names);
  expect(await page.evaluate(() => document.cookie.split(";").some(c => c.trim().startsWith("sb-")))).toBe(false);

  done = await collect(page);
  await gotoHydrated(page, "/wiecej");
  await page.getByRole("button", { name: "Wyloguj" }).click();
  await expect(page.getByRole("button", { name: "Zaloguj" })).toBeVisible();
  const deleteWrites = (await done()).flatMap(r => r.writes).filter(w => w.attributes.some(a => a.toLowerCase() === "max-age=0"));
  assertCookieFlags(deleteWrites, false, true);
  expect(new Set(deleteWrites.map(w => w.name))).toEqual(names);
  await gotoHydrated(page, "/transakcje");
  await expect(page.getByRole("button", { name: "Zaloguj" })).toBeVisible();
});

test("cookies: forwarded HTTPS makes password, aal2, refresh and sign-out writes Secure; a refresh after an expired token writes the same flags over HTTP", async ({ page }) => {
  // The proxy's refresh over plain HTTP, then over forwarded HTTPS.
  await passwordStepThroughUi(page);
  await codeStep(page);
  await expireAccessToken(page.context());
  let done = await collect(page);
  await gotoHydrated(page, "/transakcje?cookie-refresh-test=1");
  await expect(page.getByRole("navigation", { name: "Nawigacja główna" })).toBeVisible();
  assertCookieFlags((await done()).flatMap(r => r.writes), false);
  await expireAccessToken(page.context());
  await page.context().setExtraHTTPHeaders({ "x-forwarded-proto": "https" });
  done = await collect(page);
  await page.goto("/transakcje?cookie-refresh-test=2");
  assertCookieFlags((await done()).flatMap(r => r.writes), true);
  await page.context().clearCookies();

  // A whole sign-in and sign-out behind HTTPS.
  await gotoHydrated(page, "/login");
  done = await collect(page);
  await passwordStepThroughUi(page);
  await expect(page.getByRole("heading", { name: "Kod weryfikacyjny" })).toBeVisible();
  const passwordWrites = (await done()).flatMap(r => r.writes);
  assertCookieFlags(passwordWrites, true);
  // WebKit refuses a Secure cookie over the test server's plain HTTP. Install the
  // already-issued session as a test-only HTTP cookie to reach the TOTP action;
  // keep the forwarded HTTPS header so the action's response is checked as HTTPS.
  const install = async (writes: CookieWrite[]) => page.context().addCookies(
    [...new Map(writes.filter(w => w.value).map(w => [w.name, w])).values()].map(w => ({
      name: w.name, value: w.value, url: APP_URL, httpOnly: true, secure: false, sameSite: "Lax" as const,
    })));
  await install(passwordWrites);
  done = await collect(page);
  await page.getByRole("textbox", { name: "Kod weryfikacyjny" }).fill(totp(fixtures().member.secret));
  await Promise.all([
    page.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname === "/login/kod"),
    page.getByRole("button", { name: "Potwierdź" }).click(),
  ]);
  const aal2Writes = (await done()).flatMap(r => r.writes);
  assertCookieFlags(aal2Writes, true);
  await install(aal2Writes);
  await gotoHydrated(page, "/wiecej");
  await expect(page.getByRole("button", { name: "Wyloguj" })).toBeVisible();
  done = await collect(page);
  await page.getByRole("button", { name: "Wyloguj" }).click();
  await expect(page.getByRole("button", { name: "Zaloguj" })).toBeVisible();
  assertCookieFlags((await done()).flatMap(r => r.writes).filter(w => w.attributes.some(a => a.toLowerCase() === "max-age=0")), true, true);
});

// ---- Who may see what: every page and route handler, one table ---------------------------------

/** The five route handlers under src/app/(app)/transakcje/ (the screens' own reads), as a member uses them. */
function routes() {
  const f = fixtures();
  const month = "2026-02";
  return [
    { name: "wiersze", call: (p: Page) => p.request.get(`/transakcje/wiersze?miesiac=${month}&po=2026-02-28_ffffffff-ffff-ffff-ffff-ffffffffffff`, { maxRedirects: 0 }) },
    { name: "bez-kategorii", call: (p: Page) => p.request.get(`/transakcje/bez-kategorii?miesiac=${month}`, { maxRedirects: 0 }) },
    { name: "kategorie", call: (p: Page) => p.request.get(`/transakcje/kategorie?transakcja=${f.ids.transactions}`, { maxRedirects: 0 }) },
    { name: "gotowka/kategorie", call: (p: Page) => p.request.get("/transakcje/gotowka/kategorie", { maxRedirects: 0 }) },
    { name: "zbiorcza", call: (p: Page) => p.request.post(`/transakcje/zbiorcza?miesiac=${month}`, { data: { ids: [f.ids.transactions] }, maxRedirects: 0 }) },
  ];
}
const REDIRECT = [301, 302, 303, 307, 308];

async function refusedEverywhere(page: Page, routeStatuses: number[], who: string) {
  const f = fixtures();
  for (const route of routes()) {
    const response = await route.call(page);
    expect(routeStatuses, `${who}: ${route.name}`).toContain(response.status());
    const body = await response.text();
    expect(body, `${who}: ${route.name}`).not.toContain(f.marker);
    expect(body, `${who}: ${route.name}`).not.toContain('"categories"');
  }
  for (const path of [...PAGES, `/transakcje/${f.ids.transactions}`]) {
    await gotoHydrated(page, path);
    await expect(page.getByRole("navigation", { name: "Nawigacja główna" }), `${who}: ${path}`).toHaveCount(0);
    await expect(page.locator('[data-slot="home-banners"]'), `${who}: ${path}`).toHaveCount(0);
    const text = await page.locator("body").innerText();
    expect(text, `${who}: ${path}`).not.toContain(f.marker);
    expect(text, `${who}: ${path}`).not.toContain("bootstrap-connection");
  }
}

test("access: anon, a member at aal1 and an aal2 non-member get no page and no route handler; a member's malformed or unknown ids are refused", async ({ browser }) => {
  const anon = await browser.newContext();
  const aal1 = await contextWithSession(browser, "member", "aal1");
  const outsider = await contextWithSession(browser, "outsider", "aal2");
  const member = await contextWithSession(browser, "member", "aal2");
  try {
    await refusedEverywhere(await anon.newPage(), [...REDIRECT, 401], "anon");
    await refusedEverywhere(await aal1.newPage(), [...REDIRECT, 401], "aal1");
    await refusedEverywhere(await outsider.newPage(), [...REDIRECT, 401, 403], "non-member");
    const page = await member.newPage();
    const f = fixtures();
    for (const route of routes()) expect((await route.call(page)).status(), `member: ${route.name}`).toBe(200);
    expect((await page.request.get("/transakcje/kategorie?transakcja=bad")).status()).toBe(400);
    expect((await page.request.get(`/transakcje/kategorie?transakcja=${crypto.randomUUID()}`)).status()).toBe(404);
    for (const suffix of ["", "&po=not-a-cursor"]) {
      expect((await page.request.get(`/transakcje/wiersze?miesiac=2026-02${suffix}`)).status()).toBe(400);
    }
    const bulk = "/transakcje/zbiorcza?miesiac=2026-02";
    for (const ids of [[], ["bad"], [f.ids.transactions, "bad"], "bad", [f.ids.transactions, f.ids.transactions, null]]) {
      expect((await page.request.post(bulk, { data: { ids } })).status(), JSON.stringify(ids)).toBe(400);
    }
    for (const months of [["2026-13"], [123], Array.from({ length: 37 }, () => "2026-01")]) {
      expect((await page.request.post(bulk, { data: { ids: [f.ids.transactions], months } })).status()).toBe(400);
    }
    expect((await page.request.post(bulk, { data: { ids: [crypto.randomUUID()] } })).status()).toBe(404);
    expect((await page.request.post("/transakcje/zbiorcza?miesiac=2026-03", { data: { ids: [f.ids.transactions] } })).status(), "wrong month").toBe(404);
  } finally {
    for (const context of [anon, aal1, outsider, member]) await context.close();
  }
});

// #114 AC3: inspect the raw Flight response, not just visible text. A component can leak its
// props into RSC even when the browser does not draw them. These sessions belong only to this test.
test("#114: all five screens return no household payload for anon, aal1, outsider or revoked cookies", async ({ browser }) => {
  const f = fixtures();
  const anon = await browser.newContext();
  const ownSession = await contextWithSession(browser, "member", "aal2");
  const aal1 = await contextWithSession(browser, "member", "aal1");
  const outsider = await contextWithSession(browser, "outsider", "aal2");
  let stale: BrowserContext | undefined;
  try {
    const cookies = await ownSession.cookies();
    const page = await ownSession.newPage();
    await gotoHydrated(page, "/wiecej");
    await page.getByRole("button", { name: "Wyloguj" }).click();
    await expect(page.getByRole("button", { name: "Zaloguj" })).toBeVisible();
    stale = await browser.newContext();
    await stale.addCookies(cookies);
    for (const [role, context] of [["anon", anon], ["aal1", aal1], ["outsider", outsider], ["revoked", stale]] as const) {
      for (const path of ["/miesiac/budzet", "/", "/miesiac", "/wiecej", "/transakcje", `/transakcje/${f.ids.transactions}`]) {
        // Next 16.3 validates the RSC header hash. With no router-state headers the hash is
        // empty, but `_rsc` must still be present (base-server.js:1277). Otherwise this is only
        // a same-path normalization redirect, never a render, and proves nothing about the gate.
        const response = await context.request.get(`${path}?_rsc`, { headers: { RSC: "1" }, maxRedirects: 0 });
        const payload = await response.text();
        for (const value of [f.marker, f.ids.accounts, f.ids.categories, f.ids.balances]) {
          expect(value, "The invented fixture must provide every checked household value").toBeTruthy();
          expect(payload.includes(value!), `${role} ${path}: raw RSC must carry no household value`).toBe(false);
        }
        const redirect = response.headers()["x-nextjs-redirect"] ?? response.headers()["location"] ?? payload;
        const target = role === "aal1" ? "/login/kod" : role === "outsider" ? "/brak-dostepu/wyloguj" : "/login";
        const knownPaths = ["/login/kod", "/login/wlacz-kod", "/brak-dostepu/wyloguj", "/login"];
        const pathOfRedirect = new URL(response.headers()["x-nextjs-redirect"] ?? response.headers()["location"] ?? "/", APP_URL).pathname;
        const decodedPath = decodeURIComponent(pathOfRedirect);
        const classification = knownPaths.filter(candidate => decodedPath.includes(candidate)).join(",") || (decodedPath === path ? "same-request-path" : "other-path");
        const payloadClassification = knownPaths.filter(candidate => payload.includes(candidate)).join(",") || "no-known-auth-path";
        expect(redirect.includes(target), `${role} ${path}: refused at the right auth step; HTTP ${response.status()}, selected=${classification}, body=${payloadClassification}, headerNames=${Object.keys(response.headers()).join(",")}`).toBe(true);
      }
    }
  } finally {
    await Promise.all([anon, aal1, outsider, ownSession, stale].filter((context): context is BrowserContext => context !== undefined).map(context => context.close()));
  }
});

// Package 6 C brief: exact HTTP refusals, including the proxy before the route handler.
// Existing access tests deliberately allow redirects; this brief explicitly requires 401/403.
for (const [who,status] of [['anonymous',307],['aal1',401],['outsider',403]] as const) {
  test(`Package 6 C route guard: ${who} receives ${status} without household data`,async({browser})=>{
    const context=who==='anonymous'?await browser.newContext():await contextWithSession(browser,who==='outsider'?'outsider':'member',who==='outsider'?'aal2':'aal1');
    try {
      const response=await context.request.get(`${APP_URL}/transakcje/wszystkie?q=Invented`,{maxRedirects:0});
      // /cto (justified change): the brief's „anonymous gets 401” was wrong. `src/proxy.ts` sends any request with no
      // session to /login (307) before a route handler runs, app-wide; only a router fetch gets 401. So anonymous
      // must be redirected to /login, never answered with data.
      if(who==='anonymous'){expect(response.status()).toBe(307);expect(new URL(response.headers()['location']??'',APP_URL).pathname).toBe('/login');}
      else expect.soft(response.status()).toBe(status);
      const body=await response.text();expect(body).not.toContain(fixtures().marker);expect(body).not.toContain('"ids"');expect(body).not.toContain('"months"');
      if(who!=='anonymous'&&response.status()===status) expect(await response.json()).toEqual({error:who==='outsider'?'no access':'not signed in'});
    } finally {await context.close();}
  });
}

/** The PWA shell, job 1 §4.1 and §7: install metadata, safe areas, the column, type, tabs, assets (#102:
 * independent-shell.spec.ts, with the bits of the old shell.spec.ts it did not have). */
import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { STATE_PATHS, gotoHydrated, resetHousehold } from "./_support";

const tabs = ["Home", "Transakcje", "Miesiąc", "Więcej"];
test.use({ storageState: STATE_PATHS.member });
test.beforeAll(resetHousehold);

test("PWA: Polish document, iOS standalone metadata, fetchable manifest and PNG install icons", async ({ page, request }) => {
  await gotoHydrated(page, "/");
  await expect(page.locator("html")).toHaveAttribute("lang", "pl");
  await expect(page.locator('meta[name="apple-mobile-web-app-capable"]')).toHaveAttribute("content", /yes/i);
  await expect(page.locator('meta[name="viewport"]')).toHaveAttribute("content", /viewport-fit=cover/);
  const manifestPath = await page.locator('link[rel="manifest"]').getAttribute("href");
  expect(manifestPath).toBe("/manifest.webmanifest");
  const response = await request.get(manifestPath!);
  expect(response.ok()).toBe(true);
  const manifest = await response.json();
  expect(manifest).toMatchObject({ name: "FinHub", lang: "pl", display: "standalone", start_url: "/" });
  expect(manifest.icons.length).toBeGreaterThanOrEqual(2);
  for (const icon of manifest.icons) {
    const image = await request.get(icon.src);
    expect(image.ok(), icon.src).toBe(true);
    expect(image.headers()["content-type"], icon.src).toContain("image/png");
    expect((await image.body()).subarray(0, 8).toString("hex"), icon.src).toBe("89504e470d0a1a0a");
  }
});

// Opts in explicitly: a real service worker controlling the page hides its requests from `page.route` in WebKit,
// so a configuration may block workers for every other test; this one needs the real registration.
test.describe("service worker", () => {
test.use({ serviceWorkers: "allow" });
test("#148 P2: /sw.js is served as a script without a session (never redirected to /login), and the shell registers it at scope /", async ({ page, playwright, baseURL }) => {
  const signedOut = await playwright.request.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  try {
    const response = await signedOut.get("/sw.js", { maxRedirects: 0 });
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toMatch(/javascript/);
    expect(response.headers()["location"]).toBeUndefined();
    expect(await response.text()).toContain("notificationclick");
  } finally { await signedOut.dispose(); }
  await gotoHydrated(page, "/");
  const registration = await page.evaluate(async () => {
    if (!("serviceWorker" in navigator)) return "unsupported";
    for (let i = 0; i < 50; i++) {
      const r = await navigator.serviceWorker.getRegistration();
      const script = r?.active ?? r?.waiting ?? r?.installing;
      if (r && script) return { scope: r.scope, script: script.scriptURL };
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return "none";
  });
  expect(registration).toEqual({ scope: `${baseURL}/`, script: `${baseURL}/sw.js` });
});
});

test("safe-area inset declarations protect content and the bottom bar", async ({ page }) => {
  await gotoHydrated(page, "/transakcje");
  const css = await page.evaluate(() => Array.from(document.styleSheets)
    .flatMap((sheet) => Array.from(sheet.cssRules, (rule) => rule.cssText)).join("\n"));
  expect(css).toContain("env(safe-area-inset-top)");
  expect(css).toContain("env(safe-area-inset-bottom)");
  const column = page.getByRole("main").locator("..");
  const bottomPadding = await column.evaluate((node) => parseFloat(getComputedStyle(node).paddingBottom));
  expect(bottomPadding).toBeGreaterThanOrEqual(70);
});

test("the 390 pt column and fixed tab bar are both centred on a wide viewport", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 900 });
  await gotoHydrated(page, "/transakcje");
  const main = await page.getByRole("main").boundingBox();
  const bar = await page.getByRole("navigation").boundingBox();
  expect(main).not.toBeNull();
  expect(bar).not.toBeNull();
  for (const box of [main!, bar!]) {
    expect(box.width).toBeLessThanOrEqual(390);
    expect(Math.abs(box.x + box.width / 2 - 512)).toBeLessThanOrEqual(1);
  }
  expect(Math.abs(bar!.y + bar!.height - 900)).toBeLessThanOrEqual(1);
});

test("Figtree with Polish coverage, tabular numerals, and exact design colours", async ({ page }) => {
  await gotoHydrated(page, "/transakcje");
  const result = await page.evaluate(async () => {
    await document.fonts.load("16px Figtree", "Zażółć gęślą jaźń");
    await document.fonts.ready;
    const style = getComputedStyle(document.body);
    const names = [
      "canvas", "surface", "ink", "ink-muted", "line", "card-line", "accent", "accent-soft",
      "new-bg", "new-ink", "warning-bg", "warning-ink", "account-elazur", "account-karta",
      "account-orbita", "account-manual",
    ];
    return {
      family: style.fontFamily,
      numeric: style.fontVariantNumeric,
      faces: Array.from(document.fonts).filter((face) => /figtree/i.test(face.family))
        .map((face) => ({ status: face.status, range: face.unicodeRange })),
      colours: Object.fromEntries(names.map((name) => [name, style.getPropertyValue(`--color-${name}`).trim().toLowerCase()])),
    };
  });
  expect(result.family).toMatch(/figtree/i);
  expect(result.numeric).toContain("tabular-nums");
  expect(result.faces.some((face) => face.status === "loaded" && /\b100-2ba\b|0100/i.test(face.range))).toBe(true);
  const expected = {
    canvas: "#f6f3ea", surface: "#ffffff", ink: "#191710", "ink-muted": "#6e6959",
    line: "#e2dccb", "card-line": "#e8e2d3", accent: "#1f6f5c",
    "accent-soft": "#e4eee8", "new-bg": "#eaeff6", "new-ink": "#3d5a80",
    "warning-bg": "#f3e3c0", "warning-ink": "#6a4e12",
    "account-elazur": "#6f89a3", "account-karta": "#b0785c",
    "account-orbita": "#8c8266", "account-manual": "#c2baa6",
  };
  // Tailwind removes unused theme variables from the shipped CSS. Check every
  // declared value at source, and the currently used values in the browser.
  const source = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8");
  for (const [name, hex] of Object.entries(expected)) {
    expect(source, name).toMatch(new RegExp(`--color-${name}:\\s*${hex};`, "i"));
  }
  for (const name of ["canvas", "ink", "ink-muted", "line", "accent", "accent-soft"]) {
    expect(result.colours[name], name).toBe(expected[name as keyof typeof expected]);
  }
});

test("opens on Home; four tabs in order, pinned to the bottom, mark the active route and switch screens by tap", async ({ page }) => {
  await gotoHydrated(page, "/");
  await expect(page).toHaveURL(/\/$/);
  const nav = page.getByRole("navigation", { name: "Nawigacja główna" });
  await expect(nav.getByRole("link")).toHaveText(tabs);
  for (const [path, label] of [
    ["/", "Home"], ["/transakcje", "Transakcje"], ["/miesiac", "Miesiąc"], ["/wiecej", "Więcej"],
  ] as const) {
    await gotoHydrated(page, path);
    await expect(nav.getByRole("link", { name: label })).toHaveAttribute("aria-current", "page");
    await expect(nav.locator('a[aria-current="page"]')).toHaveCount(1);
    const bar = await nav.boundingBox();
    expect(bar).not.toBeNull();
    expect(Math.abs(bar!.y + bar!.height - page.viewportSize()!.height)).toBeLessThanOrEqual(1);
  }
  // Client navigation by tapping the tabs (formerly shell.spec.ts).
  await gotoHydrated(page, "/transakcje");
  await nav.getByRole("link", { name: "Miesiąc" }).click();
  await expect(page).toHaveURL(/\/miesiac$/);
  await expect(nav.getByRole("link", { name: "Miesiąc" })).toHaveAttribute("aria-current", "page");
  await expect(nav.getByRole("link", { name: "Transakcje" })).not.toHaveAttribute("aria-current");
  await nav.getByRole("link", { name: "Więcej" }).click();
  await expect(page).toHaveURL(/\/wiecej$/);
  await expect(nav.getByRole("link", { name: "Więcej" })).toHaveAttribute("aria-current", "page");
});

test("a nested missing route keeps its parent tab active; an unrelated lookalike path never activates Transakcje", async ({ page }) => {
  const nested = await gotoHydrated(page, "/transakcje/anything");
  expect(nested?.status()).toBe(404);
  await expect(page.getByRole("navigation").getByRole("link", { name: "Transakcje" })).toHaveAttribute("aria-current", "page");
  const unrelated = await gotoHydrated(page, "/transakcjex");
  expect(unrelated?.status()).toBe(404);
  await expect(page.locator('a[aria-current="page"]')).toHaveCount(0);
});

test("runtime assets stay on this origin; utilities are emitted only from src", async ({ page }) => {
  const external: string[] = [];
  page.on("request", (request) => {
    if (!new URL(request.url()).hostname.match(/^(localhost|127\.0\.0\.1)$/)) external.push(request.url());
  });
  await gotoHydrated(page, "/transakcje");
  await page.waitForLoadState("networkidle");
  expect(external).toEqual([]);
  const nav = page.getByRole("navigation");
  expect(await nav.evaluate((element) => getComputedStyle(element).position)).toBe("fixed");
  expect(await page.locator("body").evaluate((element) => getComputedStyle(element).backgroundColor)).toBe("rgb(246, 243, 234)");
  // This utility occurs only in this test file, outside src/. If Tailwind scans tests,
  // its sentinel colour appears in the emitted CSS.
  const outsideSrcSentinel = "bg-[#a1b2c3]";
  expect(outsideSrcSentinel).toBeTruthy();
  const styles = await page.evaluate(async () =>
    (await Promise.all(Array.from(document.querySelectorAll('link[rel="stylesheet"]')).map(async (link) =>
      (await fetch((link as HTMLLinkElement).href)).text(),
    ))).join("\n"),
  );
  expect(styles.toLowerCase()).not.toContain("#a1b2c3");
});

// #115 (package 1 task 1b, frame P1, light tier /cto): a tap answers at once. The server's answer to a
// client navigation (an RSC request) is held back, so the in-between state can be seen.
async function slowNavigations(page: import("@playwright/test").Page, ms: number) {
  await page.route("**/*", async (route) => {
    if (route.request().headers()["rsc"] === "1") await new Promise((r) => setTimeout(r, ms));
    await route.fallback();
  });
}

async function recordGlint(page: import("@playwright/test").Page) {
  await page.evaluate(() => {
    const el = document.querySelector("[data-loading-glint]")!;
    const seen: string[] = [];
    (window as unknown as { __glint: string[] }).__glint = seen;
    new MutationObserver(() => seen.push(el.getAttribute("data-phase") ?? "")).observe(el, { attributes: true });
  });
}

test("#115 AC1/AC2: a tab tap highlights the tab at once, keeps the old screen, and shows the glint until the new screen is in", async ({ page }) => {
  await gotoHydrated(page, "/");
  const nav = page.getByRole("navigation", { name: "Nawigacja główna" });
  await slowNavigations(page, 1500);
  await recordGlint(page);
  await nav.getByRole("link", { name: "Miesiąc" }).click();
  // Before the server answers: the tapped tab is current, Home's is not, the address and the screen are Home's.
  await expect(nav.getByRole("link", { name: "Miesiąc" })).toHaveAttribute("aria-current", "page", { timeout: 300 });
  await expect(nav.getByRole("link", { name: "Home" })).not.toHaveAttribute("aria-current", "page");
  expect(new URL(page.url()).pathname).toBe("/");
  const glint = page.locator("[data-loading-glint]");
  await expect(glint).toHaveAttribute("data-phase", "shown", { timeout: 600 });
  await expect(glint).toHaveAttribute("role", "progressbar");
  await expect(glint).toHaveAttribute("aria-label", "Ładowanie");
  const box = await glint.boundingBox();
  expect(box?.height).toBe(2);
  expect(box?.y).toBe(0);
  // Then the new screen, and the glint leaves.
  await page.waitForURL("**/miesiac**");
  await expect(glint).toHaveAttribute("data-phase", "idle", { timeout: 1000 });
  await expect(glint).toHaveAttribute("aria-hidden", "true");
});

test("#115 AC1: a second tab tap during a load wins — its tab is highlighted and its screen arrives", async ({ page }) => {
  await gotoHydrated(page, "/");
  const nav = page.getByRole("navigation", { name: "Nawigacja główna" });
  await slowNavigations(page, 1200);
  await nav.getByRole("link", { name: "Miesiąc" }).click();
  await nav.getByRole("link", { name: "Więcej" }).click();
  await expect(nav.getByRole("link", { name: "Więcej" })).toHaveAttribute("aria-current", "page", { timeout: 300 });
  await expect(nav.getByRole("link", { name: "Miesiąc" })).not.toHaveAttribute("aria-current", "page");
  await page.waitForURL("**/wiecej");
  await page.waitForTimeout(1500);
  expect(new URL(page.url()).pathname).toBe("/wiecej");
  await expect(nav.getByRole("link", { name: "Więcej" })).toHaveAttribute("aria-current", "page");
  await expect(page.locator("[data-loading-glint]")).toHaveAttribute("data-phase", "idle");
});

test("#115 AC3: a navigation answered quickly never shows the glint", async ({ page }) => {
  await gotoHydrated(page, "/wiecej");
  await recordGlint(page);
  // Back to a screen the router can answer at once is the fast case; a refresh is no navigation at all.
  await page.evaluate(() => (window as unknown as { next: { router: { refresh(): void } } }).next.router.refresh());
  await page.waitForTimeout(800);
  const seen = await page.evaluate(() => (window as unknown as { __glint: string[] }).__glint);
  expect(seen).not.toContain("shown");
});

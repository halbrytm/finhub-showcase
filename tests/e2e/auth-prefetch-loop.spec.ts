import { expect, test, type Request } from "@playwright/test";
import { APP_URL, contextAs, resetHousehold } from "./_support";

test.beforeAll(resetHousehold);

// Do not wait for networkidle: the defect is precisely traffic that never settles.
// Count every app-server request, including assets and redirects, for a real ten seconds.
for (const path of ["/", "/transakcje", "/wiecej"]) {
  for (const timing of ["goto", "hydration"] as const) {
    test(`Task 03 L1/L2: ${path}, clear after ${timing}, ten seconds then tab and reload`, async ({ browser }, testInfo) => {
      test.setTimeout(45_000);
      const context = await contextAs(browser, "member");
      try {
        const page = await context.newPage();
        await page.goto(path);
        if (timing === "hydration")
          await page.waitForFunction(() => document.documentElement.dataset.hydrated === "1");
        const requests: { key: string; path: string; ms: number; prefetch: boolean }[] = [];
        const start = Date.now();
        const record = (request: Request) => {
          const url = new URL(request.url());
          if (url.origin !== APP_URL) return;
          const headers = request.headers();
          requests.push({
            key: `${request.method()} ${url.pathname}${url.search} ${headers["next-router-state-tree"] ?? ""} ${headers["next-router-segment-prefetch"] ?? ""}`,
            path: url.pathname,
            ms: Date.now() - start,
            prefetch: headers["next-router-prefetch"] === "1",
          });
        };
        // Attach before clearing, so even the first request after cookie removal is observed.
        page.on("request", record);
        await context.clearCookies();
        await page.waitForTimeout(10_000);
        page.off("request", record);
        const counts = new Map<string, number>();
        for (const request of requests) counts.set(request.key, (counts.get(request.key) ?? 0) + 1);
        const repeated = [...counts.values()].filter(count => count > 1);
        const late = requests.filter(request => request.ms >= 1_000);
        const measurement = { path, timing, total: requests.length, late: late.length, repeated,
          requests: requests.map(({ path, ms, prefetch }) => ({ path, ms, prefetch })) };
        console.log(`L1 measurement ${JSON.stringify({ path, timing, total: requests.length, late: late.length,
          maxIdentical: Math.max(0, ...counts.values()), firstRequests: measurement.requests.slice(0, 12) })}`);
        await testInfo.attach("L1 request measurement", { body: JSON.stringify(measurement, null, 2), contentType: "application/json" });
        // /cto explicitly permits Więcej's own first prefetch batch to exceed five,
        // provided each is sent once and the page then stays silent.
        expect.soft(repeated.length, "no identical request may repeat without input").toBe(0);
        expect.soft(late.length, "the initial batch must be followed by silence").toBe(0);
        if (path === "/wiecej" && requests.length > 5) {
          expect.soft(requests.every(request => request.prefetch), "only the initial prefetch batch is exempt from the cap").toBe(true);
        } else {
          expect.soft(requests.length, "at most five requests in ten seconds").toBeLessThanOrEqual(5);
        }
        await expect(page.getByRole("navigation", { name: "Nawigacja główna" })).toBeVisible();
        const destination = path === "/transakcje" ? "Miesiąc" : "Transakcje";
        await page.getByRole("navigation", { name: "Nawigacja główna" }).getByRole("link", { name: destination, exact: true }).tap();
        await expect(page).toHaveURL(/\/login$/);
        await expect(page.getByRole("button", { name: "Zaloguj", exact: true })).toBeVisible();
        await expect(page.getByRole("navigation", { name: "Nawigacja główna" })).toHaveCount(0);
      } finally { await context.close(); }

      // Reload the still-open app in a separate context, without first navigating to login.
      const reloadContext = await contextAs(browser, "member");
      try {
        const page = await reloadContext.newPage();
        await page.goto(path);
        await page.waitForFunction(() => document.documentElement.dataset.hydrated === "1");
        await reloadContext.clearCookies();
        await page.reload();
        await expect(page).toHaveURL(/\/login$/);
        await expect(page.getByRole("button", { name: "Zaloguj", exact: true })).toBeVisible();
        await expect(page.getByRole("navigation", { name: "Nawigacja główna" })).toHaveCount(0);
      } finally { await reloadContext.close(); }
    });
  }
}

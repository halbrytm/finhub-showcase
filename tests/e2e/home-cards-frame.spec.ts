import { expect, test } from "@playwright/test";
import { STATE_PATHS, gotoHydrated, resetHousehold } from "./_support";

// #88 (light tier, written by /cto): Home's balance cards match frame E5 (pen.dev `X7YdCW`; card `MEqlF`):
// a 24 pt icon circle in every header, a 3×14 bar (not a full-height edge) on every row, rows 15 pt tall,
// corner radius 16, the card 181 pt high. Values read from the .pen file, 2026-10-06.
// #102: the fixture's own ITAV balance gives Konta its row; measured after the web fonts have loaded.
test.use({ storageState: STATE_PATHS.member });
test.beforeAll(resetHousehold);

test("home cards #88: header icon, short bar, tight rows, as frame E5", async ({ page }) => {
  await gotoHydrated(page, "/");
  await page.evaluate(async () => { await document.fonts.ready; });
  const cards = page.locator("[data-card]");
  await expect(cards).toHaveCount(3);

  for (const key of ["konta", "oszczednosci", "zobowiazania"]) {
    const card = page.locator(`[data-card="${key}"]`);
    const box = await card.boundingBox();
    expect(box?.height, `${key} card height`).toBe(181);
    // Standard wave B (AC52; /pm-cpo 2026-11-09: Home cards radius 16 → 14 is the standard): `radius-card`, 14 px.
    expect(await card.evaluate((el) => getComputedStyle(el).borderTopLeftRadius)).toBe("14px");

    const circle = card.locator("span.rounded-full").first();
    const circleBox = await circle.boundingBox();
    expect([circleBox?.width, circleBox?.height], `${key} icon circle`).toEqual([24, 24]);
    await expect(circle.locator("svg")).toHaveCount(1);
  }

  const lines = page.locator("[data-line]");
  expect(await lines.count(), "at least one row to measure").toBeGreaterThan(0);
  for (const line of await lines.all()) {
    expect(await line.evaluate((el) => getComputedStyle(el).borderLeftWidth), "no full-height edge").toBe("0px");
    const bar = await line.locator("span[aria-hidden='true']").first().boundingBox();
    expect([bar?.width, bar?.height], "row bar").toEqual([3, 14]);
    const row = await line.boundingBox();
    expect(row!.height, "row height").toBeLessThanOrEqual(16);
  }

  const out = process.env["FINHUB_SHOT_DIR"];
  if (out) await page.locator('[data-card="konta"]').screenshot({ path: `${out}/home-card-konta.png` });
});

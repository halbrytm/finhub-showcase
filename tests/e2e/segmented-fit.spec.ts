/**
 * The standard's Segmented control fits its labels (/pm-cpo ruling 2026-11-19, after the savings chart's „Zmiana” ran
 * past its segment and the track on the phone; standard Controls/README „Fit and the compact variant”): a default
 * Segmented has equal segments with at least 12 px either side of each label; the compact one (the savings chart) is
 * 24 pt tall, 8 px either side, each segment as wide as its own label, about 110–120 pt overall, and its ground sits
 * exactly under the chosen segment. Both states, because the chosen label is bold. A measuring test because this
 * defect shipped (AGENTS.md, Verification).
 */
import { expect, test, type Page } from "@playwright/test";
import { STATE_PATHS, connect, gotoHydrated, resetHousehold, seedSavingsFrames } from "./_support";

const sql = connect();
test.use({ locale: "pl-PL", timezoneId: "Europe/Warsaw", storageState: STATE_PATHS.member });
test.beforeAll(async () => { await resetHousehold(); await seedSavingsFrames(sql); });
test.afterAll(async () => { await sql.end(); });

interface Measured { label: string; left: number; right: number; width: number; overflow: boolean }
interface Track {
  name: string; height: number; width: number; compact: boolean;
  ground: { left: number; width: number }; chosen: { left: number; width: number } | null; options: Measured[];
}

async function measure(page: Page): Promise<Track[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(".segmented")].map((track) => {
      const box = track.getBoundingClientRect();
      const options = [...track.querySelectorAll<HTMLElement>(".segmented__option")].map((option) => {
        const own = option.getBoundingClientRect();
        const text = [...option.childNodes].find((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim());
        const range = document.createRange();
        if (text) range.selectNodeContents(text);
        const glyphs = range.getBoundingClientRect();
        return {
          label: option.textContent?.trim() ?? "",
          left: glyphs.left - own.left,
          right: own.right - glyphs.right,
          width: own.width,
          overflow: glyphs.left < box.left + 3 - 0.5 || glyphs.right > box.right - 3 + 0.5,
        };
      });
      const g = track.querySelector<HTMLElement>(".segmented__ground")!.getBoundingClientRect();
      const c = track.querySelector<HTMLElement>('[aria-checked="true"], [aria-current="page"]')?.getBoundingClientRect();
      return {
        name: track.getAttribute("aria-label") ?? "", height: box.height, width: box.width,
        compact: track.classList.contains("segmented--compact"),
        ground: { left: g.left, width: g.width }, chosen: c ? { left: c.left, width: c.width } : null, options,
      };
    }));
}

function expectFits(tracks: Track[], where: string) {
  expect(tracks.length, `${where}: a Segmented on the page`).toBeGreaterThan(0);
  for (const track of tracks) {
    const room = track.compact ? 7.5 : 11.5;
    if (!track.compact) {
      const widths = track.options.map((option) => option.width);
      expect(Math.max(...widths) - Math.min(...widths), `${where} „${track.name}”: equal segments`).toBeLessThanOrEqual(0.5);
    }
    for (const option of track.options) {
      expect(option.overflow, `${where} „${track.name}” „${option.label}” inside the track`).toBe(false);
      expect(option.left, `${where} „${track.name}” „${option.label}” left room`).toBeGreaterThanOrEqual(room);
      expect(option.right, `${where} „${track.name}” „${option.label}” right room`).toBeGreaterThanOrEqual(room);
    }
    expect(track.chosen, `${where} „${track.name}”: a chosen segment`).not.toBeNull();
    expect(Math.abs(track.ground.left - track.chosen!.left), `${where} „${track.name}”: ground under the chosen`).toBeLessThanOrEqual(0.5);
    expect(Math.abs(track.ground.width - track.chosen!.width), `${where} „${track.name}”: ground as wide as the chosen`).toBeLessThanOrEqual(0.5);
  }
}

test("savings chart Stan | Zmiana: labels fit in both states, 24 px tall", async ({ page }) => {
  await gotoHydrated(page, "/oszczednosci");
  const chartSwitch = page.getByRole("radiogroup", { name: "Tryb wykresu" });
  await expect(chartSwitch).toBeVisible();
  let tracks = (await measure(page)).filter((t) => t.name === "Tryb wykresu");
  expectFits(tracks, "Stan");
  expect(tracks[0]!.compact).toBe(true);
  expect(tracks[0]!.height).toBeGreaterThanOrEqual(23.5);
  expect(tracks[0]!.height).toBeLessThanOrEqual(24.5);
  expect(tracks[0]!.width).toBeGreaterThanOrEqual(100);
  expect(tracks[0]!.width).toBeLessThanOrEqual(122);
  const [stan, zmiana] = tracks[0]!.options;
  expect(zmiana!.width - stan!.width, "each compact segment as wide as its own label").toBeGreaterThan(5);
  await chartSwitch.getByRole("radio", { name: "Zmiana" }).click();
  await expect(chartSwitch.getByRole("radio", { name: "Zmiana" })).toHaveAttribute("aria-checked", "true");
  await page.waitForTimeout(400); // the ground's slide (duration-base) has ended
  tracks = (await measure(page)).filter((t) => t.name === "Tryb wykresu");
  expectFits(tracks, "Zmiana");
});

for (const path of ["/miesiac", "/transakcje/filtry", "/wiecej/aktualizacja-salda/nowa"]) {
  test(`every Segmented on ${path} fits its labels`, async ({ page }) => {
    await gotoHydrated(page, path);
    await expect(page.locator(".segmented").first()).toBeVisible();
    expectFits(await measure(page), path);
  });
}

// Standard adoption A.4 — ProgressBar (AC35–AC38), from the criteria's words, on the demo build.
import { expect, test, type Page } from '@playwright/test';
import { probe, style, transitionOf } from './_support/tokens';

test.beforeEach(async ({ page }) => { await page.goto('/login/standard/progress'); });

const bar = (page: Page, name: string) => page.locator(`[data-demo-state="${name}"]`).getByRole('progressbar').first();

/** Visible painted fill parts of a bar: each child with its colour and painted box. */
async function parts(page: Page, name: string) {
  return bar(page, name).evaluate(el => {
    const r = el.getBoundingClientRect();
    return [...el.children].map(c => {
      const b = c.getBoundingClientRect();
      return { color: getComputedStyle(c).backgroundColor, left: b.left - r.left, right: r.right - b.right, width: b.width, total: r.width };
    }).filter(p => p.width > 0.5);
  });
}
const colour = (page: Page, token: string) => probe(page, 'background-color', `var(--color-${token})`);

test('AC35 every bar is 6 px tall, radius-xs, on a fill-muted track', async ({ page }) => {
  const bars = page.getByRole('progressbar');
  expect(await bars.count()).toBeGreaterThanOrEqual(6);
  const radius = await probe(page, 'border-top-left-radius', 'var(--radius-xs)');
  const track = await colour(page, 'fill-muted');
  for (const b of await bars.all()) {
    expect(Math.round((await b.boundingBox())!.height)).toBe(6);
    const s = await style(b, 'border-top-left-radius', 'background-color');
    expect(s['border-top-left-radius']).toBe(radius);
    expect(s['background-color']).toBe(track);
  }
});

test('AC36 the fill colour is the role: in progress new-ink, finished done, WYDATKI account-manual, WPŁYWY done', async ({ page }) => {
  await page.waitForTimeout(700);
  for (const [name, token] of [['in-progress', 'new-ink'], ['done', 'done'], ['summary-expense', 'account-manual'], ['summary-income', 'done']] as const) {
    const p = await parts(page, name);
    expect(p.length, name).toBe(1);
    expect(p[0]!.color, name).toBe(await colour(page, token));
  }
  // A finished item is a full bar.
  const done = (await parts(page, 'done'))[0]!;
  expect(Math.round(done.width)).toBe(Math.round(done.total));
});

test('AC37 over plan on the item screen: an alarm end segment for a wydatek, accent for a wpływ; a list bar stops at the end', async ({ page }) => {
  await page.waitForTimeout(700);
  for (const [name, token] of [['over-expense', 'alarm'], ['over-income', 'accent']] as const) {
    const p = await parts(page, name);
    expect(p.length, name).toBe(2);
    const end = p.find(x => x.right < 1)!;
    const start = p.find(x => x.left < 1)!;
    expect(end.color, name).toBe(await colour(page, token));
    expect(start.color, name).not.toBe(end.color);
    // The end segment is at the end, and the two meet.
    expect(Math.abs(start.width + end.width - start.total), name).toBeLessThan(1.5);
  }
  const list = await parts(page, 'list-stops');
  expect(list.length).toBe(1);
  expect(Math.round(list[0]!.width)).toBe(Math.round(list[0]!.total));
  expect(list.some(x => x.color === 'rgb(163, 52, 42)')).toBe(false);
});

test('AC38 a changed value animates the fill over 500 ms ease-move', async ({ page }) => {
  const b = bar(page, 'in-progress');
  const fill = b.locator('> *').first();
  expect(await transitionOf(fill, 'transform')).toEqual({ duration: '0.5s', easing: await probe(page, 'transition-timing-function', 'var(--ease-move)') });
  await page.waitForTimeout(700);
  const before = (await fill.boundingBox())!.width;
  await page.locator('[data-demo-state="in-progress"]').getByRole('button').first().click();
  await page.waitForTimeout(100);
  const mid = (await fill.boundingBox())!.width;
  await page.waitForTimeout(700);
  const after = (await fill.boundingBox())!.width;
  expect(after).not.toBeCloseTo(before, 0);
  // Mid-way it is between the two: it moved, it did not jump.
  expect(Math.min(before, after) < mid && mid < Math.max(before, after)).toBe(true);
});

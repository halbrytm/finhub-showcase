// Standard adoption A.3 — Expand (AC22–AC29), written from the criteria's words
// (.ai/specs/2026-11-08-finhub-standard-adoption.md) against the demo page, which only a build with
// FINHUB_STANDARD_DEMOS=1 serves. The live swipe (AC30, AC31) is in ./swipe.spec.ts.
import { expect, test, type Locator, type Page } from '@playwright/test';

const DEMO = '/login/standard/expand';

/** A token's value as the browser computes it for the given property, through a probe element. */
async function computedToken(page: Page, property: 'transitionTimingFunction' | 'transitionDuration', value: string) {
  return page.evaluate(
    ([prop, v]) => {
      const probe = document.createElement('div');
      (probe.style as unknown as Record<string, string>)[prop] = v;
      document.body.append(probe);
      const out = (getComputedStyle(probe) as unknown as Record<string, string>)[prop];
      probe.remove();
      return out;
    },
    [property, value] as const,
  );
}

/** Duration and easing of the transition of `property` on the element, as computed. */
async function transitionOf(locator: Locator, property: string) {
  return locator.evaluate((el, prop) => {
    const s = getComputedStyle(el);
    const props = s.transitionProperty.split(',').map(x => x.trim());
    const i = props.indexOf(prop) >= 0 ? props.indexOf(prop) : props.indexOf('all');
    const pick = (list: string) => {
      const parts = list.split(/,(?![^(]*\))/).map(x => x.trim());
      return parts[i % parts.length];
    };
    return i < 0 ? null : { duration: pick(s.transitionDuration), easing: pick(s.transitionTimingFunction), delay: pick(s.transitionDelay) };
  }, property);
}

function part(page: Page, id: string) {
  return page.locator('[data-demo-state="parts"]').locator(`[data-demo-part="${id}"]`);
}
function trigger(item: Locator) {
  return item.locator('[aria-expanded]').first();
}
function panelOf(item: Locator) {
  return item.locator('.expand-panel').first();
}

test.beforeEach(async ({ page }) => {
  await page.goto(DEMO);
  await expect(page.locator('[data-standard-demo="expand"]')).toBeVisible();
});

test.describe('AC22 opens under its trigger, inside the same container, and pushes the lines below down', () => {
  test('the content sits between the trigger line and the next line, in the same card', async ({ page }) => {
    const unpinned = part(page, 'unpinned');
    const next = part(page, 'one-off');
    const before = (await next.boundingBox())!.y;
    await trigger(unpinned).click();
    const action = unpinned.getByRole('button', { name: 'Przypnij do pozycji…' });
    await expect(action).toBeVisible();
    await page.waitForTimeout(700);
    const trig = (await trigger(unpinned).boundingBox())!;
    const act = (await action.boundingBox())!;
    const after = (await next.boundingBox())!.y;
    expect(act.y).toBeGreaterThanOrEqual(trig.y + trig.height - 1);
    expect(after).toBeGreaterThan(before + act.height - 1);
    expect(act.y + act.height).toBeLessThanOrEqual(after + 1);
    // Same container: the action is inside the card that holds the trigger.
    const sameCard = await page.evaluate(() => {
      const card = document.querySelector('[data-demo-state="parts"] [data-demo-part="unpinned"]')!.closest('[data-demo-state="parts"]')!;
      return [...card.querySelectorAll('button')].some(b => b.textContent?.includes('Przypnij do pozycji'));
    });
    expect(sameCard).toBe(true);
  });

  test('the height animates over duration-base with ease-enter while open', async ({ page }) => {
    const unpinned = part(page, 'unpinned');
    await trigger(unpinned).click();
    const t = await transitionOf(panelOf(unpinned), 'grid-template-rows');
    expect(t).not.toBeNull();
    expect(t!.duration).toBe(await computedToken(page, 'transitionDuration', 'var(--duration-base)'));
    expect(t!.duration).toBe('0.35s');
    expect(t!.easing).toBe(await computedToken(page, 'transitionTimingFunction', 'var(--ease-enter)'));
  });
});

test('AC23 the content fades and drops 4 px over duration-base with ease-enter, 80 ms after the height', async ({ page }) => {
  const unpinned = part(page, 'unpinned');
  const content = unpinned.locator('.expand-content').first();
  const closedTransform = await content.evaluate(el => getComputedStyle(el).transform);
  expect(closedTransform).toMatch(/matrix\(1, 0, 0, 1, 0, -4\)/);
  expect(await content.evaluate(el => getComputedStyle(el).opacity)).toBe('0');
  await trigger(unpinned).click();
  for (const prop of ['opacity', 'transform']) {
    const t = await transitionOf(content, prop);
    expect(t, prop).not.toBeNull();
    expect(t!.duration, prop).toBe('0.35s');
    expect(t!.delay, prop).toBe('0.08s');
    expect(t!.easing, prop).toBe(await computedToken(page, 'transitionTimingFunction', 'var(--ease-enter)'));
  }
  await page.waitForTimeout(700);
  expect(await content.evaluate(el => getComputedStyle(el).opacity)).toBe('1');
});

test('AC24 closing reverses the height and the content over duration-fast with ease-exit', async ({ page }) => {
  const unpinned = part(page, 'unpinned');
  await trigger(unpinned).click();
  await page.waitForTimeout(700);
  await trigger(unpinned).click();
  const exit = await computedToken(page, 'transitionTimingFunction', 'var(--ease-exit)');
  const h = await transitionOf(panelOf(unpinned), 'grid-template-rows');
  expect(h!.duration).toBe('0.2s');
  expect(h!.easing).toBe(exit);
  const content = unpinned.locator('.expand-content').first();
  for (const prop of ['opacity', 'transform']) {
    const t = await transitionOf(content, prop);
    expect(t!.duration, prop).toBe('0.2s');
    expect(t!.easing, prop).toBe(exit);
  }
  await page.waitForTimeout(400);
  // Closed: the panel takes no height (the clipped content keeps a box of its own, so not toBeHidden).
  expect((await panelOf(unpinned).boundingBox())!.height).toBe(0);
  await expect(trigger(unpinned)).toHaveAttribute('aria-expanded', 'false');
});

test('AC25 opening another expansion in the group closes the first', async ({ page }) => {
  const pinned = part(page, 'pinned');
  const unpinned = part(page, 'unpinned');
  await trigger(pinned).click();
  await expect(trigger(pinned)).toHaveAttribute('aria-expanded', 'true');
  await trigger(unpinned).click();
  await expect(trigger(unpinned)).toHaveAttribute('aria-expanded', 'true');
  await expect(trigger(pinned)).toHaveAttribute('aria-expanded', 'false');
  expect(await page.locator('[data-demo-state="parts"] [aria-expanded="true"]').count()).toBe(1);
});

test.describe('AC26 an open expansion closes on a second tap, a pointer-down outside its group, a finished action', () => {
  test('a second tap on its trigger', async ({ page }) => {
    const t = trigger(part(page, 'pinned'));
    await t.click();
    await expect(t).toHaveAttribute('aria-expanded', 'true');
    await t.click();
    await expect(t).toHaveAttribute('aria-expanded', 'false');
  });

  test('a pointer-down outside its group', async ({ page }) => {
    const t = trigger(part(page, 'pinned'));
    await t.click();
    await expect(t).toHaveAttribute('aria-expanded', 'true');
    const label = page.locator('[data-demo-state="more"]');
    const box = (await label.boundingBox())!;
    await page.mouse.move(box.x + 2, box.y + 2);
    await page.mouse.down();
    await page.mouse.up();
    await expect(t).toHaveAttribute('aria-expanded', 'false');
  });

  test('a pointer-down elsewhere inside its group does not close it', async ({ page }) => {
    const item = part(page, 'unpinned');
    await trigger(item).click();
    await page.waitForTimeout(700);
    // Another part's line is inside the same group; pressing on it is not "outside".
    const inside = part(page, 'pinned').getByText('Zabawki', { exact: false }).first();
    const box = (await inside.boundingBox())!;
    await page.mouse.move(box.x + 4, box.y + 4);
    await page.mouse.down();
    await page.mouse.up();
    await expect(trigger(item)).toHaveAttribute('aria-expanded', 'true');
  });

  test('a finished action inside it', async ({ page }) => {
    const item = part(page, 'pinned');
    await trigger(item).click();
    await item.getByRole('button', { name: 'Odepnij' }).click();
    await expect(trigger(item)).toHaveAttribute('aria-expanded', 'false');
  });
});

test('AC27 the trigger reports aria-expanded, and a ⋯ trigger keeps a fill-muted round ground while open', async ({ page }) => {
  const t = trigger(part(page, 'one-off'));
  await expect(t).toHaveAttribute('aria-expanded', 'false');
  await t.click();
  await expect(t).toHaveAttribute('aria-expanded', 'true');
  // Move the pointer away so no :active or :hover look is what we measure.
  await page.mouse.move(1, 1);
  const fill = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--color-fill-muted').trim());
  const look = await t.evaluate(el => {
    const s = getComputedStyle(el);
    const probe = document.createElement('div');
    probe.style.backgroundColor = 'var(--color-fill-muted)';
    document.body.append(probe);
    const expected = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return { bg: s.backgroundColor, expected, radius: s.borderTopLeftRadius, w: el.getBoundingClientRect().width };
  });
  expect(fill).not.toBe('');
  expect(look.bg).toBe(look.expected);
  expect(parseFloat(look.radius)).toBeGreaterThanOrEqual(look.w / 2);
});

test('AC28 the chevron turns over the same duration and easing as the height', async ({ page }) => {
  const item = page.locator('[data-demo-state="more"]');
  const t = item.locator('[aria-expanded]').first();
  const chevron = item.locator('.expand-chevron').first();
  const panel = item.locator('.expand-panel').first();
  const closedChev = await transitionOf(chevron, 'transform');
  const closedPanel = await transitionOf(panel, 'grid-template-rows');
  expect(closedChev!.duration).toBe(closedPanel!.duration);
  expect(closedChev!.easing).toBe(closedPanel!.easing);
  const before = await chevron.evaluate(el => getComputedStyle(el).transform);
  await t.click();
  const openChev = await transitionOf(chevron, 'transform');
  const openPanel = await transitionOf(panel, 'grid-template-rows');
  expect(openChev!.duration).toBe(openPanel!.duration);
  expect(openChev!.easing).toBe(openPanel!.easing);
  await page.waitForTimeout(700);
  expect(await chevron.evaluate(el => getComputedStyle(el).transform)).not.toBe(before);
});

test('AC29 action lines: full width, t-body at 600, a 16 px icon, a line hairline above each, an 18 px indent', async ({ page }) => {
  const item = part(page, 'unpinned');
  await trigger(item).click();
  await page.waitForTimeout(700);
  const actions = item.locator('.expand-content').first().getByRole('button');
  expect(await actions.count()).toBe(2);
  const card = page.locator('[data-demo-state="parts"] [data-demo-part="unpinned"]');
  const cardBox = (await card.boundingBox())!;
  const body = await page.evaluate(() => {
    const probe = document.createElement('div');
    probe.className = 't-body';
    document.body.append(probe);
    const s = getComputedStyle(probe);
    const out = { size: s.fontSize, line: s.lineHeight };
    probe.remove();
    return out;
  });
  const line = await page.evaluate(() => {
    const probe = document.createElement('div');
    probe.style.borderTopColor = 'var(--color-line)';
    document.body.append(probe);
    const c = getComputedStyle(probe).borderTopColor;
    probe.remove();
    return c;
  });
  for (let i = 0; i < 2; i++) {
    const a = actions.nth(i);
    const box = (await a.boundingBox())!;
    const look = await a.evaluate(el => {
      const s = getComputedStyle(el);
      const svg = el.querySelector('svg')!;
      const r = svg.getBoundingClientRect();
      return { size: s.fontSize, weight: s.fontWeight, top: s.borderTopWidth, topColor: s.borderTopColor, icon: [r.width, r.height] };
    });
    expect(look.size).toBe(body.size);
    expect(look.weight).toBe('600');
    expect(look.icon).toEqual([16, 16]);
    expect(look.top).toBe('1px');
    expect(look.topColor).toBe(line);
    // Indent 18 px from the card edge, and full width from there to the card's right edge.
    expect(Math.round(box.x - cardBox.x)).toBe(18);
    expect(Math.round(box.x + box.width)).toBe(Math.round(cardBox.x + cardBox.width));
  }
});

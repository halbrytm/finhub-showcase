// Standard adoption A.2 — Toast (AC17–AC21), from the criteria's words, on the demo build.
// Live placement and the live 4 s are in ../standard-toast-live.spec.ts.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { probe, style, transitionOf } from './_support/tokens';

test.beforeEach(async ({ page }) => { await page.goto('/login/standard/toast'); });

const live = (page: Page, name: string) => page.locator(`[data-demo-state="${name}"]`);
const card = (scope: Locator) => scope.locator('.toast-card');

/** Milliseconds from now until the card leaves the page. */
async function msUntilGone(scope: Locator, limit = 12_000) {
  return scope.evaluate(async (el, max) => {
    const t0 = performance.now();
    while (el.querySelector('.toast-card') && performance.now() - t0 < max) await new Promise(r => setTimeout(r, 20));
    return performance.now() - t0;
  }, limit);
}

test('AC17 a toast rises 12 px into place while fading in, over 350 ms ease-enter', async ({ page }) => {
  const stage = live(page, 'enter');
  await stage.getByRole('button', { name: 'Oznacz jako widziane' }).click();
  const c = card(stage);
  await expect(c).toHaveCount(1);
  expect(await transitionOf(c, 'transform')).toEqual({ duration: '0.35s', easing: await probe(page, 'transition-timing-function', 'var(--ease-enter)') });
  expect(await transitionOf(c, 'opacity')).toEqual({ duration: '0.35s', easing: await probe(page, 'transition-timing-function', 'var(--ease-enter)') });
  // Where it comes from: the not-yet-on state, read with transitions off.
  const from = await c.evaluate(el => {
    const clone = el.cloneNode(true) as HTMLElement;
    clone.removeAttribute('data-on'); clone.style.transition = 'none';
    el.parentElement!.append(clone);
    const s = getComputedStyle(clone); const out = { opacity: s.opacity, transform: s.transform };
    clone.remove(); return out;
  });
  expect(from.opacity).toBe('0');
  expect(from.transform).toBe('matrix(1, 0, 0, 1, 0, 12)');
  await page.waitForTimeout(500);
  expect((await style(c, 'opacity')).opacity).toBe('1');
});

test('AC18 it stays 4000 ms, then fades out over 200 ms ease-exit and leaves the page', async ({ page }) => {
  const stage = live(page, 'enter');
  await stage.getByRole('button', { name: 'Oznacz jako widziane' }).click();
  await expect(card(stage)).toHaveCount(1);
  // The leaving look (no data-on) is 200 ms ease-exit.
  const leaving = await card(stage).evaluate(el => {
    const clone = el.cloneNode(true) as HTMLElement; clone.removeAttribute('data-on'); el.parentElement!.append(clone);
    const s = getComputedStyle(clone); const out = { d: s.transitionDuration, e: s.transitionTimingFunction }; clone.remove(); return out;
  });
  expect(leaving.d).toBe('0.2s, 0.2s');
  expect(leaving.e.split(/,(?![^(]*\))/)[0]!.trim()).toBe(await probe(page, 'transition-timing-function', 'var(--ease-exit)'));
  const gone = await msUntilGone(stage);
  expect(gone).toBeGreaterThan(4000);
  expect(gone).toBeLessThan(4000 + 200 + 700);
});

test('AC19 a new toast replaces the one on screen in place, and its 4 s start again', async ({ page }) => {
  const stage = live(page, 'replace');
  await stage.getByRole('button', { name: 'Oznacz jako widziane' }).click();
  await expect(card(stage)).toContainText('Oznaczono jako widziane.');
  await page.waitForTimeout(500); // at rest, not mid-rise
  const first = (await card(stage).boundingBox())!;
  await page.waitForTimeout(2000);
  await stage.getByRole('button', { name: 'Pokaż drugi nad pierwszym' }).click();
  await expect(card(stage)).toContainText('Przypięto 3 transakcje');
  await expect(card(stage)).toHaveCount(1);
  await page.waitForTimeout(100);
  const second = (await card(stage).boundingBox())!;
  expect(Math.abs(second.y + second.height - (first.y + first.height))).toBeLessThan(2);
  // Past the first toast's 4 s, the second is still there; it leaves about 4 s after it came.
  const gone = await msUntilGone(stage);
  expect(gone).toBeGreaterThan(3500);
  expect(gone).toBeLessThan(4000 + 900);
});

test('AC20 while an undo runs the timer stays paused', async ({ page }) => {
  const stage = live(page, 'undo-pause');
  await stage.getByRole('button', { name: 'Oznacz jako widziane' }).click();
  await expect(card(stage)).toHaveCount(1);
  await page.waitForTimeout(1000);
  await card(stage).getByRole('button', { name: 'Cofnij' }).click();
  await page.waitForTimeout(4500); // 5.5 s after it came: past the 4 s, the undo (6 s in the demo) still runs
  await expect(card(stage)).toHaveCount(1);
  await expect(card(stage).getByRole('button', { name: 'Cofnij' })).toBeDisabled();
});

test('AC21 the look: toast ground, radius-card, 12 × 14 padding, a 17 px toast-action icon or none, t-small 700 white, the action in toast-action', async ({ page }) => {
  const ground = await probe(page, 'background-color', 'var(--color-toast)');
  const action = await probe(page, 'color', 'var(--color-toast-action)');
  const radius = await probe(page, 'border-top-left-radius', 'var(--radius-card)');
  const small = await page.evaluate(() => { const p = document.createElement('div'); p.className = 't-small'; document.body.append(p); const s = getComputedStyle(p); const o = { size: s.fontSize, line: s.lineHeight }; p.remove(); return o; });
  for (const name of ['icon-check', 'icon-eye', 'icon-pin', 'icon-zap', 'icon-copy', 'icon-trash', 'no-icon', 'with-undo']) {
    const c = card(live(page, name));
    const s = await style(c, 'background-color', 'border-top-left-radius', 'padding-top', 'padding-left');
    expect(s['background-color'], name).toBe(ground);
    expect(s['border-top-left-radius'], name).toBe(radius);
    expect([s['padding-top'], s['padding-left']], name).toEqual(['12px', '14px']);
    const msg = await c.locator('span').filter({ hasText: /\S/ }).first().evaluate(el => { const s = getComputedStyle(el); return { size: s.fontSize, line: s.lineHeight, weight: s.fontWeight, color: s.color }; });
    expect(msg, name).toEqual({ size: small.size, line: small.line, weight: '700', color: 'rgb(255, 255, 255)' });
    const icons = c.locator(':scope > svg');
    if (name === 'no-icon') { expect(await icons.count(), name).toBe(0); continue; }
    if (name === 'with-undo') continue;
    const icon = await icons.first().evaluate(el => { const r = el.getBoundingClientRect(); return { w: r.width, h: r.height, color: getComputedStyle(el).color }; });
    expect(icon, name).toEqual({ w: 17, h: 17, color: action });
  }
  const undo = card(live(page, 'with-undo')).getByRole('button', { name: 'Cofnij' });
  expect((await style(undo, 'color')).color).toBe(action);
  expect(await undo.getAttribute('class')).toContain('press-toast');
});

test('the toast action takes a 44 px high tap target without changing the toast (standard „Interaction”)', async ({ page }) => {
  const c = card(live(page, 'with-undo'));
  const undo = c.getByRole('button', { name: 'Cofnij' });
  await c.scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollBy(0, 100)); // room above and below for the probes
  const b = (await undo.boundingBox())!;
  const cx = b.x + b.width / 2, cy = b.y + b.height / 2;
  for (const dy of [-21, 21]) {
    const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.closest('button')?.textContent ?? null, [cx, cy + dy]);
    expect(hit, `${dy} px from the middle`).toBe('Cofnij');
  }
  const outside = await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.closest('button')?.textContent ?? null, [cx, cy + 25]);
  expect(outside).not.toBe('Cofnij');
  // The card itself keeps its 12 px padding (its height did not grow for the target).
  expect((await style(c, 'padding-top'))['padding-top']).toBe('12px');
});

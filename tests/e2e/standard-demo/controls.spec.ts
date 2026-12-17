// Standard adoption A.4 — Switch and Segmented (AC32–AC34, AC40), from the criteria's words
// (.ai/specs/2026-11-08-finhub-standard-adoption.md), on the demo build.
import { expect, test, type Page } from '@playwright/test';
import { probe, style, transitionOf } from './_support/tokens';

test.beforeEach(async ({ page }) => {
  await page.goto('/login/standard/controls');
  await expect(page.locator('[data-standard-demo="controls"], main').first()).toBeVisible();
});

const state = (page: Page, name: string) => page.locator(`[data-demo-state="${name}"]`);

test('AC32 one switch: 52 × 32, a 24 px thumb, line off and accent on, thumb 350 ms ease-move, colour 200 ms', async ({ page }) => {
  const off = state(page, 'switch-off').getByRole('switch').first();
  const on = state(page, 'switch-on').getByRole('switch').first();
  await expect(off).toHaveAttribute('aria-checked', 'false');
  await expect(on).toHaveAttribute('aria-checked', 'true');
  for (const sw of [off, on]) {
    const box = (await sw.boundingBox())!;
    expect([Math.round(box.width), Math.round(box.height)]).toEqual([52, 32]);
    const thumb = (await sw.locator('> *').first().boundingBox())!;
    expect([Math.round(thumb.width), Math.round(thumb.height)]).toEqual([24, 24]);
  }
  expect((await style(off, 'background-color'))['background-color']).toBe(await probe(page, 'background-color', 'var(--color-line)'));
  expect((await style(on, 'background-color'))['background-color']).toBe(await probe(page, 'background-color', 'var(--color-accent)'));
  const ease = await probe(page, 'transition-timing-function', 'var(--ease-move)');
  const colour = await transitionOf(off, 'background-color');
  expect(colour).toEqual({ duration: '0.2s', easing: ease });
  const thumbMove = await transitionOf(off.locator('> *').first(), 'transform');
  expect(thumbMove).toEqual({ duration: '0.35s', easing: ease });
  // The thumb sits at the other end when on.
  const offThumb = (await off.locator('> *').first().boundingBox())!;
  const offBox = (await off.boundingBox())!;
  const onThumb = (await on.locator('> *').first().boundingBox())!;
  const onBox = (await on.boundingBox())!;
  expect(offThumb.x - offBox.x).toBeLessThan(onThumb.x - onBox.x);
});

test('AC32 toggling flips aria-checked and the colour; there is no 44 × 26 switch in the demo', async ({ page }) => {
  const sw = state(page, 'switch-toggle').getByRole('switch').first();
  const before = await sw.getAttribute('aria-checked');
  await sw.click();
  await expect(sw).not.toHaveAttribute('aria-checked', before!);
  for (const s of await page.getByRole('switch').all()) {
    const b = (await s.boundingBox())!;
    expect([Math.round(b.width), Math.round(b.height)]).toEqual([52, 32]);
  }
});

test('AC40 a disabled switch is at opacity 0.4 with no colour of its own', async ({ page }) => {
  const disabled = state(page, 'switch-disabled').getByRole('switch');
  expect(await disabled.count()).toBeGreaterThan(0);
  for (const sw of await disabled.all()) {
    await expect(sw).toBeDisabled();
    const s = await style(sw, 'opacity', 'background-color');
    expect(s.opacity).toBe('0.4');
    const checked = (await sw.getAttribute('aria-checked')) === 'true';
    expect(s['background-color']).toBe(await probe(page, 'background-color', checked ? 'var(--color-accent)' : 'var(--color-line)'));
  }
});

test('AC33 segmented: segment-track track, 3 px padding, radius-control; unchosen t-small 500 ink-muted; chosen on surface, ink 700, no shadow', async ({ page }) => {
  const group = state(page, 'segmented').getByRole('radiogroup').first();
  const track = await style(group, 'background-color', 'padding-top', 'padding-left', 'border-top-left-radius');
  expect(track['background-color']).toBe(await probe(page, 'background-color', 'var(--color-segment-track)'));
  expect(track['padding-top']).toBe('3px');
  expect(track['padding-left']).toBe('3px');
  expect(track['border-top-left-radius']).toBe(await probe(page, 'border-top-left-radius', 'var(--radius-control)'));
  const small = await page.evaluate(() => { const p = document.createElement('div'); p.className = 't-small'; document.body.append(p); const s = getComputedStyle(p); const o = { size: s.fontSize, line: s.lineHeight }; p.remove(); return o; });
  const chosen = group.getByRole('radio', { checked: true });
  const unchosen = group.getByRole('radio', { checked: false }).first();
  const u = await style(unchosen, 'font-size', 'line-height', 'font-weight', 'color');
  expect(u['font-size']).toBe(small.size);
  expect(u['font-weight']).toBe('500');
  expect(u.color).toBe(await probe(page, 'color', 'var(--color-ink-muted)'));
  const c = await style(chosen, 'font-weight', 'color');
  expect(c['font-weight']).toBe('700');
  expect(c.color).toBe(await probe(page, 'color', 'var(--color-ink)'));
  // The chosen ground: a surface element behind the chosen segment, with the segment radius and no shadow.
  const cb = (await chosen.boundingBox())!;
  const ground = await group.evaluate((g, box) => {
    const surfaceProbe = document.createElement('div'); surfaceProbe.style.background = 'var(--color-surface)'; document.body.append(surfaceProbe);
    const surface = getComputedStyle(surfaceProbe).backgroundColor; surfaceProbe.remove();
    const radiusProbe = document.createElement('div'); radiusProbe.style.borderRadius = 'var(--radius-segment)'; document.body.append(radiusProbe);
    const radius = getComputedStyle(radiusProbe).borderTopLeftRadius; radiusProbe.remove();
    const hit = [...g.querySelectorAll<HTMLElement>('*'), g].find(el => {
      const s = getComputedStyle(el); const r = el.getBoundingClientRect();
      return s.backgroundColor === surface && Math.abs(r.x - box.x) < 2 && Math.abs(r.width - box.width) < 2;
    });
    if (!hit) return null;
    const s = getComputedStyle(hit);
    return { shadow: s.boxShadow, radius: s.borderTopLeftRadius, want: radius };
  }, cb);
  expect(ground, 'a surface ground under the chosen segment').not.toBeNull();
  expect(ground!.shadow).toBe('none');
  expect(ground!.radius).toBe(ground!.want);
});

test('AC34 choosing another segment slides the ground to it over 350 ms ease-move', async ({ page }) => {
  const group = state(page, 'segmented').getByRole('radiogroup').first();
  const ground = group.locator('[aria-hidden="true"]').first();
  expect(await transitionOf(ground, 'transform')).toEqual({ duration: '0.35s', easing: await probe(page, 'transition-timing-function', 'var(--ease-move)') });
  const name = (await group.getByRole('radio', { checked: false }).first().textContent())!;
  const target = group.getByRole('radio', { name });
  await target.click();
  await expect(target).toHaveAttribute('aria-checked', 'true');
  await page.waitForTimeout(600);
  const g = (await ground.boundingBox())!;
  const t = (await target.boundingBox())!;
  expect(Math.abs(g.x - t.x)).toBeLessThan(2);
});

test('AC34 the route case: a control mounted with its ground at the previous segment, then sliding to the new one', async ({ page }) => {
  const demo = state(page, 'segmented-from');
  const buttons = demo.getByRole('button');
  await buttons.first().click();
  const group = demo.getByRole('radiogroup').first();
  const ground = group.locator('[aria-hidden="true"]').first();
  const chosen = group.getByRole('radio', { checked: true });
  // Right after mount the ground is not yet under the chosen segment (it starts at the previous one) …
  const xs: number[] = [];
  for (let i = 0; i < 6; i++) { xs.push((await ground.boundingBox())!.x); await page.waitForTimeout(60); }
  await page.waitForTimeout(500);
  const end = (await ground.boundingBox())!.x;
  const target = (await chosen.boundingBox())!.x;
  expect(Math.abs(end - target)).toBeLessThan(2);
  // … and it moved on its way there.
  expect(new Set(xs.map(x => Math.round(x))).size).toBeGreaterThan(1);
});

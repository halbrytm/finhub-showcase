// Standard adoption A.5 — Button, Field, Card (AC39–AC45), from the criteria's words, on the demo build.
import { expect, test, type Page } from '@playwright/test';
import { probe, style } from './_support/tokens';

test.beforeEach(async ({ page }) => { await page.goto('/login/standard/button-field-card'); });

const state = (page: Page, name: string) => page.locator(`[data-demo-state="${name}"]`);
const utility = (page: Page, cls: string) => page.evaluate(c => {
  const p = document.createElement('div'); p.className = c; document.body.append(p);
  const s = getComputedStyle(p); const o = { size: s.fontSize, line: s.lineHeight, weight: s.fontWeight }; p.remove(); return o;
}, cls);
const colour = (page: Page, token: string, prop = 'background-color') => probe(page, prop, `var(--color-${token})`);

test('AC39 the primary: 48 px, radius-card, accent fill, white t-strong; pressed shows accent-pressed at once and nothing moves', async ({ page }) => {
  const b = state(page, 'button-primary').getByRole('button');
  await b.scrollIntoViewIfNeeded(); // the demo's autofocused field scrolls the page on load
  const box = (await b.boundingBox())!;
  expect(Math.round(box.height)).toBe(48);
  const strong = await utility(page, 't-strong');
  const s = await style(b, 'border-top-left-radius', 'background-color', 'color', 'font-size', 'line-height', 'font-weight', 'transition-duration');
  expect(s['border-top-left-radius']).toBe(await probe(page, 'border-top-left-radius', 'var(--radius-card)'));
  expect(s['background-color']).toBe(await colour(page, 'accent'));
  expect(s.color).toBe('rgb(255, 255, 255)');
  expect([s['font-size'], s['line-height'], s['font-weight']]).toEqual([strong.size, strong.line, strong.weight]);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  const pressed = await b.evaluate(el => ({ bg: getComputedStyle(el).backgroundColor, r: el.getBoundingClientRect() }));
  expect(pressed.bg).toBe(await colour(page, 'accent-pressed'));
  expect([pressed.r.x, pressed.r.y, pressed.r.width, pressed.r.height].map(Math.round)).toEqual([box.x, box.y, box.width, box.height].map(Math.round));
  await page.mouse.move(2, 2); await page.mouse.up();
});

test('AC39 the small button: 36 px, radius-control, t-small at 600; every variant of Button/README is there', async ({ page }) => {
  const small = await utility(page, 't-small');
  for (const name of ['small-primary', 'small-secondary']) {
    const b = state(page, `button-${name}`).getByRole('button');
    expect(Math.round((await b.boundingBox())!.height), name).toBe(36);
    const s = await style(b, 'border-top-left-radius', 'font-size', 'font-weight');
    expect(s['border-top-left-radius'], name).toBe(await probe(page, 'border-top-left-radius', 'var(--radius-control)'));
    expect([s['font-size'], s['font-weight']], name).toEqual([small.size, '600']);
  }
  for (const v of ['primary', 'ink', 'secondary', 'outline', 'text', 'destructive-text', 'destructive']) {
    await expect(state(page, `button-${v}`).getByRole('button'), v).toBeVisible();
  }
  expect((await style(state(page, 'button-destructive').getByRole('button'), 'background-color'))['background-color']).toBe(await colour(page, 'warning-ink'));
  expect((await style(state(page, 'button-ink').getByRole('button'), 'background-color'))['background-color']).toBe(await colour(page, 'ink'));
});

test('AC40 a disabled control is at opacity 0.4 with no colour of its own', async ({ page }) => {
  for (const v of ['primary', 'ink', 'secondary', 'outline', 'small-primary', 'text', 'destructive']) {
    const on = state(page, `button-${v}`).getByRole('button');
    const off = state(page, `button-${v}-disabled`).getByRole('button');
    await expect(off, v).toBeDisabled();
    const a = await style(on, 'background-color', 'color');
    const b = await style(off, 'background-color', 'color', 'opacity');
    expect(b.opacity, v).toBe('0.4');
    expect([b['background-color'], b.color], v).toEqual([a['background-color'], a.color]);
  }
  const field = state(page, 'field-disabled');
  const ops = await field.locator('input').evaluate(el => {
    let o = 1; for (let n: Element | null = el; n; n = n.parentElement) o *= Number(getComputedStyle(n).opacity); return o;
  });
  expect(ops).toBeCloseTo(0.4, 5);
});

test('AC41 a text field: 48 px, surface, 1 px line border, radius-control, 14 px sides, 16 px text and placeholder, focus turns the border accent with no transition', async ({ page }) => {
  const input = state(page, 'field-empty').locator('input');
  const box = input.locator('xpath=..');
  expect(Math.round((await box.boundingBox())!.height)).toBe(48);
  const s = await style(box, 'background-color', 'border-top-width', 'border-top-color', 'border-top-left-radius', 'padding-left', 'padding-right', 'transition-duration');
  expect(s['background-color']).toBe(await colour(page, 'surface'));
  expect(s['border-top-width']).toBe('1px');
  expect(s['border-top-color']).toBe(await colour(page, 'line', 'border-top-color'));
  expect(s['border-top-left-radius']).toBe(await probe(page, 'border-top-left-radius', 'var(--radius-control)'));
  expect([s['padding-left'], s['padding-right']]).toEqual(['14px', '14px']);
  expect((await style(input, 'font-size'))['font-size']).toBe('16px');
  const ph = await input.evaluate(el => { const s = getComputedStyle(el, '::placeholder'); return { size: s.fontSize, color: s.color }; });
  expect(ph.size).toBe('16px');
  expect(ph.color).toBe(await colour(page, 'ink-muted', 'color'));
  await input.focus();
  const f = await style(box, 'border-top-color', 'transition-duration');
  expect(f['border-top-color']).toBe(await colour(page, 'accent', 'border-top-color'));
  expect((f['transition-duration'] ?? '').split(',').every(d => d.trim() === '0s')).toBe(true);
});

test('AC42 a refused value: border and message in warning-ink, the message in t-caption at 600', async ({ page }) => {
  const refused = state(page, 'field-refused');
  const box = refused.locator('input').locator('xpath=..');
  expect((await style(box, 'border-top-color'))['border-top-color']).toBe(await colour(page, 'warning-ink', 'border-top-color'));
  const msg = refused.getByText('Wpisz kwotę, np. 12,50');
  const caption = await utility(page, 't-caption');
  const m = await style(msg, 'color', 'font-size', 'font-weight');
  expect(m.color).toBe(await colour(page, 'warning-ink', 'color'));
  expect([m['font-size'], m['font-weight']]).toEqual([caption.size, '600']);
  // Under the field.
  expect((await msg.boundingBox())!.y).toBeGreaterThan((await box.boundingBox())!.y);
});

test('AC43 the label is t-label above the field; an amount is t-title left with „zł” in t-body 600 ink-muted; in a table it is right-aligned', async ({ page }) => {
  const label = await utility(page, 't-label');
  const filled = state(page, 'field-filled');
  const l = filled.locator('label');
  const ls = await style(l, 'font-size', 'font-weight');
  expect([ls['font-size'], ls['font-weight']]).toEqual([label.size, label.weight]);
  expect((await l.boundingBox())!.y).toBeLessThan((await filled.locator('input').boundingBox())!.y);
  const title = await utility(page, 't-title');
  const amount = state(page, 'field-amount');
  const a = await style(amount.locator('input'), 'font-size', 'font-weight', 'text-align');
  expect([a['font-size'], a['font-weight'], a['text-align']]).toEqual([title.size, title.weight, 'left']);
  const zl = amount.getByText('zł', { exact: true });
  const body = await utility(page, 't-body');
  const z = await style(zl, 'font-size', 'font-weight', 'color');
  expect([z['font-size'], z['font-weight'], z.color]).toEqual([body.size, '600', await colour(page, 'ink-muted', 'color')]);
  expect((await zl.boundingBox())!.x).toBeGreaterThan((await amount.locator('input').boundingBox())!.x);
  expect((await style(state(page, 'field-table-amount').locator('input'), 'text-align'))['text-align']).toBe('right');
});

test('AC44 the search field is the text field with a 16 px search icon in ink-muted', async ({ page }) => {
  const search = state(page, 'field-search');
  const box = search.locator('input').locator('xpath=..');
  expect(Math.round((await box.boundingBox())!.height)).toBe(48);
  const icon = await box.locator('svg').first().evaluate(el => { const r = el.getBoundingClientRect(); return { w: r.width, h: r.height, c: getComputedStyle(el).color }; });
  expect(icon).toEqual({ w: 16, h: 16, c: await colour(page, 'ink-muted', 'color') });
  const plain = await style(state(page, 'field-empty').locator('input').locator('xpath=..'), 'border-top-left-radius', 'background-color');
  const s = await style(box, 'border-top-left-radius', 'background-color');
  expect(s).toEqual(plain);
});

test('AC45 one card style: surface ground, 1 px card-line border, radius-card', async ({ page }) => {
  const want = {
    bg: await colour(page, 'surface'),
    border: await colour(page, 'card-line', 'border-top-color'),
    radius: await probe(page, 'border-top-left-radius', 'var(--radius-card)'),
  };
  for (const name of ['card-bank', 'card-lines', 'card-details', 'card-balance']) {
    const card = state(page, name).locator('.rounded-card').first();
    const s = await style(card, 'background-color', 'border-top-color', 'border-top-width', 'border-top-left-radius');
    expect({ bg: s['background-color'], border: s['border-top-color'], radius: s['border-top-left-radius'] }, name).toEqual(want);
    expect(s['border-top-width'], name).toBe('1px');
  }
});

test('AC41 a focused text field shows its accent border only, no outline ring (/pm-cpo 2026-11-09: iOS treats every tap as focus-visible)', async ({ page }) => {
  const input = state(page, 'field-empty').locator('input');
  await input.click();
  await expect(input).toBeFocused();
  for (const el of [input, input.locator('xpath=..')]) {
    const s = await style(el, 'outline-style', 'outline-width');
    expect(s['outline-style'] === 'none' || s['outline-width'] === '0px', JSON.stringify(s)).toBe(true);
  }
});

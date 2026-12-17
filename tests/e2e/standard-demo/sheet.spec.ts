// A.1: expectations come from AC10–AC16 and Sheet/README.md, not the implementation.
import { expect, test, type Page } from '@playwright/test';

const DEMO = '/login/standard/sheet';
async function open(page: Page, state = 'plain', settle = true) {
  await page.locator(`[data-demo-trigger="${state}"]`).click();
  await expect(page.locator('dialog[open]')).toHaveCount(1);
  if (settle) await page.waitForTimeout(550);
  return page.locator('dialog');
}
async function token(page: Page, property: string, value: string, className = '') {
  return page.evaluate(({ property, value, className }) => {
    const probe = document.createElement('div');
    probe.className = className;
    probe.style.setProperty(property, value);
    document.body.append(probe);
    const out = getComputedStyle(probe).getPropertyValue(property);
    probe.remove();
    return out;
  }, { property, value, className });
}
async function motion(page: Page) {
  return page.locator('dialog').evaluate(el => [null, '::backdrop'].map(pseudo => {
    const s = getComputedStyle(el, pseudo);
    return { duration: s.animationDuration, easing: s.animationTimingFunction, color: s.backgroundColor, opacity: s.opacity };
  }));
}
// Suppress motion events, not timers: closing must not rely on animationend/transitionend.
async function suppressMotionEvents(page: Page) {
  await page.evaluate(() => {
    for (const type of ['animationend', 'transitionend', 'animationcancel', 'transitioncancel']) {
      window.addEventListener(type, event => event.stopImmediatePropagation(), true);
    }
  });
}

test.beforeEach(async ({ page }) => {
  await page.goto(DEMO);
  await expect(page.locator('[data-standard-demo="sheet"]')).toBeVisible();
});

test('AC10 dim fades to backdrop; sheet starts below the viewport; both use 500 ms ease-enter', async ({ page }) => {
  const dialog = await open(page, 'plain', false);
  const styles = await motion(page);
  for (const s of styles) {
    expect(s.duration).toBe(await token(page, 'animation-duration', 'var(--duration-slow)'));
    expect(s.duration).toBe('0.5s');
    expect(s.easing).toBe(await token(page, 'animation-timing-function', 'var(--ease-enter)'));
  }
  // Seek the actual animation to time zero, rather than hoping a screenshot catches its first frame.
  const start = await dialog.evaluate(el => {
    const animations = document.getAnimations();
    for (const a of animations) { a.pause(); a.currentTime = 0; }
    return { top: el.getBoundingClientRect().top, viewport: innerHeight, dimOpacity: getComputedStyle(el, '::backdrop').opacity };
  });
  expect(start.top).toBeGreaterThanOrEqual(start.viewport);
  expect(start.dimOpacity).toBe('0');
  await dialog.evaluate(() => { for (const a of document.getAnimations()) a.finish(); });
  await page.waitForTimeout(550);
  const end = (await motion(page))[1]!;
  expect(end.color).toBe(await token(page, 'background-color', 'var(--color-backdrop)'));
  expect(end.opacity).toBe('1');
});

test('AC11 exit reverses over 350 ms ease-exit and unmounts only after the duration, without motion events', async ({ page }) => {
  await open(page);
  await suppressMotionEvents(page);
  const result = await page.evaluate(async () => {
    const dialog = document.querySelector('dialog')!;
    const start = performance.now();
    const removed = new Promise<number>(resolve => {
      const observer = new MutationObserver(() => {
        if (!dialog.isConnected) { observer.disconnect(); resolve(performance.now() - start); }
      });
      observer.observe(document.body, { subtree: true, childList: true });
    });
    dialog.querySelector<HTMLButtonElement>('[data-track="month-cancel"]')!.click();
    // React flushes the closing attribute before the next animation frame.
    await new Promise(requestAnimationFrame);
    const styles = [null, '::backdrop'].map(p => {
      const s = getComputedStyle(dialog, p);
      return { duration: s.animationDuration, easing: s.animationTimingFunction };
    });
    const fromTop = dialog.getBoundingClientRect().top;
    for (const animation of document.getAnimations()) { animation.pause(); animation.currentTime = 349; }
    const exit = { top: dialog.getBoundingClientRect().top, viewport: innerHeight, opacity: Number(getComputedStyle(dialog, '::backdrop').opacity), fromTop };
    await new Promise(r => setTimeout(r, 220));
    const presentDuringExit = dialog.isConnected && dialog.open;
    return { styles, exit, presentDuringExit, removedMs: await removed };
  });
  for (const s of result.styles) {
    expect(s.duration).toBe('0.35s');
    expect(s.duration).toBe(await token(page, 'animation-duration', 'var(--duration-base)'));
    expect(s.easing).toBe(await token(page, 'animation-timing-function', 'var(--ease-exit)'));
  }
  expect(result.exit.top).toBeGreaterThan(result.exit.fromTop);
  expect(result.exit.top).toBeGreaterThanOrEqual(result.exit.viewport);
  expect(result.exit.opacity).toBeLessThan(0.01);
  expect(result.presentDuringExit).toBe(true);
  expect(result.removedMs).toBeGreaterThanOrEqual(330);
  expect(result.removedMs).toBeLessThan(700);
});

test('AC2/AC11 reduced motion zeros sheet and backdrop and still completes close', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page, 'plain', false);
  for (const s of await motion(page)) expect(s.duration).toBe('0s');
  await suppressMotionEvents(page);
  const start = Date.now();
  await page.getByRole('button', { name: 'Anuluj', exact: true }).click();
  await expect(page.locator('dialog')).toHaveCount(0);
  expect(Date.now() - start).toBeLessThan(330);
});

test('AC12 ground, corners, shadow, gutters, handle, title and card hairlines match the standard', async ({ page }) => {
  const d = await open(page, 'content');
  const look = await d.evaluate(el => {
    const s = getComputedStyle(el), inner = el.firstElementChild!;
    const handle = inner.firstElementChild!, h = getComputedStyle(handle), r = handle.getBoundingClientRect();
    const title = getComputedStyle(el.querySelector('h2')!);
    const lines = [...el.querySelectorAll('li')].flatMap(li => {
      const style = getComputedStyle(li);
      return [{ color: style.borderTopColor, width: style.borderTopWidth }, { color: style.borderBottomColor, width: style.borderBottomWidth }].filter(border => parseFloat(border.width) > 0);
    });
    return {
      bg: s.backgroundColor, corners: [s.borderTopLeftRadius, s.borderTopRightRadius], shadow: s.boxShadow,
      gutters: [getComputedStyle(inner).paddingLeft, getComputedStyle(inner).paddingRight],
      handle: { width: r.width, height: r.height, top: r.top - el.getBoundingClientRect().top, bg: h.backgroundColor, radius: h.borderRadius },
      title: [title.fontSize, title.lineHeight, title.fontWeight, title.letterSpacing],
      lines,
    };
  });
  expect(look.bg).toBe(await token(page, 'background-color', 'var(--color-canvas)'));
  expect(look.corners).toEqual(Array(2).fill(await token(page, 'border-radius', 'var(--radius-sheet)')));
  expect(look.shadow).toBe(await token(page, 'box-shadow', '', 'shadow-sheet'));
  expect(look.gutters).toEqual(['16px', '16px']);
  expect(look.handle).toEqual({ width: 40, height: 4, top: 9, bg: await token(page, 'background-color', 'var(--color-line)'), radius: await token(page, 'border-radius', 'var(--radius-xs)') });
  expect(look.title).toEqual(await Promise.all(['font-size', 'line-height', 'font-weight', 'letter-spacing'].map(p => token(page, p, '', 't-headline'))));
  expect(look.lines).toEqual([{ color: await token(page, 'border-top-color', 'var(--color-line)'), width: '1px' }]);
});

for (const method of ['dim', 'Escape', 'Anuluj', 'finished action']) {
  test(`AC13 closes on ${method}`, async ({ page }) => {
    await open(page);
    if (method === 'dim') await page.touchscreen.tap(10, 50);
    else if (method === 'Escape') await page.keyboard.press('Escape');
    else await page.getByRole('button', { name: method === 'Anuluj' ? 'Anuluj' : 'Odblokuj', exact: true }).click();
    await expect(page.locator('dialog')).toHaveCount(0);
  });
}

test('AC13 primitive demo exposes a working × close', async ({ page }) => {
  // A confirmation has no × of its own; look for the separate anatomy anywhere in the demo.
  const states = await page.locator('[data-demo-trigger]').evaluateAll(elements => elements.map(el => el.getAttribute('data-demo-trigger')!));
  let demonstrated = false;
  for (const state of states) {
    const d = await open(page, state);
    const x = d.locator('button').filter({ hasText: /^(×|✕)$/ }).or(d.getByRole('button', { name: /^(Zamknij|Zamknij arkusz)$/ }));
    if (await x.count()) {
      await expect(x).toHaveCount(1);
      await x.click();
      await expect(d).toHaveCount(0);
      demonstrated = true;
      break;
    }
    if (state === 'busy') await d.locator('[data-demo-end-busy]').click();
    await d.getByRole('button', { name: 'Anuluj', exact: true }).click();
    await expect(d).toHaveCount(0);
  }
  expect(demonstrated, 'No demo state exposes the primitive × close path').toBe(true);
});

test('AC13 busy blocks dim, repeated Escape and cancel', async ({ page }) => {
  const d = await open(page, 'busy');
  await expect(d.getByRole('button', { name: 'Anuluj' })).toBeDisabled();
  await page.touchscreen.tap(10, 50);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(450);
  await expect(d).toHaveAttribute('open', '');
  await d.locator('[data-demo-end-busy]').click();
  await d.getByRole('button', { name: 'Anuluj' }).click();
  await expect(d).toHaveCount(0);
});

test('AC13 busy blocks individual dim and Escape requests spaced apart', async ({ page }) => {
  const d = await open(page, 'busy');
  await page.touchscreen.tap(10, 50);
  await page.waitForTimeout(400);
  await expect(d).toHaveAttribute('open', '');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  await expect(d).toHaveAttribute('open', '');
  await d.locator('[data-demo-end-busy]').click();
  await d.getByRole('button', { name: 'Anuluj' }).click();
  await expect(d).toHaveCount(0);
});

test('AC13 error stays visible inside the open sheet', async ({ page }) => {
  await open(page, 'error');
  await expect(page.locator('dialog').getByRole('alert')).toContainText('Nie udało się zapisać');
  await page.waitForTimeout(450);
  await expect(page.locator('dialog[open]')).toHaveCount(1);
});

for (const sequence of ['dim twice during rise', 'Escape twice', 'Escape then dim']) {
  test(`AC14 adversarial ${sequence} does not stick or close early`, async ({ page }) => {
    await open(page, 'plain', !sequence.includes('rise'));
    const start = Date.now();
    if (sequence.includes('rise')) {
      await page.touchscreen.tap(10, 50); await page.touchscreen.tap(10, 50);
    } else {
      await page.keyboard.press('Escape');
      if (sequence === 'Escape twice') await page.keyboard.press('Escape');
      else await page.touchscreen.tap(10, 50);
    }
    await expect(page.locator('dialog')).toHaveCount(0);
    expect(Date.now() - start).toBeGreaterThanOrEqual(330);
    // Exactly-one callback is additionally asserted directly in Vitest, not inferred from absence.
    await open(page);
    await expect(page.locator('dialog[open]')).toHaveCount(1);
  });
}

test('AC15 simulated keyboard shrinks visual viewport: sheet lifts, caps height, field stays above it, restores', async ({ page }) => {
  const d = await open(page, 'field');
  await d.getByRole('textbox').focus();
  const expected = await page.evaluate(() => {
    const vp = visualViewport!;
    const height = innerHeight - 300;
    Object.defineProperties(vp, { height: { configurable: true, value: height }, offsetTop: { configurable: true, value: 0 }, scale: { configurable: true, value: 1 } });
    vp.dispatchEvent(new Event('resize'));
    return { bottom: '300px', cap: `${Math.floor(height * 0.92)}px`, keyboardTop: height };
  });
  await expect(d).toHaveAttribute('data-keyboard', '');
  const fit = await d.evaluate(el => ({ bottom: (el as HTMLElement).style.getPropertyValue('--sheet-bottom'), cap: getComputedStyle(el).maxHeight, bottomEdge: el.getBoundingClientRect().bottom, fieldBottom: el.querySelector('input')!.getBoundingClientRect().bottom }));
  expect(fit.bottom).toBe(expected.bottom);
  expect(fit.cap).toBe(expected.cap);
  expect(fit.bottomEdge).toBeLessThanOrEqual(expected.keyboardTop + 1);
  expect(fit.fieldBottom).toBeLessThanOrEqual(expected.keyboardTop);
  await page.evaluate(() => { Object.defineProperty(visualViewport!, 'height', { configurable: true, value: innerHeight }); visualViewport!.dispatchEvent(new Event('resize')); });
  await expect(d).not.toHaveAttribute('data-keyboard');
});

for (const state of ['plain', 'content', 'destructive', 'busy', 'error', 'field']) {
  test(`AC16 ${state} confirm fill and pressed look`, async ({ page }, testInfo) => {
    const d = await open(page, state);
    await page.screenshot({ path: testInfo.outputPath(`sheet-demo-${state}.png`) });
    if (state === 'busy') await d.locator('[data-demo-end-busy]').click();
    const button = d.locator('[data-track="month-confirm"]');
    const color = state === 'destructive' ? 'warning-ink' : 'accent';
    const pressed = state === 'destructive' ? 'warning-pressed' : 'accent-pressed';
    expect(await button.evaluate(el => getComputedStyle(el).backgroundColor)).toBe(await token(page, 'background-color', `var(--color-${color})`));
    const box = (await button.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    expect(await button.evaluate(el => getComputedStyle(el).backgroundColor)).toBe(await token(page, 'background-color', `var(--color-${pressed})`));
    // Release outside the button, so this check doesn't invoke the action.
    await page.mouse.move(5, 50); await page.mouse.up();
  });
}

test('focus stays in the modal through Tab, then returns to its trigger', async ({ page }) => {
  const d = await open(page);
  for (let i = 0; i < 7; i++) {
    // This WebKit wraps Tab through <body> even on a plain page with no dialog (A.1 round 2, measured by the
    // implementer; /cto's change): body is allowed, any control of the page behind the sheet is not.
    const focus = await d.evaluate(el => ({ inside: el.contains(document.activeElement) || document.activeElement === document.body, active: document.activeElement?.outerHTML.slice(0, 180) }));
    expect(focus.inside, `Tab ${i}: ${focus.active}`).toBe(true);
    await page.keyboard.press('Tab');
  }
});

test('after close focus returns to the trigger and the page is usable', async ({ page }) => {
  const d = await open(page);
  await page.keyboard.press('Escape');
  await expect(d).toHaveCount(0);
  await expect(page.locator('[data-demo-trigger="plain"]')).toBeFocused();
  await open(page, 'field');
});

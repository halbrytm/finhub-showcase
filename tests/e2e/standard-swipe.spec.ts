// Standard adoption A.3 — the live swipe on a transaction row (AC30, AC31), written from the criteria's words
// (.ai/specs/2026-11-08-finhub-standard-adoption.md). The swipe thresholds themselves stay covered by
// transakcje.spec.ts's gesture tests.
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  STATE_PATHS, bankRow, connect, fixtures, gotoHydrated, newSince, previousMonth, resetHousehold, row, warsawToday,
} from "./_support";

const sql = connect();
const MONTH = previousMonth(warsawToday().slice(0, 7));
const PREFIX = "invented-standard-swipe";
test.use({ storageState: STATE_PATHS.member });
test.afterAll(async () => { await sql.end(); });

test.beforeAll(async () => {
  await resetHousehold();
  await newSince(sql, fixtures().member.id);
  await bankRow(sql, `${PREFIX}-new`, { date: `${MONTH}-12` });
});

async function pointer(target: Locator, type: string, x: number, y = 300) {
  await target.evaluate((el, e) => el.dispatchEvent(new PointerEvent(e.type, {
    bubbles: true, isPrimary: true, button: 0, pointerId: 11, pointerType: "touch", clientX: e.x, clientY: e.y,
  })), { type, x, y });
}

async function start(page: Page) {
  await gotoHydrated(page, `/transakcje?miesiac=${MONTH}&q=${PREFIX}`);
  const target = row(page, `${PREFIX}-new`);
  await target.scrollIntoViewIfNeeded();
  await target.evaluate((el) => { el.setPointerCapture = () => {}; });
  return target;
}

function face(target: Locator) {
  return target.locator(":scope > div.press-row");
}

async function token(page: Page, prop: "transitionTimingFunction" | "animationTimingFunction", value: string) {
  return page.evaluate(([p, v]) => {
    const probe = document.createElement("div");
    (probe.style as unknown as Record<string, string>)[p] = v;
    document.body.append(probe);
    const out = (getComputedStyle(probe) as unknown as Record<string, string>)[p];
    probe.remove();
    return out;
  }, [prop, value] as const);
}

test("AC30 a released row's face returns to 0 over duration-base with ease-enter, under the panel it uncovered", async ({ page }) => {
  const target = await start(page);
  // 50 px right: past the 10 px slop, short of the 72 px commit, so the release only returns the face.
  await pointer(target, "pointerdown", 150);
  await pointer(target, "pointermove", 200);
  await expect(face(target)).toHaveCSS("transform", /matrix\(1, 0, 0, 1, 50, 0\)/);
  await pointer(target, "pointerup", 200);
  const look = await face(target).evaluate((el) => {
    const s = getComputedStyle(el);
    return { duration: s.transitionDuration, easing: s.transitionTimingFunction, property: s.transitionProperty };
  });
  expect(look.property).toBe("transform");
  expect(look.duration).toBe("0.35s");
  expect(look.easing).toBe(await token(page, "transitionTimingFunction", "var(--ease-enter)"));
  // Mid-return the panel is still under the face (no empty hole while it slides back) …
  await expect(target.locator('[data-swipe-panel="seen"]')).toBeVisible();
  // … and the face ends at rest, and the panel goes, once the return is over.
  await expect(face(target)).toHaveCSS("transform", "none");
  await expect(target.locator("[data-swipe-panel]")).toHaveCount(0, { timeout: 2000 });
  // Nothing was committed: the row is still new.
  await expect(target).toHaveAttribute("data-new", "true");
});

test("AC31 the panels: eye for Widziane, message-square for Komentarz, 22 px, t-caption at 700 white, fading in over 200 ms", async ({ page }) => {
  const target = await start(page);
  const caption = await page.evaluate(() => {
    const probe = document.createElement("div");
    probe.className = "t-caption";
    document.body.append(probe);
    const s = getComputedStyle(probe);
    const out = { size: s.fontSize, line: s.lineHeight };
    probe.remove();
    return out;
  });
  for (const [kind, label, dx, icon] of [
    ["seen", "Widziane", 50, "eye"],
    ["comment", "Komentarz", -50, "message-square"],
  ] as const) {
    await pointer(target, "pointerdown", 200);
    await pointer(target, "pointermove", 200 + dx);
    const panel = target.locator(`[data-swipe-panel="${kind}"]`);
    await expect(panel).toBeVisible();
    await expect(panel).toContainText(label);
    const look = await panel.evaluate((el) => {
      const s = getComputedStyle(el);
      const svg = el.querySelector("svg")!;
      const r = svg.getBoundingClientRect();
      return {
        size: s.fontSize, line: s.lineHeight, weight: s.fontWeight, color: s.color,
        icon: [r.width, r.height], geometry: svg.innerHTML,
        animation: { name: s.animationName, duration: s.animationDuration },
      };
    });
    expect(look.size, kind).toBe(caption.size);
    expect(look.line, kind).toBe(caption.line);
    expect(look.weight, kind).toBe("700");
    expect(look.color, kind).toBe("rgb(255, 255, 255)");
    expect(look.icon, kind).toEqual([22, 22]);
    expect(look.animation.duration, kind).toBe("0.2s");
    expect(look.animation.name, kind).not.toBe("none");
    // lucide's eye has a pupil circle; its message-square is one path and no circle.
    if (icon === "eye") expect(look.geometry, kind).toContain("<circle");
    else expect(look.geometry, kind).not.toContain("<circle");
    await pointer(target, "pointerup", 200 + dx);
    await expect(target.locator("[data-swipe-panel]")).toHaveCount(0, { timeout: 2000 });
  }
});

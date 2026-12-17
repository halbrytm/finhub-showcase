import { describe, expect, test } from "vitest";
import { accountLabel } from "../../src/lib/transakcje/accounts.ts";
import { fitSheet } from "../../src/lib/sheet/viewport-fit.ts";

describe("phone bug B1: account names never use the bank's account-name field", () => {
  test.each([
    ["Lazur", "current", "Lazur"],
    ["Lazur", "card", "Lazur · karta"],
    ["Orbita", "current", "Orbita"],
    ["Orbita", "card", "Orbita"],
    ["Invented Credit Union", "current", "Invented Credit Union"],
    [null, "current", "Nieznane konto"],
  ] as const)("%s / %s is shown as %s", (bank, kind, expected) => {
    expect(accountLabel(bank, kind)).toBe(expected);
  });
});

describe("phone bug B2: visual viewport and keyboard", () => {
  test("a panned visible area ends exactly where the sheet ends", () => {
    const layoutHeight = 852;
    const visualHeight = 500;
    const visualOffsetTop = 38;
    const fit = fitSheet({ layoutHeight, visualHeight, visualOffsetTop, scale: 1 });
    expect(fit.keyboardUp).toBe(true);
    if (!fit.keyboardUp) return;
    expect(layoutHeight - fit.bottom).toBe(visualOffsetTop + visualHeight);
    expect(fit.height).toBeGreaterThan(0);
    expect(fit.height).toBeLessThanOrEqual(visualHeight);
  });

  test("closing the keyboard restores the plain layout", () => {
    expect(fitSheet({ layoutHeight: 852, visualHeight: 852, visualOffsetTop: 0, scale: 1 }))
      .toEqual({ keyboardUp: false });
  });

  test("pinch zoom is not mistaken for a keyboard", () => {
    expect(fitSheet({ layoutHeight: 852, visualHeight: 400, visualOffsetTop: 30, scale: 2 }))
      .toEqual({ keyboardUp: false });
  });

  test.each([
    { layoutHeight: 0, visualHeight: 400, visualOffsetTop: 0, scale: 1 },
    { layoutHeight: -852, visualHeight: 400, visualOffsetTop: 0, scale: 1 },
    { layoutHeight: 852, visualHeight: -400, visualOffsetTop: 0, scale: 1 },
    { layoutHeight: 852, visualHeight: 0, visualOffsetTop: 0, scale: 1 },
    { layoutHeight: 852, visualHeight: 400, visualOffsetTop: -10, scale: 1 },
    { layoutHeight: 852, visualHeight: 400, visualOffsetTop: 0, scale: 0 },
    { layoutHeight: Number.NaN, visualHeight: 400, visualOffsetTop: 0, scale: 1 },
    { layoutHeight: 852, visualHeight: Number.POSITIVE_INFINITY, visualOffsetTop: 0, scale: 1 },
    { layoutHeight: 852, visualHeight: 400, visualOffsetTop: 0, scale: Number.NaN },
  ])("invalid geometry never reports a keyboard: %j", (measurements) => {
    expect(fitSheet(measurements)).toEqual({ keyboardUp: false });
  });
});

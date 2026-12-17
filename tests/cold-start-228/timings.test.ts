/**
 * #228 step 1, M1–M2 (/cto, light tier): a cold `app_opened` carries where the open waited, from the browser's own
 * timing entries, as whole milliseconds; the catalogue keeps exactly those properties on `app_opened` and nowhere else.
 * Every value is invented.
 */
import { describe, expect, it } from "vitest";
import { coldTimings, stamp } from "../../supabase/functions/_shared/usage/cold-timings.ts";
import { sanitize } from "../../supabase/functions/_shared/usage/sanitize.ts";

const NAV = {
  requestStart: 120.4,
  responseStart: 1610.6,
  responseEnd: 1702.2,
  domInteractive: 2100.5,
  domContentLoadedEventEnd: 2140.49,
  transferSize: 18_000,
};
const KEYS = ["request_ms", "response_ms", "html_ms", "dom_ms", "dcl_ms", "js_ms", "html_cached"];

describe("M1: the cold-open stages", () => {
  it("reads every navigation stage rounded to whole ms, and the latest script that ended before ready", () => {
    const resources = [
      { initiatorType: "script", responseEnd: 2600.7 },
      { initiatorType: "script", responseEnd: 2900.2 },
      { initiatorType: "script", responseEnd: 4100 }, // after ready: not part of getting to the first screen
      { initiatorType: "css", responseEnd: 3500 }, // not a script
      { initiatorType: "fetch", responseEnd: 3600 },
    ];
    expect(coldTimings(NAV, resources, 3800)).toEqual({
      request_ms: 120, response_ms: 1611, html_ms: 1702, dom_ms: 2101, dcl_ms: 2140, js_ms: 2900, html_cached: false,
    });
  });

  it("html_cached is true exactly when the document's transferSize is 0, and absent when the browser gives none", () => {
    expect(coldTimings({ ...NAV, transferSize: 0 }, [], 3000).html_cached).toBe(true);
    expect(coldTimings({ ...NAV, transferSize: undefined }, [], 3000)).not.toHaveProperty("html_cached");
    expect(coldTimings({ ...NAV, transferSize: Number.NaN }, [], 3000)).not.toHaveProperty("html_cached");
  });

  it("never sends NaN, a negative or a browser's 0-for-not-applicable; a missing entry sends nothing", () => {
    const bad = { requestStart: 0, responseStart: Number.NaN, responseEnd: -5, domInteractive: Infinity, domContentLoadedEventEnd: undefined };
    expect(coldTimings(bad, [{ initiatorType: "script", responseEnd: 0 }, { initiatorType: "script", responseEnd: -1 }], 3000)).toEqual({});
    expect(coldTimings(undefined, [], 3000)).toEqual({});
    for (const value of [0, -1, Number.NaN, Infinity, "12", null, undefined]) expect(stamp(value)).toBeUndefined();
    expect(stamp(0.4)).toBe(0);
    expect(stamp(7.5)).toBe(8);
  });

  it("every value it can return is a whole number ≥ 0 or a bool, under one of the seven names", () => {
    const out = coldTimings(NAV, [{ initiatorType: "script", responseEnd: 10.5 }], 3000);
    for (const [key, value] of Object.entries(out)) {
      expect(KEYS).toContain(key);
      if (key === "html_cached") expect(typeof value).toBe("boolean");
      else expect(Number.isInteger(value) && (value as number) >= 0).toBe(true);
    }
  });
});

describe("M2: the catalogue keeps the stages on app_opened only", () => {
  const stages = { request_ms: 120, response_ms: 1611, html_ms: 1702, dom_ms: 2101, dcl_ms: 2140, js_ms: 2900, html_cached: false };

  it("app_opened keeps all seven next to kind and ready_ms", () => {
    const kept = sanitize("app_opened", { kind: "cold", ready_ms: 3800, ...stages });
    expect(kept).not.toBeNull();
    expect(kept).toMatchObject({ kind: "cold", ready_ms: 3800, ...stages });
  });

  it("another navigation event drops them", () => {
    const kept = sanitize("screen_viewed", { screen: "/", via: "reload", ready_ms: 3800, glint_shown: false, ...stages });
    expect(kept).not.toBeNull();
    for (const key of KEYS) expect(kept).not.toHaveProperty(key);
  });

  it("a wrong type is dropped, not passed on", () => {
    const kept = sanitize("app_opened", { kind: "cold", ready_ms: 3800, html_ms: "1702", html_cached: "yes" });
    expect(kept).not.toHaveProperty("html_ms");
    expect(kept).not.toHaveProperty("html_cached");
  });
});

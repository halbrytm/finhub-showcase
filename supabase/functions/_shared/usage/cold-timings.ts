// What a cold open of the app waited on (#228, `.ai/design/usage-events.md` §2 `app_opened`): the
// stages of the page load, in whole milliseconds from navigation start, read from the browser's
// Navigation Timing and Resource Timing entries. Pure: the caller reads `performance` and passes the
// entries in, so the rule lives in one place and runs under Vitest as well as in the browser.

/** The fields of a `PerformanceNavigationTiming` this reads; every one may be missing. */
export interface NavigationTimingLike {
  requestStart?: number;
  responseStart?: number;
  responseEnd?: number;
  domInteractive?: number;
  domContentLoadedEventEnd?: number;
  transferSize?: number;
}

/** The fields of a `PerformanceResourceTiming` this reads. */
export interface ResourceTimingLike {
  initiatorType?: string;
  responseEnd?: number;
}

export interface ColdTimings {
  request_ms?: number;
  response_ms?: number;
  html_ms?: number;
  dom_ms?: number;
  dcl_ms?: number;
  js_ms?: number;
  html_cached?: boolean;
}

/**
 * A timestamp as a property, or absent. The browser reports 0 for "did not happen / not applicable"
 * (a cached response's `requestStart`, a `domContentLoadedEventEnd` that has not fired yet), so a
 * value that is not a finite number above 0 is left out rather than sent as 0; one that is above 0
 * is rounded to whole milliseconds, which may give 0 and is sent. Never NaN, never negative.
 */
export function stamp(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  return Math.round(value);
}

/**
 * The cold-open stages. `readyAt` is the moment `ready_ms` was taken (ms since navigation start): a
 * script that finished loading after it is not part of getting to the first screen. `js_ms` is the
 * latest `responseEnd` among resources a `<script>` element fetched (`initiatorType` "script").
 */
export function coldTimings(
  navigation: NavigationTimingLike | undefined,
  resources: readonly ResourceTimingLike[],
  readyAt: number,
): ColdTimings {
  const out: ColdTimings = {};
  if (navigation !== undefined) {
    const fields = {
      request_ms: stamp(navigation.requestStart),
      response_ms: stamp(navigation.responseStart),
      html_ms: stamp(navigation.responseEnd),
      dom_ms: stamp(navigation.domInteractive),
      dcl_ms: stamp(navigation.domContentLoadedEventEnd),
    };
    for (const [key, value] of Object.entries(fields)) {
      if (value !== undefined) out[key as keyof typeof fields] = value;
    }
    if (typeof navigation.transferSize === "number" && Number.isFinite(navigation.transferSize) && navigation.transferSize >= 0) {
      out.html_cached = navigation.transferSize === 0;
    }
  }
  let latest = 0;
  for (const resource of resources) {
    if (resource.initiatorType !== "script") continue;
    const end = resource.responseEnd;
    if (typeof end !== "number" || !Number.isFinite(end) || end <= 0 || end > readyAt) continue;
    if (end > latest) latest = end;
  }
  const js = stamp(latest);
  if (js !== undefined) out.js_ms = js;
  return out;
}

import { after } from "next/server";
import { cache } from "react";
import { createTiming, type Timing } from "./stages";

// The timing of the one request being rendered (#228): a layout, a page and the helpers they call
// share it through React's per-request `cache`, the way `sessionStep` is shared. Outside a render
// (a Server Action, a unit test) `cache` does not share, and the collector made here is dropped
// unwritten.
const requestTiming = cache((): Timing => createTiming());

/** `run`, with the time its promise takes recorded under `stage` in this request's timing. It
 * returns the promise `run` returned; if the timing itself fails, `run` is simply called. */
export function timed<T>(stage: string, run: () => Promise<T>): Promise<T> {
  let timing: Timing | null = null;
  try {
    timing = requestTiming();
  } catch {
    // no timing for this call
  }
  return timing ? timing.time(stage, run) : run();
}

/** Writes this request's timing line for `path` (and sends the PostHog event, `posthog.ts`) once the
 * response has been sent, so that it holds every stage including the streamed ones. Register it first
 * thing: `after` also runs when the render redirects or throws. Outside a request `after` throws, and
 * then nothing is written. */
export function logAfterResponse(path: string): void {
  try {
    const timing = requestTiming();
    after(() => timing.emit("home_render_timing", path));
  } catch {
    // no timing line for this request
  }
}

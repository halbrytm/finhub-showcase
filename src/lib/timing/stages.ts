// Server-side timing of one request's awaited steps (#228). It measures and changes nothing: no
// behaviour of the code it wraps, no data in what it writes. The one thing it writes is a single
// console line of stage names and milliseconds, which Vercel's runtime logs keep (for one hour), and
// the same numbers as one PostHog event (`posthog.ts`), which is kept.
//
// What may appear in that line: the event name, the route path, `cold`, the instance's age, stage
// names, milliseconds. Never a user, household, amount, name, query result, cookie or header.
// Nothing here may throw: a failure in the timing is dropped, the wrapped step runs as it would have.

import { sendTiming } from "./posthog";

// When this module (and so this function instance) was loaded, and whether any request has been timed
// since. A module-level flag, so a warm instance reports `cold: false` for every request after the first.
const loadedAt = Date.now();
let served = false;

export type TimingEvent = "home_render_timing" | "proxy_timing";

type Stage = { stage: string; at_ms: number; ms: number };

export type Timing = {
  /** Runs `run` and records how long its promise took to settle, from when `run` was called. Returns
   * the very promise `run` returned, so what the caller awaits, and how it fails, is unchanged. */
  time<T>(stage: string, run: () => Promise<T>): Promise<T>;
  /** Writes the one line for this request and starts sending the PostHog event. Only the first call
   * writes. The promise settles when the send has, never rejects, and need not be awaited: hand it to
   * `after` to keep the invocation alive until the send is done. */
  emit(event: TimingEvent, path: string): Promise<void>;
};

function clock(): number {
  try {
    return performance.now();
  } catch {
    return 0;
  }
}

/** A collector for one request. The first one an instance creates is the cold one. */
export function createTiming(): Timing {
  const cold = !served;
  served = true;
  const start = clock();
  const stages: Stage[] = [];
  let emitted = false;

  return {
    time(stage, run) {
      const began = clock();
      const promise = run(); // a synchronous throw of `run` is the caller's, as before
      try {
        const done = () => {
          try {
            const ended = clock();
            stages.push({
              stage,
              at_ms: Math.round(began - start),
              ms: Math.round(ended - began),
            });
          } catch {
            // dropped: timing never throws
          }
        };
        promise.then(done, done); // a separate branch: `promise` itself is untouched
      } catch {
        // `run` returned something that is not a promise (a test double): nothing to time
      }
      return promise;
    },
    emit(event, path) {
      if (emitted) return Promise.resolve();
      emitted = true;
      try {
        const total = Math.round(clock() - start);
        const record = {
          event,
          cold,
          instance_age_ms: Date.now() - loadedAt,
          total_ms: total,
          stages: [...stages].sort((a, b) => a.at_ms - b.at_ms),
        };
        console.info(
          JSON.stringify({
            event,
            path,
            cold: record.cold,
            instance_age_ms: record.instance_age_ms,
            total_ms: record.total_ms,
            stages: record.stages,
          }),
        );
        return sendTiming(record);
      } catch {
        // dropped: timing never throws
        return Promise.resolve();
      }
    },
  };
}

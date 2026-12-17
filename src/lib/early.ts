// Two helpers for reads that one render starts before it needs them, so that independent reads go
// out together instead of one after another (#114). Nothing here caches across requests: every
// value lives in an object one render creates and drops.

/** `promise`, marked as handled now. A read started early and awaited only after other awaits would
 * otherwise, if it failed first, be an unhandled rejection in between — which Node may treat as
 * fatal. Awaiting the returned promise still throws its error. */
export function early<T>(promise: Promise<T>): Promise<T> {
  promise.catch(() => undefined);
  return promise;
}

/** `read`, started at the first call and shared by every later one: two loaders of one render that
 * ask the same question share one request. The promise is marked handled (`early`). */
export function once<T>(read: () => Promise<T>): () => Promise<T> {
  let started: Promise<T> | null = null;
  return () => {
    started ??= early(read());
    return started;
  };
}

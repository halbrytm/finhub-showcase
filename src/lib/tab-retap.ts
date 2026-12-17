// A tap on the tab of the screen on display (#142): by default the tab bar scrolls the screen to its
// top. A screen whose top is not what the tap must show takes the tap instead. Transakcje does, when it
// does not hold the current month — the stream opened at an older month, or one month that is not the
// current one (/pm-cpo, 2026-10-24: a re-tap on Transakcje always goes to the current month) — and
// re-opens itself at the current month, keeping its search and filters.
//
// Browser-only state, like `place-memory.ts`: the screen on display registers, the tab bar asks.

interface Taker {
  path: string;
  /** Takes the tap and returns `true`, or returns `false` and leaves it to the tab bar. */
  take: () => boolean;
}

let taker: Taker | null = null;

/** The screen at `path` may take a re-tap of its tab; the returned function unregisters it (only if it
 * is still the one registered). */
export function takeTabRetap(path: string, take: () => boolean): () => void {
  const entry: Taker = { path, take };
  taker = entry;
  return () => {
    if (taker === entry) taker = null;
  };
}

/** The tab bar: whether the screen at `path` took the re-tap of its tab. */
export function tabRetapTaken(path: string): boolean {
  return taker !== null && taker.path === path && taker.take();
}

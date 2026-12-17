// The timing of the loading glint (package 1 task 1b, frame P1; visual contract
// `.ai/design/loading-glint-prompt.md`). Pure: the timers are passed in, so the rules can be tested
// without a browser.
//
// A navigation that waits on the server calls `setPending(true)`; the glint shows nothing for the
// first `SHOW_AFTER_MS`, so a fast navigation never flashes it; it then fades in and sweeps until
// `setPending(false)`, and fades out over `FADE_OUT_MS`. A second `true` while it is already shown
// (or fading out) changes nothing visible: the sweep is not restarted — last tap wins, one glint.
//
//   idle ──pending──▶ waiting ──100 ms──▶ shown ──done──▶ leaving ──150 ms──▶ idle
//                        │ done (under 100 ms)              ▲ pending again: back to shown
//                        ▼
//                      idle (nothing was ever shown)

export const SHOW_AFTER_MS = 100;
export const FADE_OUT_MS = 150;

export type GlintPhase = "idle" | "waiting" | "shown" | "leaving";

export type GlintTimers = {
  set(callback: () => void, ms: number): unknown;
  clear(handle: unknown): void;
};

const BROWSER_TIMERS: GlintTimers = {
  set: (callback, ms) => setTimeout(callback, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export type GlintController = {
  setPending(pending: boolean): void;
  phase(): GlintPhase;
  /** Cancels the timer that is running; the phase is left as it is. */
  dispose(): void;
};

export function createGlintController(
  onPhase: (phase: GlintPhase) => void,
  timers: GlintTimers = BROWSER_TIMERS,
): GlintController {
  let phase: GlintPhase = "idle";
  let handle: unknown = null;

  function go(next: GlintPhase) {
    if (next === phase) return;
    phase = next;
    onPhase(next);
  }

  function cancel() {
    if (handle === null) return;
    timers.clear(handle);
    handle = null;
  }

  function after(ms: number, next: GlintPhase) {
    handle = timers.set(() => {
      handle = null;
      go(next);
    }, ms);
  }

  return {
    setPending(pending) {
      if (pending) {
        if (phase === "idle") {
          go("waiting");
          after(SHOW_AFTER_MS, "shown");
        } else if (phase === "leaving") {
          cancel();
          go("shown");
        }
        return;
      }
      if (phase === "waiting") {
        cancel();
        go("idle");
      } else if (phase === "shown") {
        go("leaving");
        after(FADE_OUT_MS, "idle");
      }
    },
    phase: () => phase,
    dispose: cancel,
  };
}

"use client";

import { useEffect, useRef, useState } from "react";
import { useNavigationActions, useNavigationState } from "@/components/navigation-provider";
import { createGlintController, type GlintController, type GlintPhase } from "@/lib/navigation/loading-glint";

// The loading glint (package 1 task 1b, frame P1 `gCTlQ`; visual contract
// `.ai/design/loading-glint-prompt.md`): a 2 px track fixed under the status bar, a ~120 px accent
// segment sweeping left to right while a navigation waits on the server. It never shifts layout, takes
// no taps, and sits above the pinned bar. The old screen stays as it is: no dimming, no skeleton.
//
// The timing (100 ms before it appears, 150 ms fade-out, one glint however many taps) is
// `lib/navigation/loading-glint.ts`; the look is the `.loading-glint` rules in `globals.css`. The
// element stays mounted so that it can fade; it is hidden from assistive tech unless it is shown.
export function LoadingGlint() {
  // A navigation that waits, or a tap held until the server answers (`useHeldWait`, #119).
  const { busy, waiting } = useNavigationState();
  const pending = busy || waiting;
  const [phase, setPhase] = useState<GlintPhase>("idle");
  const controller = useRef<GlintController | null>(null);

  useEffect(() => {
    const created = createGlintController(setPhase);
    controller.current = created;
    return () => {
      created.dispose();
      controller.current = null;
      setPhase("idle");
    };
  }, []);

  useEffect(() => {
    controller.current?.setPending(pending);
  }, [pending]);

  const actions = useNavigationActions();
  const shown = phase === "shown";
  useEffect(() => { actions?.reportGlint(shown); }, [shown, actions]);
  return (
    <div
      data-loading-glint=""
      data-phase={phase}
      role="progressbar"
      aria-label={shown ? "Ładowanie" : undefined}
      aria-busy={shown ? true : undefined}
      aria-hidden={shown ? undefined : true}
      className="loading-glint"
    >
      <div className="loading-glint-segment" />
    </div>
  );
}

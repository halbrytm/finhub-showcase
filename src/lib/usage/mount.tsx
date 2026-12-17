"use client";

import { use, useEffect } from "react";
import { startUsage } from "./client";

// Starts usage events for the signed-in member (#120), once per visit, from the `(app)` layout. It
// sends nothing itself (screen events are wired in part B) and renders nothing.
//
// `posthog-js` is loaded after the first screen is shown: once the page has finished loading, at the
// browser's next idle moment (`requestIdleCallback`, or a zero timeout where Safari lacks it).
export function UsageMount({ person }: { person: Promise<string | null> }) {
  const name = use(person);

  useEffect(() => {
    let idle: number | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const begin = () => void startUsage(name);
    const schedule = () => {
      if (typeof window.requestIdleCallback === "function") idle = window.requestIdleCallback(begin);
      else timer = setTimeout(begin, 0);
    };

    if (document.readyState === "complete") schedule();
    else window.addEventListener("load", schedule, { once: true });
    return () => {
      window.removeEventListener("load", schedule);
      if (idle !== undefined) window.cancelIdleCallback(idle);
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [name]);

  return null;
}

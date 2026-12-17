"use client";

import { useCallback, useEffect, useRef } from "react";
import type { EventName } from "@shared/usage/catalogue.ts";
import { countBucket, hoursBucket, scrollBucket } from "@shared/usage/buckets.ts";
import { coldTimings, type ColdTimings } from "@shared/usage/cold-timings.ts";
import { routeTemplate } from "@shared/usage/routes.ts";
import { track } from "./client";

// Only coordinates and timing are retained, never the tapped element's content. Capture runs before
// React's handlers; an async action takes its own snapshot before awaiting its write.
let readyAt = 0;
let tap: Record<string, unknown> = {};
export function screenReady(): void { readyAt = performance.now(); }
export function actionContext(): Record<string, unknown> { return { ...tap }; }
export function trackAction(name: EventName, props: Record<string, unknown> = {}, context = actionContext()): void {
  track(name, { ...context, ...props });
}
export function elapsed(start: number): number { return Math.max(0, Math.round(performance.now() - start)); }
export function currentScreen(): string { return routeTemplate(window.location.pathname); }

/** §0's action context at `target`; `clientY` is `null` for a keyboard activation (no `tap_zone`). */
function contextAt(target: EventTarget | null, clientY: number | null): Record<string, unknown> {
  let scroll = window.scrollY;
  for (let node = target instanceof Element ? target : null; node !== null; node = node.parentElement) {
    if (node.scrollHeight > node.clientHeight && /auto|scroll/.test(getComputedStyle(node).overflowY)) {
      scroll = node.scrollTop;
      break;
    }
  }
  return {
    scrolled_before: scrollBucket(Math.max(0, scroll)),
    ms_since_ready: Math.max(0, Math.round(performance.now() - readyAt)),
    // Keyboard activation has no pointer coordinate: omit rather than guess.
    ...(clientY !== null ? { tap_zone: clientY < window.innerHeight / 3 ? "top" : clientY < window.innerHeight * 2 / 3 ? "middle" : "bottom" } : {}),
  };
}

/** A gesture that ends without a click (the savings chart's swipe, #163) records its own action context
 * from the pointer that ended it, as a click's capture does. */
export function notePointerAction(event: { target: EventTarget | null; clientY: number }): void {
  tap = contextAt(event.target, event.clientY);
}

export function listenForActions(): () => void {
  if (!process.env.NEXT_PUBLIC_POSTHOG_KEY) return () => undefined;
  let target: Element | null = null;
  let times: number[] = [];
  let sent = false;
  const capture = (event: MouseEvent) => {
    tap = contextAt(event.target, event.detail > 0 ? event.clientY : null);
    if (event.detail === 0) return;
    let element = event.target instanceof Element ? event.target : null;
    element = element?.closest("[data-track]") ?? null;
    const now = performance.now();
    if (element === null || element !== target || times.length === 0 || now - times.at(-1)! > 1000) {
      target = element;
      times = [];
      sent = false;
    }
    times = times.filter((time) => now - time <= 1000);
    if (times.length === 0) sent = false;
    times.push(now);
    if (element !== null && times.length >= 3 && !sent) {
      sent = true;
      const context = actionContext();
      const name = element.getAttribute("data-track");
      const screen = currentScreen();
      // The third tap's own handler runs first.
      queueMicrotask(() => trackAction("repeated_tap", { target: name, screen }, context));
    }
  };
  document.addEventListener("click", capture, true);
  return () => document.removeEventListener("click", capture, true);
}

/** #228: where a cold open waited, from the browser's own timing entries; absent entries send nothing. */
function loadTimings(): ColdTimings {
  try {
    const [navigation] = performance.getEntriesByType("navigation");
    return coldTimings(navigation as PerformanceNavigationTiming | undefined, performance.getEntriesByType("resource") as PerformanceResourceTiming[], performance.now());
  } catch {
    return {};
  }
}

const LAST_OPEN = "finhub.usage.last-open";
export function trackOpen(kind: "cold" | "resume", ready_ms: number): void {
  if (!process.env.NEXT_PUBLIC_POSTHOG_KEY) return;
  let hours: ReturnType<typeof hoursBucket> = null;
  try {
    const previous = localStorage.getItem(LAST_OPEN);
    if (previous !== null) hours = hoursBucket((Date.now() - Number(previous)) / 3_600_000);
    localStorage.setItem(LAST_OPEN, String(Date.now()));
  } catch { /* Storage can be unavailable; the unknown age stays absent. */ }
  track("app_opened", { kind, ready_ms, ...(hours === null ? {} : { hours_since_last: hours }), ...(kind === "cold" ? loadTimings() : {}) });
}

/** One result per visit, including Back/swipe/tab departures. React StrictMode's effect rehearsal
 * is cancelled by the next setup before the deferred cleanup can send an abandonment. */
export function useUsageFlow(
  flow: "split" | "pair" | "cash_new" | "cash_edit" | "balance_update",
  steps?: number,
  // Properties of the flow itself, sent with either outcome (`balance_update`'s `from`, „Added 2026-10-24”).
  extra?: Record<string, unknown>,
  // Properties sent with `abandoned` only: `split`'s `changed` („CZĘŚCI”, added 2026-11-20).
  abandon?: Record<string, unknown>,
) {
  const visit = useRef<{ start: number; ended: boolean; generation: number; steps?: number } | null>(null);
  const extraProps = useRef(extra);
  const abandonProps = useRef(abandon);
  useEffect(() => { extraProps.current = extra; abandonProps.current = abandon; });
  useEffect(() => {
    const state = visit.current === null || visit.current.ended
      ? (visit.current = { start: performance.now(), ended: false, generation: 0 })
      : visit.current;
    state.generation += 1;
    const generation = state.generation;
    const leave = () => {
      if (state.ended) return;
      state.ended = true;
      trackAction("flow_ended", { flow, outcome: "abandoned", duration_ms: elapsed(state.start), ...(flow === "split" && state.steps !== undefined ? { steps: countBucket(state.steps) } : {}), ...(flow === "cash_new" || flow === "cash_edit" ? { with_comment: false } : {}), ...extraProps.current, ...abandonProps.current });
    };
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      queueMicrotask(() => { if (state.generation === generation) leave(); });
    };
  }, [flow]);
  useEffect(() => { if (visit.current !== null) visit.current.steps = steps; }, [steps]);
  // `saved` carries the flow's own properties, such as the cash flows' `with_comment` (#143).
  return (context = actionContext(), emit = true, saved: Record<string, unknown> = {}) => {
    const state = visit.current;
    if (state === null || state.ended) return;
    state.ended = true;
    if (!emit) return;
    trackAction("flow_ended", { flow, outcome: "saved", duration_ms: elapsed(state.start), ...(flow === "split" && steps !== undefined ? { steps: countBucket(steps) } : {}), ...extraProps.current, ...saved }, context);
  };
}

/** The value is used only to detect a newly displayed error, never sent. */
export function useUsageError(value: unknown, kind: "load" | "save" | "sync_stale" | "sync_failed" | "sync_limit" | "offline" = "save"): void {
  const previous = useRef<unknown>(null);
  useEffect(() => {
    if (value && value !== previous.current) track("error_shown", { screen: currentScreen(), kind });
    previous.current = value;
  }, [value, kind]);
}

export function useSelectionUsage(selected: ReadonlySet<string> | null) {
  const state = useRef<{ count: number | null; generation: number }>({ count: null, generation: 0 });
  useEffect(() => {
    if (selected === null && state.current.count !== null) {
      trackAction("multi_select_ended", { outcome: "cancelled", selected: countBucket(state.current.count) });
    }
    state.current.count = selected?.size ?? null;
  }, [selected]);
  useEffect(() => {
    const visit = state.current;
    const generation = ++visit.generation;
    return () => {
      const context = actionContext();
      queueMicrotask(() => {
        if (visit.generation !== generation || visit.count === null) return;
        trackAction("multi_select_ended", { outcome: "cancelled", selected: countBucket(visit.count) }, context);
        visit.count = null;
      });
    };
  }, []);
  return useCallback((outcome: "categorised" | "marked_own" | "other_action" | "cancelled", context = actionContext()) => {
    if (state.current.count === null) return;
    trackAction("multi_select_ended", { outcome, selected: countBucket(state.current.count) }, context);
    state.current.count = null;
  }, []);
}

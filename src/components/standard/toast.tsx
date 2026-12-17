"use client";

import { useEffect, useRef, useState, type Ref } from "react";
import { createPortal } from "react-dom";
import { IconGeometry, type IconName } from "@/components/icons";
import { useUsageError } from "@/lib/usage/actions";

// The Toast primitive (standard adoption, A.2; `.ai/design/standard/project/components/Toast/README.md`).
// One sentence about what already happened, with „Cofnij” where it can be undone. It replaces the
// `UndoToast` of the category drawer and the timers its four callers kept.
//
// It owns its own life. A caller hands it the toast it wants on screen, or `null`:
//   - it rises 12 px into place while fading in (`duration-base`, `ease-enter`, AC17), stays
//     `TOAST_DWELL_MS`, then fades out (`duration-fast`, `ease-exit`) and takes itself off the page
//     (AC18). The close waits for the duration token on a timer, never for an animation event (AC2),
//     and for nothing under reduced motion.
//   - a different `id` while one is on screen replaces it in place: the words change, nothing moves,
//     and the dwell starts again (AC19). Handing it `null` plays the exit with the last words.
//   - the dwell is paused while `phase` is `undoing` (AC20) and counted again from the start when the
//     phase changes, as the callers' own timers did. A toast with `lasting` has no dwell: it stays
//     for as long as the caller shows it (the plan grid's failed save, which waits for „Ponów”).
//   - `onDone(id)` fires once, when the dwell ends, so the caller can drop what it holds.
//
// The look is AC21: `toast` ground, `radius-card`, 12 × 14 px padding, a 17 px icon in `toast-action`
// naming what happened (or none when it cannot be undone), the message in `t-small` at 700 in white,
// the action in `toast-action` with the `press-toast` halo, 10 px above the tab bar and 14 px from the
// sides. The motion lives in `toast.css`.
//
// The floor: a pinned bar at the bottom of the screen that sits above the tab bar (the item form's
// „Zapisz pozycję”) carries `data-toast-floor`. While a toast is up, the host measures the highest top
// edge among the visible floors and the tab bar and stands 10 px above it, so the toast never covers a
// pinned action. With no floor on the page it stands where it always did.

/** How long a toast stays on screen before it fades: 4 s for every toast (AC18, the standard's Toast README „Time”). */
export const TOAST_DWELL_MS = 4000;

/** What a toast says happened: tick, eye, pin, zap, copy, trash (AC21). */
export type ToastIcon = Extract<IconName, "check" | "eye" | "pin" | "zap" | "copy" | "trash-2">;
/** The two marks a failed toast may carry: a refusal and no connection (frame ED7 `jxOE2`). */
export type ToastFailedIcon = Extract<IconName, "circle-x" | "wifi-off">;
export type ToastId = number | string;

export interface ToastContent {
  /** A different id is a different toast: it replaces the one on screen in place. */
  id: ToastId;
  message: string;
  /** `undoing` pauses the dwell and disables Cofnij; `failed` shows the failure's words, with „Ponów” if `retry` is given. */
  phase?: "idle" | "undoing" | "failed";
  /** Drawn at the left in `toast-action`; none when the toast cannot be undone. Not drawn in the failed phase. */
  icon?: ToastIcon | null;
  /** Drawn at the left in white in the failed phase only. */
  failedIcon?: ToastFailedIcon;
  /** Cofnij: absent when there is nothing to undo. */
  onUndo?: () => void;
  /** A failed save that can be sent again: „Ponów” at the right, in the failed phase only. `track` is
   * the button's `data-track` name (`_shared/usage/catalogue.ts`). */
  retry?: { track: string; onRetry: () => void };
  /** No dwell: the toast stays for as long as the caller shows it. */
  lasting?: boolean;
}

/** A duration token on the element, in ms; 0 when it cannot be read. */
function tokenMs(element: Element, name: string): number {
  const raw = getComputedStyle(element).getPropertyValue(name).trim();
  const value = parseFloat(raw);
  if (!Number.isFinite(value)) return 0;
  if (raw.endsWith("ms")) return value;
  return raw.endsWith("s") ? value * 1000 : 0;
}

/** The bars the toast keeps clear of: the tab bar, and any pinned bar that marks itself as a floor. */
const TAB_BAR = 'nav[aria-label="Nawigacja główna"]';
const FLOOR = "[data-toast-floor]";

/** The host's `bottom` in px so that it clears the tab bar and the highest visible floor; `null` when the page has neither. */
function floorOffset(): number | null {
  const tops: number[] = [];
  for (const element of document.querySelectorAll(FLOOR)) {
    const rect = element.getBoundingClientRect();
    if (rect.height > 0) tops.push(rect.top);
  }
  // The tab bar is measured too, not taken from `--spacing-tab-bar`: on a phone with a home indicator the
  // bar is 60 px plus the inset, so the token plus the inset would stand the toast 20 px above it (/cto, B1).
  const tabBar = document.querySelector(TAB_BAR)?.getBoundingClientRect();
  if (tabBar !== undefined && tabBar.height > 0) tops.push(tabBar.top);
  if (tops.length === 0) return null;
  return Math.max(0, window.innerHeight - Math.min(...tops));
}

/** How long the exit takes: `--duration-fast`, and nothing under reduced motion. */
function exitMs(element: Element | null): number {
  if (element === null) return 0;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return 0;
  return tokenMs(element, "--duration-fast");
}

function Glyph({ name, className }: { name: IconName; className: string }) {
  return (
    <svg
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <IconGeometry name={name} />
    </svg>
  );
}

/**
 * The toast's body, with no placement and no life: the host below puts it above the tab bar and times it.
 * `on` is the resting state; without it the card sits 12 px low and clear (`toast.css`). The demo draws
 * resting cards side by side with it.
 */
export function ToastCard({
  toast,
  on,
  leaving = false,
  ref,
}: {
  toast: ToastContent;
  on: boolean;
  /** Fading out: no longer announced and takes no taps. */
  leaving?: boolean;
  ref?: Ref<HTMLDivElement>;
}) {
  const failed = toast.phase === "failed";
  const icon = failed ? null : (toast.icon ?? null);
  return (
    <div
      ref={ref}
      role={leaving ? undefined : failed ? "alert" : "status"}
      aria-hidden={leaving ? true : undefined}
      inert={leaving}
      data-on={on ? "" : undefined}
      className="toast-card flex items-center gap-[var(--space-10)] rounded-card bg-toast px-[var(--space-14)] py-[var(--space-12)] text-white"
    >
      {icon !== null && <Glyph name={icon} className="shrink-0 text-toast-action" />}
      {failed && toast.failedIcon !== undefined && <Glyph name={toast.failedIcon} className="shrink-0 text-white" />}
      <span className="t-small min-w-0 flex-1 font-bold! break-words">{toast.message}</span>
      {!failed && toast.onUndo !== undefined && (
        <button
          type="button"
          data-track="undo"
          onClick={toast.onUndo}
          disabled={toast.phase === "undoing"}
          className="toast-action press-toast t-small relative -my-2 shrink-0 px-1 py-2 font-bold! text-toast-action focus-ring focus-ring-toast disabled:opacity-[var(--opacity-disabled)]"
        >
          Cofnij
        </button>
      )}
      {failed && toast.retry !== undefined && (
        <button
          type="button"
          data-track={toast.retry.track}
          onClick={toast.retry.onRetry}
          className="toast-action press-toast t-small relative -my-2 shrink-0 px-1 py-2 font-bold! text-toast-action focus-ring focus-ring-toast"
        >
          Ponów
        </button>
      )}
    </div>
  );
}

/**
 * The host: always rendered by the caller, draws nothing until it is given a toast. `inBody` puts it in
 * `document.body` (the category drawers' provider does); otherwise it sits where it is rendered, fixed
 * to the viewport either way.
 */
export function Toast({
  toast,
  onDone,
  inBody = false,
}: {
  /** The toast to show, or `null` for none. */
  toast: ToastContent | null;
  /** The dwell ended: the caller drops its copy. Receives the id of the toast that ended. */
  onDone?: (id: ToastId) => void;
  inBody?: boolean;
}) {
  const card = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  // The last toast handed over, drawn again while it fades out after the caller let go of it.
  const [last, setLast] = useState<ToastContent | null>(toast);
  // On the page, whether wanted or fading out.
  const [mounted, setMounted] = useState(false);
  const [entered, setEntered] = useState(false);
  // The id whose dwell ended; the toast leaves even if the caller keeps holding it.
  const [expired, setExpired] = useState<ToastId | null>(null);
  const onDoneRef = useRef(onDone);

  const wanted = toast !== null && toast.id !== expired;
  const id = toast?.id ?? null;
  const phase = toast?.phase;
  const lasting = toast?.lasting === true;

  if (toast !== null && toast !== last) setLast(toast);
  if (toast === null && expired !== null) setExpired(null);

  useEffect(() => {
    onDoneRef.current = onDone;
  }, [onDone]);

  // Rising in: the card is drawn first clear and 12 px low, then at rest. Reading its style between the two
  // commits makes the browser start from the first, so the change is a transition.
  useEffect(() => {
    if (!wanted) return;
    if (card.current !== null) void getComputedStyle(card.current).opacity;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the second half of the two-step entrance above
    setMounted(true);
    setEntered(true);
  }, [wanted]);

  // The dwell. Paused (cleared) while an undo runs; counted again from the start when the phase changes.
  useEffect(() => {
    if (id === null || !wanted || phase === "undoing" || lasting) return;
    const timer = window.setTimeout(() => {
      setExpired(id);
      onDoneRef.current?.(id);
    }, TOAST_DWELL_MS);
    return () => window.clearTimeout(timer);
  }, [id, wanted, phase, lasting]);

  // The floor: measured when a toast shows or is replaced, and when the window changes size.
  useEffect(() => {
    if (!wanted) return;
    const place = () => {
      const offset = floorOffset();
      if (host.current !== null) host.current.style.bottom = offset === null ? "" : `${offset}px`;
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [wanted, id]);

  // The exit: wait for the token, then leave the page.
  useEffect(() => {
    if (wanted || !mounted) return;
    const timer = window.setTimeout(() => {
      setMounted(false);
      setEntered(false);
    }, exitMs(card.current));
    return () => window.clearTimeout(timer);
  }, [wanted, mounted]);

  const content = toast ?? last;
  useUsageError(wanted && content?.phase === "failed" ? String(content.id) : null);
  if (!(wanted || mounted) || content === null) return null;

  const body = (
    <div ref={host} className="pointer-events-none fixed inset-x-0 bottom-[calc(var(--spacing-tab-bar)+env(safe-area-inset-bottom))] z-[var(--z-toast)] mx-auto w-full max-w-[390px] px-[var(--space-14)] pb-[var(--space-10)]">
      <ToastCard ref={card} toast={content} on={wanted && entered} leaving={!wanted} />
    </div>
  );
  return inBody ? createPortal(body, document.body) : body;
}

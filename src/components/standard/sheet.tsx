"use client";

import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { useKeyboardFit } from "@/lib/sheet/use-keyboard-fit";
import { useModalScrollLock } from "@/lib/sheet/use-modal-scroll-lock";

// The Sheet primitive (standard adoption, A.1; `.ai/design/standard/project/components/Sheet/README.md`).
// A bottom sheet over the current screen, mounted while it is open, as every sheet in the app.
//
// A native modal `<dialog>`: focus stays inside, Escape asks to close, everything behind is inert, and
// the page is pinned while it is up (`useModalScrollLock`). Added to that: the motion (`sheet.css`) and
// one close path.
//
// Every way of closing (a tap on the dim, Escape, a button inside calling the `close` it is given) goes
// through `requestClose`: it marks the sheet closing, which plays the exit, and `onClose` fires once,
// after the duration. The wait is a timer reading `--duration-base`, 0 under reduced motion, never an
// event of the animation (AC2). A second request while closing does nothing (AC14), and while `busy`
// none is honoured (AC13): the action in flight is not cancellable, and a sheet that vanished would
// leave nobody to say how it ended.
//
// The sheet also follows the on-screen keyboard (`useKeyboardFit`, AC15): while a keyboard is up,
// `--sheet-bottom` and `--sheet-h` lift it above the keyboard; without one they are unset and it sits at
// the bottom.

const CloseContext = createContext<() => void>(() => {});

/** The animated close of the sheet this is rendered in, for a button of its own („Anuluj”, ×). Inside a sheet only. */
export function useSheetClose(): () => void {
  return useContext(CloseContext);
}

/** A duration token on the element, in ms; 0 when it cannot be read. */
function tokenMs(element: Element, name: string): number {
  const raw = getComputedStyle(element).getPropertyValue(name).trim();
  const value = parseFloat(raw);
  if (!Number.isFinite(value)) return 0;
  if (raw.endsWith("ms")) return value;
  return raw.endsWith("s") ? value * 1000 : 0;
}

/** How long the exit takes: `--duration-base`, and nothing under reduced motion. */
function exitMs(element: Element): number {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return 0;
  return tokenMs(element, "--duration-base");
}

export function Sheet({
  title,
  hideTitle = false,
  busy = false,
  initialFocus,
  onClose,
  children,
}: {
  /** The sheet's question, drawn as its `t-headline` title. */
  title: string;
  /** The title is the dialog's accessible name but is not drawn (a menu sheet with no question). */
  hideTitle?: boolean;
  /** An action is on its way: nothing dismisses the sheet. */
  busy?: boolean;
  /**
   * The element to focus on open, instead of the sheet's own container: a field that should have the on-screen
   * keyboard up at once. Read once, as the sheet opens (and again if the browser has to put the dialog back).
   */
  initialFocus?: RefObject<HTMLElement | null>;
  /** Fires once, after the exit, however the sheet was closed. */
  onClose: () => void;
  /** What is under the title. A button of its own closes the sheet through `useSheetClose`. */
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  const finished = useRef(false);
  const timer = useRef<number | null>(null);
  const busyRef = useRef(busy);
  const onCloseRef = useRef(onClose);
  const initialFocusRef = useRef(initialFocus);
  useModalScrollLock();
  useKeyboardFit(dialog);

  const opener = useRef<Element | null>(null);

  const cancelExit = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    closingRef.current = false;
    setClosing(false);
  }, []);

  useEffect(() => {
    busyRef.current = busy;
    onCloseRef.current = onClose;
    initialFocusRef.current = initialFocus;
    // An action began while the exit was running: the sheet must be there to say how it ended, so the
    // exit is cancelled and the sheet stays open.
    if (busy && closingRef.current && !finished.current) cancelExit();
  });

  useEffect(() => {
    const element = dialog.current;
    // Where focus was when the sheet opened, to give it back on close.
    opener.current = element?.ownerDocument?.activeElement ?? null;
    if (element && !element.open) element.showModal();
    // Focus goes to `initialFocus` when given; otherwise to the sheet itself, which draws no ring (Tab reaches
    // every button, and each draws its own).
    (initialFocusRef.current?.current ?? content.current)?.focus({ preventScroll: true });
    return () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    };
  }, []);

  const finish = useCallback(() => {
    if (finished.current) return;
    finished.current = true;
    const element = dialog.current;
    if (element?.open) element.close();
    // A native close puts focus back in some browsers and not in others (WebKit): do it here, once.
    const back = opener.current as HTMLElement | null;
    if (back?.isConnected) back.focus({ preventScroll: true });
    onCloseRef.current();
  }, []);

  const requestClose = useCallback(() => {
    if (busyRef.current || closingRef.current) return;
    closingRef.current = true;
    setClosing(true);
    const element = dialog.current;
    timer.current = window.setTimeout(finish, element ? exitMs(element) : 0);
  }, [finish]);

  // The browser closed the dialog and the sheet did not ask it to (a second quick Escape, which it
  // will not let a page cancel). That does not end the sheet and does not skip its exit: put the
  // dialog back, then close the normal way, which a busy sheet refuses.
  function onNativeClose() {
    if (finished.current) return;
    const element = dialog.current;
    if (!element) return;
    if (!element.open) {
      if (closingRef.current) element.setAttribute("data-closing", "");
      element.showModal();
      (initialFocusRef.current?.current ?? content.current)?.focus({ preventScroll: true });
    }
    requestClose();
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      data-closing={closing ? "" : undefined}
      onCancel={(event) => {
        // The dialog is never closed by the browser: the exit plays first.
        event.preventDefault();
        requestClose();
      }}
      onClose={onNativeClose}
      onClick={(event) => {
        // A tap on the dim lands on the dialog itself, a tap inside on something within it.
        if (event.target === event.currentTarget) requestClose();
      }}
      className="sheet m-0 mx-auto mt-auto mb-[var(--sheet-bottom,0px)] max-h-[var(--sheet-h,92dvh)] w-full max-w-[390px] overflow-hidden rounded-t-sheet bg-canvas p-0 text-ink shadow-sheet"
    >
      <div
        ref={content}
        tabIndex={-1}
        aria-busy={busy}
        inert={closing}
        className="relative flex max-h-[var(--sheet-h,92dvh)] flex-col gap-[var(--space-12)] overflow-y-auto px-[var(--space-16)] pt-[9px] pb-[max(var(--space-20),env(safe-area-inset-bottom))] outline-none"
      >
        <div aria-hidden="true" className="mx-auto h-1 w-10 shrink-0 rounded-xs bg-line" />
        <h2 id={titleId} className={hideTitle ? "sr-only" : "t-headline"}>
          {title}
        </h2>
        <CloseContext value={requestClose}>{children}</CloseContext>
      </div>
    </dialog>
  );
}

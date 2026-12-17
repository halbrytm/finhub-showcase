"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { useModalScrollLock } from "@/lib/sheet/use-modal-scroll-lock";
import { useUsageError } from "@/lib/usage/actions";
import { Button } from "@/components/standard/button";
import { Icon } from "./icons";

// The planning screen's confirmation windows (task E5; frames W3 `mMSFA`, W3b `l2O6A3`, W4 `xlHtZ`):
// a centred window of 520 px, standard card radius and dialog shadow, and two buttons
// on the right — the secondary way back and the primary action
// filled. AC65: Sheet is bottom-aligned and would change this desktop modal. A native modal `<dialog>`, as the app's sheets: focus stays inside, Escape and a click on
// the backdrop close it, except while the action is on its way (`busy`), when nobody would be left to
// say how it ended. On a phone it is the screen's
// width less 16 px a side. Motion: a 200 ms fade and rise, opacity and transform only, none under
// reduced motion.

export function PlanDialog({
  title,
  warning,
  cancelLabel,
  confirmLabel,
  busy,
  error,
  track,
  onConfirm,
  onClose,
  children,
}: {
  title: string;
  /** W3b `v4DPd5`: the warning strip under the title (the other member changed something). */
  warning?: string | null;
  cancelLabel: string;
  confirmLabel: string;
  busy: boolean;
  /** What to say when the action failed, or `null`. */
  error: string | null;
  /** The confirm button's `data-track`. */
  track: string;
  onConfirm: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  useUsageError(error);
  useModalScrollLock();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
  }, []);

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      onCancel={(event) => {
        if (busy) event.preventDefault();
      }}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) event.currentTarget.close();
      }}
      className="m-auto w-[min(520px,calc(100%-32px))] rounded-card bg-surface p-0 text-ink shadow-dialog transition-[opacity,transform] duration-(--duration-fast) ease-enter backdrop:bg-backdrop starting:translate-y-2 starting:opacity-0 motion-reduce:transition-none"
    >
      <div aria-busy={busy} className="flex flex-col gap-3.5 p-6">
        <h2 id={titleId} className="t-headline font-bold text-ink">{title}</h2>
        {warning != null && (
          <p className="flex items-center gap-2 rounded-control bg-warning-bg px-3 py-2.5 t-small font-semibold text-warning-ink">
            <Icon name="users" size={16} />
            <span className="min-w-0 flex-1">{warning}</span>
          </p>
        )}
        {children}
        {error !== null && (
          <p role="alert" className="t-caption font-semibold text-warning-ink">{error}</p>
        )}
        {/* Under 768 px the two buttons stack at the full width, the primary on top (the source order, secondary
            first, is kept for the keyboard); from 768 px they sit in a row on the right. */}
        <div className="flex flex-col-reverse gap-2.5 pt-1.5 md:flex-row md:flex-wrap md:justify-end">
          <Button
            type="button"
            disabled={busy}
            onClick={() => dialog.current?.close()}
            variant="secondary"
            className="w-full md:w-auto"
          >
            {cancelLabel}
          </Button>
          <Button
            type="button"
            data-track={track}
            disabled={busy}
            onClick={onConfirm}
            variant="primary"
            className="w-full md:w-auto"
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </dialog>
  );
}

/** W3's and W4's body text: the frames' grey 13.5 px. */
export function DialogText({ children, tone = "muted" }: { children: ReactNode; tone?: "muted" | "warning" | "ink" }) {
  const color = tone === "warning" ? "font-bold text-warning-ink" : tone === "ink" ? "font-bold text-ink" : "text-ink-muted";
  return <p className={`t-body ${color}`}>{children}</p>;
}

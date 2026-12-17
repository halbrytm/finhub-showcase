"use client";

import { useUsageError } from "@/lib/usage/actions";
import type { ReactNode } from "react";
import { Sheet, useSheetClose } from "@/components/standard/sheet";

// The in-app confirmation sheet of closing and unlocking a month (spec §4.7): a title, what the
// confirmation is about, an optional failure, a primary button and "Anuluj". Not a browser
// `confirm()` — the spec says "in-app sheet" — and not a decision of its own: it asks, and the
// caller acts on the answer.
//
// Built on the Sheet primitive (`components/standard/sheet.tsx`), which owns the native modal
// `<dialog>`, the motion and the keyboard fit. Closing it, by Anuluj, Escape or a tap on the dim, is
// `onClose`, fired once after the exit. While the action is on its way it cannot be dismissed
// (`busy`): the request is not cancellable, and a sheet that vanished would leave nobody to say how
// it ended.

function CancelButton({ busy }: { busy: boolean }) {
  const close = useSheetClose();
  return (
    <button
      type="button"
      disabled={busy}
      data-track="month-cancel"
      onClick={close}
      className="press-text t-body flex min-h-11 items-center justify-center text-center font-bold! text-ink-muted focus-ring disabled:opacity-[var(--opacity-disabled)]"
    >
      Anuluj
    </button>
  );
}

export function ConfirmSheet({
  title,
  confirmLabel,
  busyLabel,
  busy,
  error,
  onConfirm,
  onClose,
  hideConfirm = false,
  destructive = false,
  children,
}: {
  title: string;
  /** The primary button: "Zamknij mimo to", "Odblokuj". */
  confirmLabel: string;
  /** What the primary button says while the action is on its way. */
  busyLabel: string;
  busy: boolean;
  /** What to say when the action failed, or `null`. */
  error: string | null;
  onConfirm: () => void;
  onClose: () => void;
  /** Leave the primary button out: a sheet that only explains (the locked rename, #215). */
  hideConfirm?: boolean;
  /** The confirm deletes something: a filled `warning-ink` button instead of the `accent` primary (AC16). */
  destructive?: boolean;
  children: ReactNode;
}) {
  useUsageError(error);

  return (
    <Sheet title={title} busy={busy} onClose={onClose}>
      {children}
      {error !== null && (
        <p
          role="alert"
          className="t-caption rounded-control bg-warning-bg px-[var(--space-12)] py-[var(--space-8)] font-semibold! text-warning-ink"
        >
          {error}
        </p>
      )}
      <div className="flex flex-col gap-[var(--space-4)]">
        {!hideConfirm && (
          <button
            type="button"
            disabled={busy}
            data-track="month-confirm"
            onClick={onConfirm}
            className={`${destructive ? "press-warning bg-warning-ink" : "press-accent bg-accent"} t-strong flex min-h-12 w-full items-center justify-center rounded-card text-white focus-ring disabled:opacity-[var(--opacity-disabled)]`}
          >
            {busy ? busyLabel : confirmLabel}
          </button>
        )}
        <CancelButton busy={busy} />
      </div>
    </Sheet>
  );
}

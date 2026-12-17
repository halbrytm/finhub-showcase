"use client";

import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { UNDO_MESSAGES } from "@shared/manual/entries.ts";
import type { BalanceChange } from "@shared/manual/entries.ts";
import { restoreManualBalances } from "@/app/(app)/wiecej/aktualizacja-salda/actions";
import { Toast } from "@/components/standard/toast";
import { elapsed, trackAction } from "@/lib/usage/actions";
import type { ManualRestoreOutcome } from "@/lib/manual/form";

// The „Cofnij" of a manual balance's save, edit and delete (edit-delete-undo spec §4 „Cofnij", §7 „Where the
// toast lives", ED14-ED21a). A save or an edit leaves the item screen for the list of balances or the
// savings detail, so the toast cannot belong to the item screen: this holder is mounted in
// `(app)/layout.tsx`, above every screen of the app, and a layout is not rendered again on a client
// navigation. The screen that did the write hands it `changes` (what each touched date went through,
// from the action's answer) and the words, then navigates; whichever screen the member lands on shows the
// toast, drawn by the same `Toast` as the other toasts.
//
// It holds at most one toast: a new write replaces the one before it. The `Toast` primitive times the four
// seconds, counted from when the toast is last at rest: not while a Cofnij is on its way, and again from the
// start after one that failed. A failed toast therefore stays until the member taps „Ponów", or four seconds
// after the failure.
//
// Cofnij is one `restoreManualBalances` call; the database puts every date back or none. A request that
// never arrived, and any failure that is not one of the two refusals below, are „brak połączenia" with
// „Ponów", which sends the same restore again (ED21). A touched date that changed meanwhile (ED19) or an
// item archived meanwhile (ED21a) is final: the words, no „Ponów". On success the action refreshes the
// screens, so the screen the member is on shows the restored state.

export interface BalanceToast {
  itemId: string;
  changes: BalanceChange[];
  /** „Zapisano stan z 31.10", „Zmieniono wpis z 31.10" or „Usunięto wpis z 31.10". */
  message: string;
  /** A delete's toast draws lucide trash-2 where a save's draws the tick (frame ED6 `OXESR`). */
  deleted?: boolean;
}

interface BalanceUndo {
  /** Shows the toast of a write that succeeded. An action that returned no changes has nothing to undo: no toast. */
  show: (toast: BalanceToast) => void;
}

type Phase = "idle" | "undoing" | "failed";

interface Held extends BalanceToast {
  id: number;
  at: number;
  phase: Phase;
  /** The words of a failed Cofnij. */
  failure: string;
  /** Whether the failure can be sent again („Ponów"). */
  retryable: boolean;
}

const Context = createContext<BalanceUndo | null>(null);

export function useBalanceUndo(): BalanceUndo {
  const value = useContext(Context);
  if (value === null) throw new Error("useBalanceUndo: no BalanceUndoProvider above");
  return value;
}

export function BalanceUndoProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<Held | null>(null);
  const count = useRef(0);

  const show = useCallback((next: BalanceToast) => {
    if (next.changes.length === 0) return;
    count.current += 1;
    setToast({ ...next, id: count.current, at: performance.now(), phase: "idle", failure: UNDO_MESSAGES.offline, retryable: true });
  }, []);

  const undo = useCallback(async () => {
    if (toast === null || toast.phase === "undoing") return;
    if (toast.phase === "failed" && !toast.retryable) return;
    const { id, itemId, changes } = toast;
    if (toast.phase === "idle") {
      trackAction("undo_used", { action: "balance", seconds_after: Math.floor(elapsed(toast.at) / 1000) });
    }
    setToast({ ...toast, phase: "undoing" });

    let outcome: ManualRestoreOutcome;
    try {
      outcome = await restoreManualBalances({ itemId, changes });
    } catch {
      outcome = { ok: false, reason: "failed", message: UNDO_MESSAGES.offline };
    }

    if (outcome.ok) {
      setToast((held) => (held?.id === id ? null : held));
    } else {
      const { message, reason } = outcome;
      setToast((held) =>
        held?.id === id ? { ...held, phase: "failed", failure: message, retryable: reason === "failed" } : held,
      );
    }
  }, [toast]);

  const value = useMemo(() => ({ show }), [show]);

  return (
    <Context.Provider value={value}>
      {children}
      <Toast
        toast={
          toast === null
            ? null
            : {
                id: toast.id,
                message: toast.phase === "failed" ? toast.failure : toast.message,
                phase: toast.phase,
                icon: toast.deleted ? "trash-2" : "check",
                onUndo: () => void undo(),
                retry: toast.retryable ? { track: "balance-undo-retry", onRetry: () => void undo() } : undefined,
                failedIcon: toast.retryable ? "wifi-off" : "circle-x",
              }
        }
        onDone={(id) => setToast((held) => (held?.id === id ? null : held))}
      />
    </Context.Provider>
  );
}

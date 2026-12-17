"use client";

import { actionContext, trackAction } from "@/lib/usage/actions";
import { useRef, useState } from "react";
import type { UnlockSource } from "@/components/category-drawer/provider";
import { unlockMonth } from "@/app/(app)/miesiac/actions";
import { SAVE_FAILED } from "@/lib/transakcje/outcome";
import type { UnlockOutcome } from "@/lib/month-lock/outcome";
import { ConfirmSheet } from "./confirm-sheet";

// The question of unlocking a month (spec §4.7, AC38): an in-app sheet with the spec's sentence,
// "Odblokuj" and "Anuluj". Shared by the two screens that offer it: the Miesiąc screen's button of
// a closed month and the Transakcje banner both ask the provider, which draws this.
//
// Unlocking deletes the month's row of `closed_months` through the user's own session
// (`unlockMonth`); the database decides, and an answer other than success is shown here and the
// sheet stays. On success the action has refreshed the screen, so the padlock, the banner and the
// rows' badges already read as an open month when the sheet goes.
export function UnlockSheet({
  month,
  name,
  from,
  onClose,
}: {
  /** The month key, `YYYY-MM`. */
  month: string;
  /** The month's name in the nominative, `wrzesień`. */
  name: string;
  /** Where the question was asked from (usage, #229). */
  from: UnlockSource;
  onClose: () => void;
}) {
  const unlocked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function unlock() {
    const context = actionContext();
    setBusy(true);
    setError(null);
    let outcome: UnlockOutcome;
    try {
      outcome = await unlockMonth({ month });
    } catch {
      outcome = { ok: false, error: SAVE_FAILED };
    }
    if (outcome.ok) {
      unlocked.current = true;
      onClose();
      trackAction("month_close", { outcome: "unlocked", from }, context);
      return;
    }
    setBusy(false);
    setError(outcome.error);
  }

  return (
    <ConfirmSheet
      title={`Odblokować ${name}?`}
      confirmLabel="Odblokuj"
      busyLabel="Odblokowuję…"
      busy={busy}
      error={error}
      onConfirm={() => void unlock()}
      onClose={() => {
        // Opened and closed without unlocking (Anuluj, Escape, the backdrop): the hesitation (#229).
        if (!unlocked.current) trackAction("month_close", { outcome: "opened_not_unlocked", from });
        onClose();
      }}
    >
      <p className="t-small text-ink-muted">
        Odblokowanie zdejmuje tylko oznaczenie zamknięcia.
      </p>
    </ConfirmSheet>
  );
}

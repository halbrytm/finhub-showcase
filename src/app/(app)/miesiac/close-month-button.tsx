"use client";

import { IconGeometry } from "@/components/icons";

import { actionContext, trackAction, useUsageError } from "@/lib/usage/actions";
import { useState } from "react";
import { LockIcon } from "@/components/month-lock/lock-icon";
import { ConfirmSheet } from "@/components/month-lock/confirm-sheet";
import { Card } from "@/components/standard/card";
import type { CloseOutcome, MissingItem } from "@/lib/month-lock/outcome";
import { SAVE_FAILED } from "@/lib/transakcje/outcome";
import { closeMonth } from "./actions";

// "Zamknij sierpień" and its note (spec §4.7, frame 13): the closing action of a past, open month.
//
// Two ways, by what the page found when it was drawn (`closeAtOnce`, from `closingEligibility`):
//   - every checklist item ticked (AC33): a tap closes the month, with no question;
//   - something missing (AC34): a tap opens an in-app sheet that lists what is missing, and the
//     month closes only on "Zamknij mimo to"; "Anuluj" leaves it open.
// The Server Action decides again from what it reads itself. If the page was out of date and a
// tap that meant "at once" finds something missing after all, the action closes nothing and answers
// with what it found, and the sheet opens on that: the confirmation cannot be skipped by a stale
// screen.
//
// Afterwards the action has refreshed the page: it draws the padlock and "Odblokuj {miesiąc}" in
// place of this button, so nothing here has to clear itself.
//
// The note is the spec's wording and is shown whether or not the month has gaps: closing is always
// allowed, with a confirmation when something is missing (§4.7), so the note is true of both.
export function CloseMonthButton({
  month,
  name,
  label,
  closeAtOnce,
  missing,
}: {
  /** The month key, `YYYY-MM`. */
  month: string;
  /** The month's name in the nominative, `sierpień`. */
  name: string;
  /** `Zamknij sierpień`. */
  label: string;
  closeAtOnce: boolean;
  /** What the page found missing, to list in the sheet. */
  missing: MissingItem[];
}) {
  const [busy, setBusy] = useState(false);
  // What the sheet lists, or `null` while it is not open.
  const [listed, setListed] = useState<MissingItem[] | null>(null);
  const [sheetError, setSheetError] = useState<string | null>(null);
  const [buttonError, setButtonError] = useState<string | null>(null);

  useUsageError(buttonError);
  async function close(confirmed: boolean) {
    const context = actionContext();
    setBusy(true);
    setSheetError(null);
    setButtonError(null);
    let outcome: CloseOutcome;
    try {
      outcome = await closeMonth({ month, confirmed });
    } catch {
      outcome = { ok: false, kind: "error", error: SAVE_FAILED };
    }
    setBusy(false);
    if (outcome.ok) {
      setListed(null);
      trackAction("month_close", { outcome: "closed" }, context);
    } else if (outcome.kind === "confirm") {
      setListed(outcome.missing);
    } else if (listed === null) {
      setButtonError(outcome.error);
    } else {
      setSheetError(outcome.error);
    }
  }

  function onClick() {
    if (closeAtOnce) void close(false);
    else setListed(missing);
  }

  return (
    <div className="flex flex-col items-center gap-2">
      <button
        type="button"
        disabled={busy}
        aria-haspopup={closeAtOnce ? undefined : "dialog"}
        data-track="month-close"
        onClick={onClick}
        className="press-accent flex h-[54px] w-full items-center justify-center gap-2 rounded-full bg-accent t-field font-bold text-white focus-ring disabled:opacity-(--opacity-disabled)"
      >
        <LockIcon size={16} strokeWidth={2} />
        {busy && listed === null ? "Zamykam…" : label}
      </button>
      {buttonError !== null && (
        <p role="alert" className="text-center t-caption font-semibold text-warning-ink">
          {buttonError}
        </p>
      )}
      <p className="text-center t-meta text-ink-muted">Można zamknąć mimo braków — z potwierdzeniem</p>
      {listed !== null && (
        <ConfirmSheet
          title={`Zamknąć ${name} mimo braków?`}
          confirmLabel="Zamknij mimo to"
          busyLabel="Zamykam…"
          busy={busy}
          error={sheetError}
          onConfirm={() => void close(true)}
          onClose={() => {
            setListed(null);
            setSheetError(null);
            trackAction("month_close", { outcome: "opened_not_closed" });
          }}
        >
          <Card className="px-3 py-1">
          <ul aria-label="Czego brakuje" className="divide-y divide-line">
            {listed.map((item) => (
              <li key={item.key} className="flex items-center gap-2.5 py-[11px]">
                <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-warning-bg text-warning-ink">
                  <svg
                    width="12"
                    height="12"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <IconGeometry name="x-legacy" />
                  </svg>
                  <span className="sr-only">Brakuje</span>
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="t-body font-semibold text-ink">{item.title}</span>
                  {item.note !== null && <span className="t-meta text-ink-muted">{item.note}</span>}
                </span>
              </li>
            ))}
          </ul>
          </Card>
        </ConfirmSheet>
      )}
    </div>
  );
}

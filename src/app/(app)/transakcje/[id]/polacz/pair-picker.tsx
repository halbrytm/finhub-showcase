"use client";

import { IconGeometry } from "@/components/icons";

import Link from "@/components/nav-link";
import { actionContext, useUsageFlow, useUsageError } from "@/lib/usage/actions";
import { useNavigate } from "@/components/navigation-provider";
import { useState } from "react";
import { LINE_BASE, PressedLayer } from "@/components/pressed-layer";
import { RowAmount } from "@/components/row-amount";
import { Button } from "@/components/standard/button";
import { Card } from "@/components/standard/card";
import { linkPair } from "@/app/(app)/transakcje/actions";
import type { PickerView } from "@/lib/pairs/picker";
import type { PairOutcome } from "@/lib/pairs/write";
import { SAVE_FAILED } from "@/lib/transakcje/outcome";

// „Połącz z drugą stroną" (sosna spec AC33, frame T6): the row on top, one radio per candidate the
// server named, the explanation and „Połącz". Nothing here decides which rows are candidates; the
// database checks the choice again. After linking, back to the details.

export function PairPicker({
  transactionId,
  picker,
  detailsHref,
}: {
  transactionId: string;
  picker: PickerView;
  detailsHref: string;
}) {
  const navigate = useNavigate();
  const [chosen, setChosen] = useState<string | null>(picker.candidates[0]?.id ?? null);
  // #141, #229: `hold` is true when one side of the pair is pending: the row, or the candidate chosen now.
  const hold = picker.row.pending || (picker.candidates.find((candidate) => candidate.id === chosen)?.pending ?? false);
  const savedFlow = useUsageFlow("pair", undefined, { ...picker.usageContext, hold });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useUsageError(error);

  // A debit looks for an inflow, a credit for an outflow.
  const inflows = picker.direction === "DBIT";
  const plural = inflows ? "WPŁYWY" : "WYDATKI";
  const singular = inflows ? "Wpływ" : "Wydatek";
  const missing = inflows ? "wpływu" : "wydatku";
  const days = picker.windowDays;

  async function link() {
    if (busy || chosen === null) return;
    const context = actionContext();
    setBusy(true);
    setError(null);
    let outcome: PairOutcome;
    try {
      outcome = await linkPair({ transactionId, otherId: chosen });
    } catch {
      outcome = { ok: false, error: SAVE_FAILED };
    }
    setBusy(false);
    if (outcome.ok) { navigate.replace(detailsHref); savedFlow(context); }
    else setError(outcome.error);
  }

  return (
    <main className="flex flex-col gap-4 px-4 pt-1 pb-6">
      <Link
        href={detailsHref}
        prefetch={false}
        data-track="flow-back"
        data-back
        className={`press-text t-field flex items-center gap-1 self-start py-2 pr-3 font-semibold text-ink focus-ring`}
      >
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <IconGeometry name="chevron-left" />
        </svg>
        Transakcja
      </Link>

      <h1 className="t-title text-ink">Połącz z drugą stroną</h1>

      <div
        data-picker-row
        className="t-body flex items-baseline justify-between gap-3 rounded-control bg-surface px-3.5 py-3 text-ink-muted"
      >
        <span className="min-w-0 break-words">
          {picker.row.title} · {picker.row.date} · {picker.row.accountName}
        </span>
        <RowAmount amount={picker.row.amount} pending={picker.row.pending} className="font-bold" />
      </div>

      {picker.candidates.length === 0 ? (
        <Card className="px-4 py-4">
          <p data-picker-empty className="t-body text-ink-muted">
            Nie ma pasującego {missing}. Wgraj nowszy plik lub sprawdź datę.
          </p>
        </Card>
      ) : (
        <>
          <h2 className="t-label text-ink-muted uppercase">
            PASUJĄCE {plural}
            {days !== null && ` · ta sama kwota, inne konto, ±${days} ${days === 1 ? "dzień" : "dni"}`}
          </h2>
          <Card role="radiogroup" aria-label={`Pasujące ${plural.toLowerCase()}`} className="flex flex-col px-3.5">
            {picker.candidates.map((candidate, index) => {
              const on = chosen === candidate.id;
              return (
                <label
                  key={candidate.id}
                  data-candidate
                  className={`${LINE_BASE} flex cursor-pointer items-center gap-3 py-3 ${index > 0 ? "border-t border-line" : ""}`}
                >
                  <PressedLayer />
                  <input
                    type="radio"
                    name="candidate"
                    value={candidate.id}
                    checked={on}
                    onChange={() => setChosen(candidate.id)}
                    className="peer sr-only"
                  />
                  <span
                    aria-hidden="true"
                    className={`flex size-[26px] shrink-0 items-center justify-center rounded-full border-2 focus-ring-peer ${
                      on ? "border-accent bg-accent" : "border-line bg-surface"
                    }`}
                  >
                    {on && <span className="size-2.5 rounded-full bg-surface" />}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="t-field font-bold text-ink">
                      {singular} · {candidate.date}
                    </span>
                    <span className="t-body break-words text-ink-muted">{candidate.accountName}</span>
                  </span>
                  {/* #141 (/pm-cpo, no frame needed): the hold marker exactly as the transaction list draws it;
                      F27: an inflow is ink here like on every transaction row. */}
                  <RowAmount amount={candidate.amount} pending={candidate.pending} className="t-strong font-semibold" />
                </label>
              );
            })}
          </Card>

          {picker.candidates.length > 1 && (
            <p className="t-body text-ink-muted">
              Dwa takie same przelewy w tych dniach — dlatego aplikacja nie połączyła ich sama.
            </p>
          )}

          {error !== null && (
            <p role="alert" className="t-caption rounded-control bg-warning-bg px-3 py-2 font-semibold text-warning-ink">
              {error}
            </p>
          )}

          <Button
            data-picker-link
            disabled={busy || chosen === null}
            data-track="pair-save"
            onClick={() => void link()}
            className="gap-2"
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <IconGeometry name="check" />
            </svg>
            Połącz
          </Button>
        </>
      )}
    </main>
  );
}

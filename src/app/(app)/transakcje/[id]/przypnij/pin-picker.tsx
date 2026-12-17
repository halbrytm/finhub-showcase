"use client";

import { IconGeometry } from "@/components/icons";

import { useEffect, useState } from "react";
import { shortDateLabel } from "@shared/calendar.ts";
import { actionContext, trackAction, useUsageError } from "@/lib/usage/actions";
import { rowContext } from "@/lib/usage/transaction";
import { useNavigate } from "@/components/navigation-provider";
import { ItemList } from "@/components/category-drawer/item-list";
import { RowAmount } from "@/components/row-amount";
import { Button } from "@/components/standard/button";
import { pinPiece } from "@/app/(app)/transakcje/budget-actions";
import { readNotice, spendNotice } from "@/lib/one-off-notice";
import { PIN_SAVE_FAILED, type PinOutcome } from "@/lib/budget/pin-outcome";
import type { PinPickerData } from "@/lib/budget/pin-picker";
import type { RowView } from "@/lib/transakcje/view";

// The pin picker of one piece (E3, frame B7 `JaSvO`, note GfYNk): „Anuluj · Przypnij do pozycji ·
// Przypnij” on top, the piece (name, date, category, whole or part, amount), the items, and the hint.
// The current item is marked; picking another moves the pin (AC32); a flagged piece is told the flag
// goes (AC33). After pinning, back to the details. Nothing here decides what can be pinned: the
// database's guard does (B3a), and a refusal is shown.
//
// „Nowa pozycja z tej transakcji” (B7 `ApIBn`, task E2-c) opens the item form (B4) with the piece's
// category and month; the piece is pinned when the item is saved (§4.10). Offered only where the
// piece's year has a plan for the new item to go into.

export function PinPicker({
  transactionId,
  row,
  picker,
  detailsHref,
  newItemHref,
}: {
  transactionId: string;
  row: RowView;
  picker: PinPickerData;
  detailsHref: string;
  /** B4 for a new item from this piece; `null` when the piece's year has no plan. */
  newItemHref: string | null;
}) {
  const navigate = useNavigate();
  const { piece, section } = picker;
  const current = piece.pin?.itemId ?? null;
  const [chosen, setChosen] = useState<string | null>(current);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  // A pin refused after „Nowa pozycja z tej transakcji” saved its item (F22): the form left the
  // refusal for this screen (`one-off-notice.ts`); it is shown here as a refusal of the picker is.
  const noticePath = `/transakcje/${transactionId}/przypnij`;
  const [error, setError] = useState<string | null>(() => readNotice(noticePath));
  useUsageError(error);
  useEffect(() => {
    spendNotice(noticePath);
  }, [noticePath]);

  const kind = section.split ? (piece.part === null ? "reszta podziału" : "część podziału") : "niepodzielona";
  const sign = row.amount.startsWith("+") ? "+" : "−";
  const amount = section.split ? `${sign}${piece.amount}` : row.amount;
  const meta = [shortDateLabel(row.resolvedDate), piece.categoryName, kind].filter((part) => part !== null).join(" · ");
  const chosenItem = picker.items.find((item) => item.id === chosen) ?? null;

  async function pin() {
    if (busy || chosenItem === null || chosenItem.id === current) return;
    const context = actionContext();
    setBusy(true);
    setError(null);
    let outcome: PinOutcome;
    try {
      outcome = await pinPiece({ transactionId, part: piece.part, itemId: chosenItem.id });
    } catch {
      outcome = { ok: false, error: PIN_SAVE_FAILED };
    }
    if (!outcome.ok) {
      setBusy(false);
      setError(outcome.error);
      return;
    }
    trackAction("budget_pinned", {
      mode: "single",
      piece: section.split ? (piece.part === null ? "remainder" : "part") : "whole",
      item_year: chosenItem.planYear === section.year ? "same" : "other",
      ...rowContext(row),
    }, context);
    navigate.replace(detailsHref);
  }

  return (
    <main className="flex flex-col gap-3.5 px-4 pt-1 pb-6">
      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
        <Button
          variant="text"
          href={detailsHref}
          prefetch={false}
          data-track="flow-back"
          data-back
          className="justify-self-start py-2 pr-3 text-ink-muted!"
        >
          Anuluj
        </Button>
        <h1 className="t-title text-ink">Przypnij do pozycji</h1>
        <Button
          variant="text"
          data-picker-pin
          data-track="pin-save"
          disabled={busy || chosenItem === null || chosenItem.id === current}
          onClick={() => void pin()}
          className="justify-self-end py-2 pl-3"
        >
          Przypnij
        </Button>
      </div>

      <div data-picker-row className="flex items-center justify-between gap-2 rounded-control bg-surface px-3 py-2.5">
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="t-body font-bold break-words text-ink">{row.title}</span>
          <span className="t-caption break-words text-ink-muted">{meta}</span>
        </span>
        <RowAmount amount={amount} pending={row.pending} className="t-strong" />
      </div>

      {piece.flagged && (
        <p data-picker-flag-note className="t-caption rounded-control bg-warning-bg px-3 py-2 font-semibold text-warning-ink">
          Przypięcie zdejmie oznaczenie Jednorazowy
        </p>
      )}

      {error !== null && (
        <p role="alert" className="t-caption rounded-control bg-warning-bg px-3 py-2 font-semibold text-warning-ink">
          {error}
        </p>
      )}

      <ItemList
        items={picker.items}
        years={new Set([section.year])}
        categories={new Set(piece.categoryId === null ? [] : [piece.categoryId])}
        query={query}
        onQuery={setQuery}
        chosenId={chosen}
        currentId={current}
        onChoose={setChosen}
        disabled={busy}
        hasPlan={section.hasPlan}
      />

      {picker.items.some((item) => !item.suggestion) && (
        <p className="t-caption text-ink-muted">
          Najpierw pozycje z tą samą kategorią, potem reszta. Pozycje z planu {section.year + 1} też — np. zaliczka w
          grudniu na ferie.
        </p>
      )}

      {newItemHref !== null && (
        <Button variant="outline" href={newItemHref} prefetch={false} data-track="budget-item-new">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <IconGeometry name="plus" />
          </svg>
          Nowa pozycja z tej transakcji
        </Button>
      )}
    </main>
  );
}

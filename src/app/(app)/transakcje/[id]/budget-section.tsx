"use client";

import { IconGeometry } from "@/components/icons";

import Link from "@/components/nav-link";
import { useState } from "react";
import { actionContext, trackAction, useUsageError } from "@/lib/usage/actions";
import { PinIcon, ZapIcon } from "@/components/category-drawer/budget-icons";
import { Icon } from "@/app/(app)/miesiac/budzet/icons";
import { LINE_BASE, PressedLayer } from "@/components/pressed-layer";
import { Button } from "@/components/standard/button";
import { Card } from "@/components/standard/card";
import { Switch } from "@/components/standard/switch";
import { flagPiece, unflagPiece, unpinPiece } from "@/app/(app)/transakcje/budget-actions";
import {
  PIN_SAVE_FAILED,
  noPlanMessage,
  type BudgetSectionView,
  type PieceView,
  type PinOutcome,
} from "@/lib/budget/pin-outcome";

// The BUDŻET {rok} section of the details screen (E3, spec §4.5, §4.6, §4.10; frames B5 `ohzzQ`,
// B5b `z9jtNW`, B5d `hWwJQ`), under the category card: „Przypnij do pozycji” (to the picker, B7) and
// the „Jednorazowy” switch for an unsplit transaction. A pin or flag on a piece that no longer qualifies
// stays, with only „Odepnij” / „Zdejmij”. A split transaction's pieces are not drawn here: each sits in
// its part's panel of the CZĘŚCI card (`czesci-card.tsx`, CZĘŚCI spec 2026-11-09 §4.1).
// An unsplit transaction with no category (B5d) gets one hint row instead, „Najpierw nadaj kategorię”,
// which opens the category drawer; once a category is picked the screen refreshes into B5's rows.
//
// Nothing here decides what may be written: the server's loader says what qualifies, the database's
// guard decides (B3a), and a refusal is shown. A write refreshes the screen; the switch moves only once
// the database has said yes, as „Ignoruj w rozliczeniach” does.

// As the details screen's own sections: the standard's type styles, radii and primitives (CZĘŚCI AC80).
const SECTION_LABEL = "t-label text-ink-muted uppercase";
const CARD = "flex flex-col px-3.5";

/** The subline of „Jednorazowy” (B5 note z8S5P): „w „Nieplanowane”” only for an expense. */
export function oneOffSubline(piece: PieceView): string {
  return piece.side === "przychody" ? "poza linią kategorii" : "poza linią kategorii; w budżecie w „Nieplanowane”";
}

/** „Przypięta do „Wakacje Chorwacja” · plan 2027”: the plan year only when it is not the piece's. */
export function pinnedTitle(pin: NonNullable<PieceView["pin"]>, year: number): string {
  return `Przypięta do „${pin.itemName}”${pin.planYear === year ? "" : ` · plan ${pin.planYear}`}`;
}

export function pickerHref(transactionId: string, part: string | null, backHref: string): string {
  const czesc = part === null ? "" : `&czesc=${encodeURIComponent(part)}`;
  return `/transakcje/${transactionId}/przypnij?wroc=${encodeURIComponent(backHref)}${czesc}`;
}

/** One write of this section, its busy state and its refusal. */
export function useWrite() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useUsageError(error);
  async function run(write: () => Promise<PinOutcome>): Promise<boolean> {
    if (busy) return false;
    setBusy(true);
    setError(null);
    let outcome: PinOutcome;
    try {
      outcome = await write();
    } catch {
      outcome = { ok: false, error: PIN_SAVE_FAILED };
    }
    setBusy(false);
    if (!outcome.ok) setError(outcome.error);
    return outcome.ok;
  }
  return { busy, error, run };
}

export function BudgetSection({
  transactionId,
  usageContext,
  budget,
  backHref,
  onCategorise,
}: {
  transactionId: string;
  /** §2 „Transaction context" of the row, for the pin and flag events. */
  usageContext: UsageContext;
  budget: BudgetSectionView;
  backHref: string;
  /** Opens the category drawer, the one the category card's badge opens (B5d). */
  onCategorise: () => void;
}) {
  const write = useWrite();
  // A split transaction's pieces are drawn by the CZĘŚCI card, not here (CZĘŚCI AC2).
  if (budget.split) return null;
  const title = `Budżet ${budget.year}`;
  return (
    <section aria-label={title} data-budget-section className="flex flex-col gap-2">
      <h2 className={SECTION_LABEL}>{title}</h2>
      {budget.uncategorised ? (
        <CategoriseHint onCategorise={onCategorise} />
      ) : (
        <WholePiece transactionId={transactionId} usageContext={usageContext} budget={budget} piece={budget.pieces[0]!} backHref={backHref} write={write} />
      )}
      {write.error !== null && (
        <p role="alert" className="t-caption rounded-control bg-warning-bg px-3 py-2 font-semibold text-warning-ink">
          {write.error}
        </p>
      )}
    </section>
  );
}

type Write = ReturnType<typeof useWrite>;

type UsageContext = Record<string, string | boolean>;

// ---- An unsplit transaction with no category (B5d) ----

// Sized as the built „Przypnij do pozycji” row it is replaced by (/pm-cpo, 2026-10-29: B5 and B5d updated to it).
function CategoriseHint({ onCategorise }: { onCategorise: () => void }) {
  return (
    <Card className={CARD}>
      <button
        type="button"
        data-track="detail-budget-categorise"
        data-budget-categorise
        onClick={onCategorise}
        className={`${LINE_BASE} flex w-full items-center gap-3 py-3 text-left focus-ring`}
      >
        <PressedLayer />
        <Icon name="tag" size={17} className="shrink-0 text-ink-muted" />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="t-strong text-ink">Najpierw nadaj kategorię</span>
          <span className="t-caption text-ink-muted">potem przypniesz do pozycji albo oznaczysz jednorazowo</span>
        </span>
        <ChevronRight />
      </button>
    </Card>
  );
}

// ---- An unsplit transaction (B5, B5b) ----

function WholePiece({
  transactionId,
  usageContext,
  budget,
  piece,
  backHref,
  write,
}: {
  transactionId: string;
  usageContext: UsageContext;
  budget: BudgetSectionView;
  piece: PieceView;
  backHref: string;
  write: Write;
}) {
  const input = { transactionId, part: piece.part };
  const unpin = () => {
    const context = actionContext();
    void write.run(() => unpinPiece(input)).then((ok) => {
      if (ok) trackAction("budget_unpinned", { piece: "whole", ...usageContext }, context);
    });
  };

  // A mark on a piece that no longer qualifies (§4.10): only its removal.
  if (!piece.qualifies) {
    return (
      <Card className={CARD}>
        {piece.pin !== null && (
          <div data-budget-pin className="flex items-center gap-3 py-3">
            <PinIcon size={17} className="shrink-0 text-ink-muted" />
            <span className="min-w-0 flex-1 t-strong break-words text-ink">{pinnedTitle(piece.pin, budget.year)}</span>
            <TextButton label="Odepnij" busy={write.busy} onClick={unpin} />
          </div>
        )}
        {piece.flagged && (
          <div data-budget-one-off className="flex items-center gap-3 py-3">
            <ZapIcon size={17} className="shrink-0 text-ink-muted" />
            <span className="min-w-0 flex-1 t-strong text-ink">Oznaczona jako jednorazowa</span>
            <TextButton
              label="Zdejmij"
              busy={write.busy}
              onClick={() => void write.run(() => unflagPiece(input)).then((ok) => {
                if (ok) trackAction("budget_one_off_flagged", { mode: "single", on: false, ...usageContext });
              })}
            />
          </div>
        )}
      </Card>
    );
  }

  const href = pickerHref(transactionId, null, backHref);
  return (
    <Card className={CARD}>
      {piece.pin === null ? (
        <Link
          href={href}
          prefetch={false}
          data-budget-pin
          className={`${LINE_BASE} flex items-center gap-3 py-3 focus-ring`}
        >
          <PressedLayer />
          <PinIcon size={17} className="shrink-0 text-ink" />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="t-strong text-ink">Przypnij do pozycji</span>
            <span className="t-caption text-ink-muted">wydatek planowany w budżecie, np. wakacje</span>
          </span>
          <ChevronRight />
        </Link>
      ) : (
        // B5b: the row opens the picker with the current item marked; „Odepnij” sits in its subline,
        // above the row's link (a stretched link, so no button is nested in a link).
        <div data-budget-pin className={`${LINE_BASE} flex items-center gap-3 py-3`}>
          <PressedLayer />
          <PinIcon size={17} className="shrink-0 text-ink" />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <Link
              href={href}
              prefetch={false}
              className={`t-strong break-words text-ink after:absolute after:inset-0 after:content-[''] focus-ring`}
            >
              {pinnedTitle(piece.pin, budget.year)}
            </Link>
            <span className="t-caption text-ink-muted">
              zmień pozycję ·{" "}
              <button
                type="button"
                data-budget-unpin
                disabled={write.busy}
                onClick={unpin}
                className={`press-text relative z-10 -my-2 py-2 font-bold text-accent disabled:opacity-(--opacity-disabled) focus-ring`}
              >
                Odepnij
              </button>
            </span>
          </span>
          <ChevronRight />
        </div>
      )}
      <OneOffSwitch
        // A fresh switch whenever the server's value changes (after a refresh).
        key={`${piece.flagged}-${piece.pin !== null}`}
        transactionId={transactionId}
        usageContext={usageContext}
        piece={piece}
        year={budget.year}
        hasPlan={budget.hasPlan}
        write={write}
      />
    </Card>
  );
}

function OneOffSwitch({
  transactionId,
  usageContext,
  piece,
  year,
  hasPlan,
  write,
}: {
  transactionId: string;
  usageContext: UsageContext;
  piece: PieceView;
  year: number;
  hasPlan: boolean;
  write: Write;
}) {
  const [on, setOn] = useState(piece.flagged);
  const pinned = piece.pin !== null;
  const unavailable = pinned || !hasPlan;
  const subline = pinned
    ? "niedostępne dla przypiętej — najpierw odepnij"
    : !hasPlan
      ? noPlanMessage(year)
      : oneOffSubline(piece);

  async function toggle() {
    if (unavailable) return;
    const context = actionContext();
    const next = !on;
    const ok = await write.run(() =>
      (next ? flagPiece : unflagPiece)({ transactionId, part: piece.part }),
    );
    if (ok) {
      setOn(next);
      trackAction("budget_one_off_flagged", { mode: "single", on: next, ...usageContext }, context);
    }
  }

  return (
    <div data-budget-one-off className="flex items-center gap-3 border-t border-line py-3">
      <ZapIcon size={17} className={`shrink-0 text-ink ${unavailable ? "opacity-(--opacity-disabled)" : ""}`} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span id="one-off-label" className="t-strong text-ink">Jednorazowy</span>
        <span id="one-off-hint" className="t-caption text-ink-muted">{subline}</span>
      </div>
      <Switch
        checked={on}
        aria-labelledby="one-off-label"
        aria-describedby="one-off-hint"
        data-track="detail-one-off"
        disabled={unavailable || write.busy}
        onCheckedChange={() => void toggle()}
      />
    </div>
  );
}

// ---- Small pieces ----

function TextButton({ label, busy, onClick }: { label: string; busy: boolean; onClick: () => void }) {
  return (
    <Button variant="text" disabled={busy} onClick={onClick} className="py-1">
      {label}
    </Button>
  );
}

function ChevronRight() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-ink-muted" aria-hidden="true">
      <IconGeometry name="chevron-right" />
    </svg>
  );
}

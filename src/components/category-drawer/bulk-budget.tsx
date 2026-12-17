"use client";

import { IconGeometry } from "@/components/icons";
import { Button } from "@/components/standard/button";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { formatNet } from "@shared/money.ts";
import { transactionCount } from "@shared/plural.ts";
import { actionContext, useUsageError } from "@/lib/usage/actions";
import {
  clearedOneOffs,
  flagButtonLabel,
  movedNote,
  oneOffClearedNote,
  pinButtonLabel,
  previewBulk,
  skipWarning,
  type BulkBudgetData,
  type BulkMode,
  type BulkPreview,
} from "@/lib/budget/bulk-preview";
import type { PickerItem } from "@/lib/budget/pin-outcome";
import { ItemList } from "./item-list";

// The bulk drawer's „Pozycja” and „Jednorazowe” modes (E3, spec §4.5, §4.10; frame B8 `JMU9P`, note
// k1IvWB): the selection's count and sum, the warning naming every reason a row will be skipped before
// saving, and — in „Pozycja” — the moved count, the items and „Przypnij N do „…””; in „Jednorazowe”
// only „Oznacz N jako jednorazowe”. The same full screen as the category mode (`sheet.tsx`): the page
// behind is hidden while it is open, and its scroll put back on close.
//
// It decides nothing about what is written: the preview (`bulk-preview.ts`) only names what the
// database will skip; the write is one call (`pinBulk`, `flagBulk`) and its counts are the database's.

export type BudgetLoad = { kind: "loading" } | { kind: "ready"; data: BulkBudgetData } | { kind: "failed" };

export function BudgetBulkScreen({
  mode,
  ids,
  load,
  segment,
  onRetry,
  onPin,
  onFlag,
  onClose,
}: {
  mode: BulkMode;
  ids: readonly string[];
  load: BudgetLoad;
  /** The Kategoria · Pozycja · Jednorazowe segment, drawn under the back link. */
  segment: ReactNode;
  onRetry: () => void;
  /** Saves the pin: `null` when it was saved, the words to show when it was not. */
  onPin: (item: PickerItem, preview: BulkPreview, data: BulkBudgetData, context: Record<string, unknown>) => Promise<string | null>;
  onFlag: (preview: BulkPreview, context: Record<string, unknown>) => Promise<string | null>;
  onClose: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useUsageError(error);
  useUsageError(load.kind === "failed", "load");

  // Hide the page behind, remember where it was scrolled to, and put both back on close (`sheet.tsx`).
  useLayoutEffect(() => {
    const scrollY = window.scrollY;
    document.documentElement.setAttribute("data-category-screen", "");
    window.scrollTo(0, 0);
    return () => {
      document.documentElement.removeAttribute("data-category-screen");
      window.scrollTo(0, scrollY);
    };
  }, []);
  useEffect(() => {
    root.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const data = load.kind === "ready" ? load.data : null;
  const item = data?.items.find((entry) => entry.id === chosen && !entry.suggestion) ?? null;
  const preview = data === null ? null : previewBulk(data, mode, mode === "pin" ? item : null);
  const total = data?.rows.length ?? ids.length;
  const warning = preview === null ? null : skipWarning(preview, total, mode);
  const moved = mode === "pin" && preview !== null ? movedNote(preview.moved) : null;
  const oneOffs = mode === "pin" && data !== null ? oneOffClearedNote(clearedOneOffs(data, item)) : null;
  const currencies = new Set(data?.rows.map((row) => row.currency) ?? []);
  const sum =
    data === null || currencies.size !== 1
      ? null
      : formatNet(
          data.rows.reduce((net, row) => net + (row.direction === "CRDT" ? row.amountMinor : -row.amountMinor), 0),
          [...currencies][0]!,
        );
  const writable = preview?.writable ?? 0;
  const ready = preview !== null && writable > 0 && (mode === "flag" || item !== null) && !busy;

  async function save() {
    if (!ready || data === null || preview === null) return;
    const context = actionContext();
    setBusy(true);
    setError(null);
    const failure = mode === "pin" ? await onPin(item!, preview, data, context) : await onFlag(preview, context);
    if (failure !== null) {
      setBusy(false);
      setError(failure);
    }
  }

  return createPortal(
    <div
      ref={root}
      role="dialog"
      aria-modal="true"
      aria-label={mode === "pin" ? "Przypnij zaznaczone do pozycji" : "Oznacz zaznaczone jako jednorazowe"}
      aria-busy={busy}
      tabIndex={-1}
      data-category-screen-root=""
      data-bulk-budget={mode}
      className="mx-auto flex min-h-dvh w-full max-w-[390px] flex-col gap-3.5 bg-canvas px-4 pt-[calc(8px+var(--top-band))] pb-[max(24px,env(safe-area-inset-bottom))] text-ink outline-none"
    >
      <button
        type="button"
        data-track="category-back"
        onClick={onClose}
        className={`press-text t-field -my-1 flex w-fit items-center gap-1 py-1 pr-3 font-semibold text-ink focus-ring`}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <IconGeometry name="chevron-left" />
        </svg>
        Transakcje
      </button>

      {segment}

      <h2 data-bulk-count className="t-field font-bold text-ink">
        {transactionCount(total)}
        {sum !== null && ` · ${sum}`}
      </h2>

      {load.kind === "loading" && (
        <p role="status" className="t-caption flex min-h-[200px] items-center justify-center text-ink-muted">
          Wczytuję…
        </p>
      )}
      {load.kind === "failed" && (
        <div role="alert" className="t-caption flex min-h-[200px] flex-col items-center justify-center gap-2 text-ink-muted">
          <p>Brak połączenia z serwerem</p>
          <Button variant="secondary" size="small" onClick={onRetry}>
            Spróbuj ponownie
          </Button>
        </div>
      )}

      {data !== null && (
        <>
          {warning !== null && (
            <p data-bulk-warning className="arrive t-caption flex items-start gap-2 rounded-control bg-warning-bg px-3 py-2.5 font-semibold text-warning-ink">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="mt-px shrink-0" aria-hidden="true">
                <IconGeometry name="split" />
              </svg>
              <span>{warning}</span>
            </p>
          )}
          {moved !== null && (
            <p data-bulk-moved className="arrive t-caption font-semibold text-ink-muted">{moved}</p>
          )}
          {oneOffs !== null && (
            <p data-bulk-one-off-cleared className="arrive t-caption font-semibold text-ink-muted">{oneOffs}</p>
          )}
          {error !== null && (
            <p role="alert" className="t-caption rounded-control bg-warning-bg px-3 py-2 font-semibold text-warning-ink">
              {error}
            </p>
          )}
          {mode === "pin" && (
            <ItemList
              items={data.items}
              years={new Set(data.rows.map((row) => row.year))}
              categories={new Set(data.rows.flatMap((row) => (row.categoryId === null ? [] : [row.categoryId])))}
              query={query}
              onQuery={setQuery}
              chosenId={chosen}
              onChoose={setChosen}
              disabled={busy}
            />
          )}
          <div className="sticky bottom-0 -mx-4 mt-auto bg-canvas px-4 pt-2 pb-[max(8px,env(safe-area-inset-bottom))]">
            {/* Package 6, AC10: what a one-off flag does to the plan, said before it is saved. */}
            {mode === "flag" && (
              <p data-bulk-one-off-note className="t-caption mb-2 text-ink-muted">
                Jednorazowy wydatek nie liczy się do planu swojej kategorii — zobaczysz go osobno pod kategorią i
                w „Nieplanowane”. Plan na kolejny rok go pominie.
              </p>
            )}
            <Button
              data-bulk-save
              data-track={mode === "pin" ? "bulk-pin" : "bulk-one-off"}
              disabled={!ready}
              onClick={() => void save()}
              className="w-full"
            >
              {mode === "pin" ? pinButtonLabel(writable, item) : flagButtonLabel(writable)}
            </Button>
          </div>
        </>
      )}
    </div>,
    document.body,
  );
}

/** The drawer's three modes (frame B8 `FypBC`): Kategoria, Pozycja, Jednorazowe. */
export type DrawerMode = "category" | BulkMode;

const SEGMENTS: readonly { mode: DrawerMode; label: string }[] = [
  { mode: "category", label: "Kategoria" },
  { mode: "pin", label: "Pozycja" },
  { mode: "flag", label: "Jednorazowe" },
];

export function ModeSegment({ mode, onMode }: { mode: DrawerMode; onMode: (mode: DrawerMode) => void }) {
  return (
    <div role="tablist" aria-label="Co zrobić z zaznaczonymi" data-bulk-modes className="flex gap-(--space-2) rounded-control bg-segment-track p-[3px]">
      {SEGMENTS.map((segment) => {
        const on = segment.mode === mode;
        return (
          <button
            key={segment.mode}
            type="button"
            role="tab"
            aria-selected={on}
            data-track="bulk-mode"
            onClick={() => onMode(segment.mode)}
            className={`t-small flex-1 rounded-segment py-[7px] focus-ring ${
              on ? "bg-surface font-bold text-ink" : "press font-medium text-ink-muted"
            }`}
          >
            {segment.label}
          </button>
        );
      })}
    </div>
  );
}

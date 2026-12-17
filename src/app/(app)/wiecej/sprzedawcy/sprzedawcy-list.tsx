"use client";

import { Button } from "@/components/standard/button";
import { Field } from "@/components/standard/field";
import { Card } from "@/components/standard/card";
import { Switch as StandardSwitch } from "@/components/standard/switch";
import { Sheet, useSheetClose } from "@/components/standard/sheet";
import { IconGeometry } from "@/components/icons";
import { actionContext, trackAction, useUsageError } from "@/lib/usage/actions";

import { useId, useRef, useState } from "react";
import {
  ALWAYS_ASK_TEXT,
  CHIPS,
  chipCounts,
  chipLabel,
  countText,
  filterRows,
  forgetQuestion,
  MIXED_TEXT,
  SPRZEDAWCY_SAVE_FAILED,
  titleLine,
  type Chip,
  type SprzedawcaRow,
} from "@shared/categories/sprzedawcy.ts";
import { CategorySheet } from "@/components/category-drawer/sheet";
import { tintClasses, toColorGroup } from "@/components/category-drawer/colours";
import { ConfirmSheet } from "@/components/month-lock/confirm-sheet";
import type { SprzedawcyOutcome } from "@/lib/sprzedawcy/outcome";
import type { DrawerCategory } from "@/lib/transakcje/category-choices";
import { deletePair, forgetMerchant, setAlwaysAsk, setMixed, setPairCategory } from "./actions";

// The Sprzedawcy list (job 4 step 2.2, spec §4.2, frame 17): search, chips, the rows and the row
// sheet. Which rows exist, their order, the chip counts and every word are decided in
// `_shared/categories/sprzedawcy.ts`; every write is a Server Action that calls a step-2.1 RPC,
// and what the database refused is said here as the action returned it. The page refreshes after a
// success, so the rows are never patched by hand.

type View = "menu" | "category" | "forget";

// 16 px: iOS zooms the page on focus below 16 px (as Kategorie, package 6 AC1).

async function attempt(write: () => Promise<SprzedawcyOutcome>): Promise<SprzedawcyOutcome> {
  try {
    return await write();
  } catch {
    return { ok: false, error: SPRZEDAWCY_SAVE_FAILED };
  }
}

export function SprzedawcyList({ rows, choices }: { rows: SprzedawcaRow[]; choices: DrawerCategory[] }) {
  const [query, setQuery] = useState("");
  // #229: `merchant_admin` `search` is sent once per search, when the box goes from empty to typed in.
  const searching = useRef(false);
  const [chip, setChip] = useState<Chip>("wszyscy");
  const [selected, setSelected] = useState<{ key: string; view: View } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useUsageError(error);

  const counts = chipCounts(rows, query);
  const shown = filterRows(rows, chip, query);
  const row = selected === null ? undefined : rows.find((candidate) => candidate.key === selected.key);

  // A row can vanish under an open sheet (clearing the last setting of a settings-only row);
  // the sheet goes with it.
  if (selected !== null && row === undefined) setSelected(null);

  function open(key: string) {
    trackAction("merchant_admin", { action: "open" });
    setError(null);
    setBusy(false);
    setSelected({ key, view: "menu" });
  }

  function show(view: View) {
    setError(null);
    if (selected !== null) setSelected({ key: selected.key, view });
  }

  function close() {
    setSelected(null);
    setError(null);
    setBusy(false);
  }

  /** Runs a write; closes the sheet when `closing`, otherwise leaves it open on the new state. `action` is the
   * `merchant_admin` action sent once the write went through (#229). */
  async function run(
    write: () => Promise<SprzedawcyOutcome>,
    closing: boolean,
    action: "always_ask_toggled" | "mixed_toggled" | "forget",
  ) {
    const context = actionContext();
    setBusy(true);
    setError(null);
    const outcome = await attempt(write);
    setBusy(false);
    if (!outcome.ok) setError(outcome.error);
    else {
      trackAction("merchant_admin", { action }, context);
      if (closing) close();
    }
  }

  return (
    <div className="mt-3">
      <Field kind="search"
        data-testid="sprzedawcy-search"
        type="search"
        value={query}
        onChange={(event) => {
          const typed = event.target.value.trim() !== "";
          if (typed && !searching.current) trackAction("merchant_admin", { action: "search" });
          searching.current = typed;
          setQuery(event.target.value);
        }}
        placeholder="Szukaj sprzedawcy"
        aria-label="Szukaj sprzedawcy"
      />

      <div role="group" aria-label="Filtr sprzedawców" className="mt-3 flex flex-wrap gap-2">
        {CHIPS.map(([id, label]) => (
          <Button
            key={id}
            type="button"
            data-testid="sprzedawcy-chip"
            data-chip={id}
            data-count={counts[id]}
            aria-pressed={chip === id}
            onClick={() => {
              if (chip !== id) trackAction("merchant_admin", { action: "filter" });
              setChip(id);
            }}
            size="small" variant={chip === id ? "ink" : "secondary"}
          >
            {chipLabel(id, label, counts[id])}
          </Button>
        ))}
      </div>

      <ul data-testid="sprzedawcy-list" className="mt-3 flex flex-col gap-2">
        {shown.map((entry) => (
          <li key={entry.key}><Card>
            <Button
              type="button"
              data-testid="sprzedawca-row"
              data-row-key={entry.key}
              data-merchant-key={entry.merchantKey}
              data-kind={entry.kind}
              data-origin={entry.origin}
              onClick={() => open(entry.key)}
              variant="text" className="flex h-auto! w-full justify-start! gap-3 px-4 py-3 text-left text-ink!"
            >
              <span className="min-w-0 flex-1">
                <span data-testid="sprzedawca-name" className="block truncate t-strong font-bold text-ink">
                  {entry.displayName}
                </span>
                {entry.titleKey !== null && (
                  <span data-testid="sprzedawca-title" className="block truncate t-small text-ink-muted">
                    {titleLine(entry.titleKey)}
                  </span>
                )}
                <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                  {entry.categoryName !== null && (
                    <span
                      data-testid="sprzedawca-badge"
                      data-greyed={entry.alwaysAsk}
                      className={`rounded-full px-2.5 py-0.5 t-caption font-bold ${entry.alwaysAsk
                        ? "bg-line text-ink-muted"
                        : tintClasses(toColorGroup(entry.categoryColorGroup))
                        }`}
                    >
                      {entry.categoryName}
                    </span>
                  )}
                  {entry.alwaysAsk && (
                    <span data-testid="sprzedawca-always-ask" className="t-caption font-semibold text-ink">
                      {ALWAYS_ASK_TEXT}
                    </span>
                  )}
                  {entry.pairId === null && entry.isMixed && (
                    <span data-testid="sprzedawca-mixed" className="t-caption font-semibold text-ink">
                      {MIXED_TEXT}
                    </span>
                  )}
                </span>
                <span data-testid="sprzedawca-taught" className="mt-1 block t-caption text-ink-muted">
                  {entry.taughtBy}
                </span>
              </span>
              <span data-testid="sprzedawca-count" className="shrink-0 t-small font-semibold text-ink-muted">
                {countText(entry.count)}
              </span>
            </Button>
          </Card></li>
        ))}
        {shown.length === 0 && (
          <li data-testid="sprzedawcy-empty" className="px-1 py-4 t-body text-ink-muted">
            {rows.length === 0 ? "Aplikacja jeszcze nikogo nie zapamiętała" : "Brak sprzedawców pasujących do wyszukiwania"}
          </li>
        )}
      </ul>

      {selected !== null && row !== undefined && selected.view === "menu" && (
        <RowSheet
          row={row}
          busy={busy}
          error={error}
          onClose={close}
          onCategory={() => show("category")}
          onForget={() => show("forget")}
          onAlwaysAsk={(on) => void run(() => setAlwaysAsk({ merchantKey: row.merchantKey, on }), false, "always_ask_toggled")}
          onMixed={(on) => void run(() => setMixed({ merchantKey: row.merchantKey, on }), false, "mixed_toggled")}
        />
      )}

      {selected !== null && row !== undefined && selected.view === "category" && row.pairId !== null && (
        <CategorySheet
          title={`Zmień kategorię · ${row.displayName}`}
          backLabel="Sprzedawcy"
          summary={
            row.titleKey !== null ? (
              <p className="t-caption text-ink-muted">{titleLine(row.titleKey)}</p>
            ) : null
          }
          load={{
            kind: "ready",
            choices: {
              categories: choices,
              frequent: [],
              frequentSharePercent: null,
              currentCategoryId: row.categoryId,
            },
            toggle: null,
          }}
          onRetry={() => undefined}
          onChoose={async (category) => {
            const pairId = row.pairId;
            if (pairId === null) return SPRZEDAWCY_SAVE_FAILED;
            const context = actionContext();
            const outcome = await attempt(() => setPairCategory({ pairId, categoryId: category.id }));
            if (outcome.ok) trackAction("merchant_admin", { action: "category_changed" }, context);
            return outcome.ok ? null : outcome.error;
          }}
          onClose={close}
        />
      )}

      {selected !== null && row !== undefined && selected.view === "forget" && (
        <ConfirmSheet
          title={forgetQuestion(row).title}
          destructive
          confirmLabel="Usuń z pamięci"
          busyLabel="Usuwam…"
          busy={busy}
          error={error}
          onConfirm={() =>
            void run(
              () =>
                row.pairId !== null
                  ? deletePair({ pairId: row.pairId })
                  : forgetMerchant({ merchantKey: row.merchantKey }),
              true,
              "forget",
            )
          }
          onClose={close}
        >
          <p data-testid="sprzedawca-forget-body" className="t-small text-ink-muted">
            {forgetQuestion(row).body}
          </p>
        </ConfirmSheet>
      )}
    </div>
  );
}

function Switch({
  label,
  hint,
  checked,
  busy,
  testId,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  busy: boolean;
  testId: string;
  onChange: (on: boolean) => void;
}) {
  const labelId = useId();
  const hintId = useId();
  return (
    <Card className="flex items-center justify-between gap-3 px-3 py-2.5">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span id={labelId} className="t-body font-bold">
          {label}
        </span>
        <span id={hintId} className="t-caption text-ink-muted">
          {hint}
        </span>
      </div>
      <StandardSwitch data-testid={testId} aria-labelledby={labelId} aria-describedby={hintId} disabled={busy} checked={checked} onCheckedChange={onChange} />
    </Card>
  );
}

// The row's sheet: Zmień kategorię (a pair only), the two switches, Usuń z pamięci. A native modal
// `<dialog>` like the other sheets. It decides nothing: each control says what the member asked.
function RowSheet({
  row,
  busy,
  error,
  onClose,
  onCategory,
  onForget,
  onAlwaysAsk,
  onMixed,
}: {
  row: SprzedawcaRow;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onCategory: () => void;
  onForget: () => void;
  onAlwaysAsk: (on: boolean) => void;
  onMixed: (on: boolean) => void;
}) {
  return (
    <Sheet title={row.displayName} busy={busy} onClose={onClose}>
      <div data-testid="sprzedawca-sheet" className="flex flex-col gap-3">
        {row.titleKey !== null && <p className="t-small text-ink-muted">{titleLine(row.titleKey)}</p>}
        {row.pairId !== null && (
          <Button
            type="button"
            data-testid="sprzedawca-change-category"
            disabled={busy}
            onClick={onCategory}
            variant="secondary" className="w-full justify-between! text-left"
          >
            <span>Zmień kategorię</span>
            <span className="flex items-center gap-2 t-small font-semibold text-ink-muted">
              {row.categoryName}
              <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><IconGeometry name="chevron-right" /></svg>
            </span>
          </Button>
        )}

        <Switch
          testId="sprzedawca-always-ask-switch"
          label="Zawsze pytaj"
          hint="Nowe transakcje tego sprzedawcy zostaną bez kategorii."
          checked={row.alwaysAsk}
          busy={busy}
          onChange={onAlwaysAsk}
        />

        {row.kind === "przelewy" && (
          <Switch
            testId="sprzedawca-mixed-switch"
            label="Rozróżniaj po tytule"
            hint="Każdy tytuł przelewu może mieć własną kategorię."
            checked={row.isMixed}
            busy={busy}
            onChange={onMixed}
          />
        )}

        {error !== null && (
          <p
            role="alert"
            data-testid="sprzedawca-error"
            className="rounded-control bg-warning-bg px-3 py-2 t-caption font-semibold text-warning-ink"
          >
            {error}
          </p>
        )}

        <div className="flex flex-col gap-1">
          <Button
            type="button"
            data-testid="sprzedawca-forget"
            disabled={busy}
            onClick={onForget}
            variant="secondary" className="w-full text-warning-ink!"
          >
            Usuń z pamięci
          </Button>
          <CloseButton busy={busy} />
        </div>
      </div>
    </Sheet>
  );
}

function CloseButton({ busy }: { busy: boolean }) {
  const close = useSheetClose();
  return <Button variant="text" disabled={busy} onClick={close} className="min-h-11 text-ink-muted!">Zamknij</Button>;
}

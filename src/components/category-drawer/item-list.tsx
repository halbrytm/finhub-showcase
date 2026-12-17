"use client";

import { IconGeometry } from "@/components/icons";
import { Card } from "@/components/standard/card";
import { ExpandChevron, ExpandGroup, ExpandItem } from "@/components/standard/expand";
import { Field } from "@/components/standard/field";

import { useId } from "react";
import { foldForSearch } from "@shared/transactions/filter.ts";
import { compareNames } from "@shared/text/names.ts";
import { LINE_BASE, PressedLayer } from "@/components/pressed-layer";
import { STATUS_LABEL, noPlanMessage, type PickerItem } from "@/lib/budget/pin-outcome";
import type { ItemStatus } from "@shared/budget/items.ts";

// The items a pin can go to, as the pin picker (frame B7 `JaSvO`) and the bulk drawer's „Pozycja”
// mode (B8 `JMU9P`) list them: a search, the *wydatek* items, then the *wpływ* items („wpływy niżej”,
// note GfYNk), each with a radio, its name, its status and a meta line; then the suggestions, greyed,
// which cannot take a pin (B3a BU018). Within a block, items of the piece's category first, then the
// rest (note GfYNk); then by plan year and by name. The current item carries „przypięta tutaj”.
//
// Package 6 (frame B7c `k5Rcm`, note `ovKE9`): the pinnable items fall in two sections — „OTWARTE”
// first (every item not *zrealizowana*: planowana, w trakcie, zaległa, or with no status), then
// „Zrealizowane · n” (status *zrealizowana*, by its figures or marked by hand, AC13), collapsed until a
// tap. Each section keeps the blocks and order above; the suggestions are unchanged.

const SECTION_LABEL = "t-label text-ink-muted uppercase";

const STATUS_CLASS: Readonly<Record<ItemStatus, string>> = {
  w_trakcie: "bg-new-bg text-new-ink",
  planowana: "bg-fill-muted text-ink-muted",
  zalegla: "bg-warning-bg text-warning-ink",
  zrealizowana: "bg-accent-soft text-accent",
};

function order(items: readonly PickerItem[], categories: ReadonlySet<string>): PickerItem[] {
  return [...items].sort(
    (a, b) =>
      Number(!categories.has(a.categoryId)) - Number(!categories.has(b.categoryId)) ||
      a.planYear - b.planYear ||
      compareNames(a.name, b.name),
  );
}

export function ItemList({
  items,
  years,
  categories,
  query,
  onQuery,
  chosenId,
  currentId = null,
  onChoose,
  disabled = false,
  hasPlan = true,
}: {
  items: readonly PickerItem[];
  /** The pieces' calendar years: an item of another year's plan says which (B7 „plan 2027 · …”). */
  years: ReadonlySet<number>;
  /** The pieces' categories: their items come first. */
  categories: ReadonlySet<string>;
  query: string;
  onQuery: (query: string) => void;
  chosenId: string | null;
  /** The item the piece is pinned to now (B5b → B7). */
  currentId?: string | null;
  onChoose: (id: string) => void;
  disabled?: boolean;
  /** Whether the pieces' year has a plan (F25): with none, an empty list says so instead of „Brak pozycji”. */
  hasPlan?: boolean;
}) {
  const name = useId();
  const folded = foldForSearch(query.trim());
  const found = folded === "" ? items : items.filter((item) => foldForSearch(item.name).includes(folded));
  const pinnable = found.filter((item) => !item.suggestion);
  const open = pinnable.filter((item) => item.status !== "zrealizowana");
  const done = pinnable.filter((item) => item.status === "zrealizowana");
  const expenses = order(open.filter((item) => item.kind === "wydatek"), categories);
  const inflows = order(open.filter((item) => item.kind === "wplyw"), categories);
  const doneExpenses = order(done.filter((item) => item.kind === "wydatek"), categories);
  const doneInflows = order(done.filter((item) => item.kind === "wplyw"), categories);
  const suggestionYears = [...new Set(found.filter((item) => item.suggestion).map((item) => item.planYear))].sort();
  const year = Math.min(...years);

  const row = (item: PickerItem, index: number) => {
    const on = chosenId === item.id;
    const meta = `${years.has(item.planYear) ? "" : `plan ${item.planYear} · `}${item.meta}`;
    return (
      <label
        key={item.id}
        data-picker-item
        className={`${LINE_BASE} flex cursor-pointer items-center gap-2.5 py-2.5 ${index > 0 ? "border-t border-line" : ""}`}
      >
        <PressedLayer />
        <input
          type="radio"
          name={name}
          value={item.id}
          checked={on}
          disabled={disabled}
          onChange={() => onChoose(item.id)}
          className="peer sr-only"
        />
        <span
          aria-hidden="true"
          className={`flex size-5 shrink-0 items-center justify-center rounded-full border-2 focus-ring-peer ${
            on ? "border-accent bg-accent" : "border-line bg-surface"
          }`}
        >
          {on && <span className="size-2 rounded-full bg-surface" />}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="t-body min-w-0 font-bold break-words text-ink">{item.name}</span>
            {item.status !== null && (
              <span className={`t-meta shrink-0 rounded-sm px-[7px] py-0.5 font-bold ${STATUS_CLASS[item.status]}`}>
                {STATUS_LABEL[item.status]}
              </span>
            )}
          </span>
          <span className="t-caption break-words text-ink-muted">{meta}</span>
          {currentId === item.id && (
            <span data-picker-current className="t-meta flex items-center gap-1 font-bold text-accent">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <IconGeometry name="check" />
              </svg>
              przypięta tutaj
            </span>
          )}
        </span>
      </label>
    );
  };

  return (
    <div className="flex flex-col gap-3.5">
      {/* The Field primitive in its search kind: one search look in the app (V11, V18). */}
      <Field
        kind="search"
        value={query}
        onChange={(event) => onQuery(event.target.value)}
        placeholder="Szukaj pozycji"
        aria-label="Szukaj pozycji"
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="search"
      />

      {items.filter((item) => !item.suggestion).length === 0 ? (
        <Card className="px-3.5 py-3.5">
          <p data-picker-empty className="t-body text-ink-muted">
            {hasPlan ? `Brak pozycji w planie ${year}` : noPlanMessage(year)}
          </p>
        </Card>
      ) : found.length === 0 ? (
        <p role="status" className="t-caption py-2 text-center text-ink-muted">
          Brak pasujących pozycji
        </p>
      ) : null}

      {expenses.length > 0 && (
        <section aria-label="Otwarte · wydatki" data-picker-open className="flex flex-col gap-2">
          <h2 className={SECTION_LABEL}>Otwarte · wydatki{inflows.length > 0 ? " (wpływy niżej)" : ""}</h2>
          <Card role="radiogroup" aria-label="Otwarte · wydatki" className="flex flex-col px-(--space-14)">
            {expenses.map(row)}
          </Card>
        </section>
      )}
      {inflows.length > 0 && (
        <section aria-label="Otwarte · wpływy" data-picker-open className="flex flex-col gap-2">
          <h2 className={SECTION_LABEL}>Otwarte · wpływy</h2>
          <Card role="radiogroup" aria-label="Otwarte · wpływy" className="flex flex-col px-(--space-14)">
            {inflows.map(row)}
          </Card>
        </section>
      )}
      {done.length > 0 && (
        <ExpandGroup className="flex flex-col">
          {/* B7c `mRvkc`: a card, a 16 px chevron, „Zrealizowane · n" 14 px semibold. The Expand primitive, with
              no indent: its content is two blocks of their own. */}
          <ExpandItem
            indent={false}
            head={({ triggerProps }) => (
              <Card>
                <button
                  {...triggerProps}
                  data-picker-done-toggle
                  data-track="budget-picker-done"
                  className="press flex w-full items-center gap-2 rounded-card px-3.5 py-3 text-left focus-ring"
                >
                  <ExpandChevron className="text-ink-muted" />
                  <span className="t-body font-semibold text-ink">Zrealizowane · {done.length}</span>
                </button>
              </Card>
            )}
          >
            <div data-picker-done className="flex flex-col gap-3.5 pt-3.5">
              {doneExpenses.length > 0 && (
                <section aria-label="Zrealizowane · wydatki" className="flex flex-col gap-2">
                  <h2 className={SECTION_LABEL}>Zrealizowane · wydatki{doneInflows.length > 0 ? " (wpływy niżej)" : ""}</h2>
                  <Card role="radiogroup" aria-label="Zrealizowane · wydatki" className="flex flex-col px-(--space-14)">
                    {doneExpenses.map(row)}
                  </Card>
                </section>
              )}
              {doneInflows.length > 0 && (
                <section aria-label="Zrealizowane · wpływy" className="flex flex-col gap-2">
                  <h2 className={SECTION_LABEL}>Zrealizowane · wpływy</h2>
                  <Card role="radiogroup" aria-label="Zrealizowane · wpływy" className="flex flex-col px-(--space-14)">
                    {doneInflows.map(row)}
                  </Card>
                </section>
              )}
            </div>
          </ExpandItem>
        </ExpandGroup>
      )}
      {suggestionYears.map((planYear) => (
        <section key={planYear} aria-label={`Propozycje · plan ${planYear}`} className="flex flex-col gap-2">
          <h2 className={SECTION_LABEL}>Propozycje · plan {planYear} (nie do przypięcia)</h2>
          <Card className="bg-surface-tint! px-(--space-14)">
            <ul className="flex flex-col">
              {order(found.filter((item) => item.suggestion && item.planYear === planYear), categories).map((item, index) => (
                <li key={item.id} data-picker-suggestion className={`flex items-center gap-2.5 py-2.5 ${index > 0 ? "border-t border-line" : ""}`}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-ink-faint" aria-hidden="true">
                    <IconGeometry name="lightbulb" />
                  </svg>
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="t-body font-bold break-words text-ink-faint">{item.name}</span>
                    <span className="t-caption font-semibold text-warning-ink">
                      Propozycja z {planYear - 1} — najpierw zachowaj ją w planie {planYear}, potem przypnij.
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        </section>
      ))}
    </div>
  );
}

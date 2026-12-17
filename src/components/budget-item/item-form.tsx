"use client";

import Link from "@/components/nav-link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { formatAmountInput } from "@shared/cash/entry.ts";
import { monthLabel } from "@shared/calendar.ts";
import { formatNet } from "@shared/money.ts";
import { polishPlural } from "@shared/plural.ts";
import { deleteItem, saveItem } from "@/app/(app)/budzet/actions";
import { saveItemAndPin, type SaveAndPinOutcome } from "@/app/(app)/budzet/item-actions";
import { CategorySheet, type SheetLoad } from "@/components/category-drawer/sheet";
import { dotClass } from "@/components/category-drawer/colours";
import { ConfirmSheet } from "@/components/month-lock/confirm-sheet";
import { Button } from "@/components/standard/button";
import { Card } from "@/components/standard/card";
import { Field } from "@/components/standard/field";
import { Segmented } from "@/components/standard/segmented";
import { Toast } from "@/components/standard/toast";
import type { ItemFormCategories, ItemFormItem } from "@/lib/budget/item-data";
import {
  ITEM_GONE, NAME_MAX_LENGTH, NAME_MISSING, SAVE_NOT_SENT, amountFieldDisplay, evaluateItemForm, inMonthOrder, itemSavedProps,
  pinnedToNewItemNotice,
  type AmountRow, type ItemFormFrom, type ItemFormState, type ItemPayload,
} from "@/lib/budget/item-form";
import {
  STALE_AMOUNTS, followSaved, mergeConflicts, reloadConflicts, sameSaved, savedAmountsOf, type Conflict, type SavedAmounts,
} from "@/lib/budget/item-follow";
import type { ItemOutcome } from "@/lib/budget/items";
import { noteNotice } from "@/lib/one-off-notice";
import { BASE_CURRENCY } from "@/lib/transakcje/view";
import { SAVE_FAILED } from "@/lib/transakcje/outcome";
import { actionContext, trackAction } from "@/lib/usage/actions";
import { ItemIcon } from "./icons";
import { MonthDropdown } from "./month-dropdown";
import { MonthSheet } from "./month-sheet";

// The item form (task E2; spec §4.5, AC29, AC30, AC30c; frames B4 `q1M15k`, B4b `b0YLy`, B4c `sCW2n`,
// B4d `TV4o9`, with the notes `OMx0d`, `xG6t1`, `jv64a`, `N2Cs8`). A component, not a route: the
// phone's full-screen route is a thin wrapper around it, and the wide screen's panel (W5, a later
// task) can host the same form.
//
// Top to bottom: „Anuluj · Nowa pozycja (Edytuj pozycję)” (#207: „Zapisz pozycję” is a button pinned at the
// bottom of the screen, above the tab bar), the name, Wydatek | Wpływ, the
// category (the category screen, K1's `CategorySheet`), the payments of the plan's year with „Razem”,
// the refunds (a *wydatek* only), the hint, and in edit mode „Usuń pozycję”. A month is picked in the
// month sheet (B4c), never typed; an amount is typed into a field like Podziel's (P4) and read by the
// app's one amount parser (`item-form.ts`); a field without the cursor shows it thousands-grouped
// („3 200,00”, B4). An item opens with its payments and refunds in month order, as B3 lists them.
// Switching to *Wpływ* folds the refunds away (200 ms, opacity and transform only; none under reduced
// motion) and keeps what was typed in them for a switch back; only a *wydatek* saves them (AC30c).
//
// What is saved is B4b's built write (`saveItem` → `budget_save_item`), which checks everything again;
// its refusals are shown here with what was typed kept. A save that did not go through says so in a
// toast with „Ponów” (the Toast primitive, `components/standard/toast.tsx`) and the form stays open (note `OMx0d`, §4.10). A save that failed because the
// device is offline also waits, and is sent again by itself — once — when the device comes back online
// (§4.10: „offline edits wait and send on reconnect”); a save started meanwhile („Ponów”, „Zapisz”)
// takes its place, so the two never both go.
//
// Every input is 16 px, below which Safari on iPhone zooms into it (the frames' 14–15 px is kept for
// the labels that are not inputs).
//
// Hosted as a panel (task E5, frame W5 `WRJHd` and its note: „ten sam formularz co B4, przyciski na
// dole”; edit mode „Usuń pozycję na dole po lewej”): `layout: "panel"` draws the panel's head (the
// title, „pozycja · plan {rok}”, ×) and its buttons at the bottom („Anuluj”, „Zapisz pozycję”) in
// place of the screen's top bar, and keeps its toast inside the panel. Everything between is the same
// form. A host may also start a new item as a *wpływ* (`start.kind`: W1d, „+ Pozycja” under PRZYCHODY).
//
// Beside the grid (round 2 of task E5, `follow`): W5 is not modal, so the item it edits can change in
// the grid while it is open, and a save sends the whole item. With `follow`, the form takes the item's
// new saved amounts into every month the member has not changed here, as they change; a month changed
// both here and in the grid is reloaded when „Zapisz” is pressed, and the save is refused with a word
// why, rather than either amount being lost unseen (`item-follow.ts`). Without it (Pozycja's own
// screen, which nothing else edits while it is open) the form keeps what it opened with, as before.

const SECTION_LABEL = "t-label text-ink-muted";
const FIELD_LABEL = "t-label uppercase text-ink-muted";
// #207: the phone route's pinned „Zapisz pozycję” bar is 68 px (10 + the 48 px button + 10) and stands on
// the tab bar. The content ends 16 px clear of it, and a field focused near the bottom scrolls to stop
// above the tab bar and the bar (`scroll-margin-bottom`, as `comment-card.tsx` does for its editor).
const SCREEN_ROOT =
  "flex flex-col gap-(--space-20) px-4 pt-1.5 pb-[calc(68px+16px)] [&_input]:scroll-mb-[calc(var(--spacing-tab-bar)+env(safe-area-inset-bottom)+68px+16px)]";
/** A refused value is `warning-ink` (V17, AC42); `alarm` is for sync failures, over plan and a loss. */
const ERROR_TEXT = "text-warning-ink";
const ERROR_BORDER = "border-warning-ink";

/** A duration token in ms, and 0 under reduced motion (AC2): the refunds' fold waits this long. */
function foldMs(): number {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return 0;
  const value = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--duration-fast"));
  return Number.isFinite(value) ? value : 0;
}

const PIN_FORMS = {
  one: "przypięta transakcja wróci",
  few: "przypięte transakcje wrócą",
  many: "przypiętych transakcji wróci",
};

/** What the form needs to know about where it is hosted. */
export interface ItemFormProps {
  plan: { id: string; year: number };
  categories: ItemFormCategories;
  /** `null` for a new item. */
  item: ItemFormItem | null;
  /** A new item's starting category and payment month (the month it was opened from; frame B7 note
   * `GfYNk`: „z kategorią i miesiącem”). */
  start?: {
    categoryId: string | null;
    paymentMonth: number | null;
    kind?: ItemFormState["kind"];
    /** „Nowa pozycja z tej transakcji” (#206): the row's title and the piece's unsigned amount. */
    name?: string;
    amountMinor?: number;
  };
  from: ItemFormFrom;
  /** „Nowa pozycja z tej transakcji” (§4.10): the piece is pinned when the item is saved. */
  pin?: { transactionId: string; part: string | null } | null;
  /** „Anuluj”: a link where the host is a route, a callback where it is a panel. A route's link may
   * be turned into a `history.back()` by `onNavigate` (it calls `preventDefault`; `form-route.tsx`). */
  cancel: { href: string; onNavigate?: (event: { preventDefault: () => void }) => void } | { onCancel: () => void };
  /** After a save; for a pinned save, `pinError` is the pin's refusal (the item is saved). */
  onSaved: (itemId: string, pinError: string | null) => void;
  /** After „Usuń pozycję”. */
  onDeleted: () => void;
  /** `screen` (default): the phone's full screen, B4. `panel`: the planning screen's side panel, W5. */
  layout?: "screen" | "panel";
  /** W5 beside the grid: follow the item's saved payments and refunds as they change while the form
   * is open (task E5 round 2). */
  follow?: boolean;
  /** Where an existing item's save goes instead of `saveItem` — W5 beside the grid, which puts it in
   * the queue of the item's own grid writes so that neither is put back by the other (round 3). */
  saveVia?: ItemSaver;
}

/** What `saveItem` takes, and a function that sends it. */
export type ItemSaveInput = Parameters<typeof saveItem>[0];
export type ItemSaver = (input: ItemSaveInput) => Promise<ItemOutcome>;

let rowCounter = 0;
function rowKey(): string {
  rowCounter += 1;
  return `row-${rowCounter}`;
}

function initialState(props: ItemFormProps): ItemFormState {
  if (props.item !== null) {
    const { item } = props;
    return {
      name: item.name,
      kind: item.kind,
      categoryId: item.categoryId,
      // In month order, as B3 lists them (refunds by year, then month), whatever order they were stored in.
      payments: inMonthOrder(item.payments)
        .map((p) => ({ key: rowKey(), month: p.month, yearOffset: 0, text: formatAmountInput(p.amountMinor) })),
      refunds: inMonthOrder(item.refunds)
        .map((r) => ({ key: rowKey(), month: r.month, yearOffset: r.yearOffset, text: formatAmountInput(r.amountMinor) })),
    };
  }
  const month = props.start?.paymentMonth ?? null;
  return {
    name: props.start?.name ?? "",
    kind: props.start?.kind ?? "wydatek",
    categoryId: props.start?.categoryId ?? null,
    payments: month === null ? [] : [{
      key: rowKey(), month, yearOffset: 0,
      text: props.start?.amountMinor === undefined ? "" : formatAmountInput(props.start.amountMinor),
    }],
    refunds: [],
  };
}

type MonthTarget =
  | { list: "payments" | "refunds"; mode: "add" }
  | { list: "payments" | "refunds"; mode: "row"; key: string };

/** A month picker that is open: the sheet on the phone, a dropdown under its field on a wide screen,
 * chosen when it opens (task E5 round 5). */
type OpenPicker = MonthTarget & { wide: boolean };

/** Where the dropdown replaces the sheet: from the width at which the planning screen puts the item
 * panel beside the grid (`md`, `side-panel.tsx`; `globals.css` „768 px”). */
const WIDE_SCREEN = "(min-width: 768px)";

function sameTarget(a: MonthTarget, b: MonthTarget): boolean {
  if (a.list !== b.list || a.mode !== b.mode) return false;
  return a.mode === "add" || (b.mode === "row" && a.key === b.key);
}

type SaveFailure = { message: string; retry: boolean; id: number };

export function ItemForm(props: ItemFormProps) {
  const { plan, categories, item, from } = props;
  const [state, setState] = useState<ItemFormState>(() => initialState(props));
  // `follow` (W5): the item's saved amounts the rows were last brought up to, and the months changed
  // both here and in the grid since („storing information from previous renders”).
  const [saved, setSaved] = useState<SavedAmounts | null>(() => (item === null ? null : savedAmountsOf(item)));
  const [conflicts, setConflicts] = useState<Conflict[]>([]);
  if (props.follow === true && item !== null && saved !== null) {
    const latest = savedAmountsOf(item);
    if (!sameSaved(saved, latest)) {
      const followed = followSaved(saved, latest, state, rowKey);
      setSaved(latest);
      setState({ ...state, payments: followed.payments, refunds: followed.refunds });
      if (followed.conflicts.length > 0) setConflicts(mergeConflicts(conflicts, followed.conflicts));
    }
  }
  const [attempted, setAttempted] = useState(false);
  // The server's own refusals that name a field (its checks are the law, `budget_save_item`).
  const [serverName, setServerName] = useState<string | null>(null);
  const [serverPayments, setServerPayments] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<SaveFailure | null>(null);
  const toastCount = useRef(0);
  const [picker, setPicker] = useState<OpenPicker | null>(null);
  const [categoryOpen, setCategoryOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  // The failed toast reports `error_shown` itself (the Toast primitive).
  // A save that failed offline and waits for the device to come back online (§4.10).
  const waitingForOnline = useRef(false);
  // #175 I1: one UUID per new-form opening, allocated on its first send and kept through every
  // retry/reconnect and render. The database uses it as the new item id; edits keep their own id.
  const creationKey = useRef<string | null>(null);

  // The refunds section folds away for a *wpływ* and comes back for a *wydatek* (B4d): `mounted` takes
  // it in and out of the layout, `shown` fades and moves it.
  const [refundsMounted, setRefundsMounted] = useState(state.kind === "wydatek");
  const [refundsShown, setRefundsShown] = useState(state.kind === "wydatek");
  const collapseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (collapseTimer.current !== null) clearTimeout(collapseTimer.current);
  }, []);

  // A row added through the month sheet takes the cursor once the sheet is gone (as Podziel's P2c).
  const inputs = useRef(new Map<string, HTMLInputElement>());
  const pendingFocus = useRef<string | null>(null);
  useEffect(() => {
    if (picker !== null || pendingFocus.current === null) return;
    inputs.current.get(pendingFocus.current)?.focus({ preventScroll: true });
    pendingFocus.current = null;
  });

  function registerInput(key: string, element: HTMLInputElement | null) {
    if (element === null) inputs.current.delete(key);
    else inputs.current.set(key, element);
  }

  const evaluation = evaluateItemForm(state);
  const show = attempted;
  const nameError = serverName ?? (show ? evaluation.nameError : null);
  const categoryError = show ? evaluation.categoryError : null;
  const paymentsError = show ? evaluation.paymentsError ?? (state.payments.length === 0 ? serverPayments : null) : null;
  const rowErrors = show ? evaluation.rowErrors : {};
  const expense = state.kind === "wydatek";
  const total = evaluation.paymentsTotalMinor;

  // The month picker that is open, whichever of the sheet and the dropdown draws it.
  const pickerTitle = picker?.list === "refunds" ? "Miesiąc zwrotu" : "Miesiąc płatności";
  let pickerSelected: { month: number; yearOffset: 0 | 1 } | null = null;
  if (picker !== null && picker.mode === "row") {
    const row = state[picker.list].find((entry) => entry.key === picker.key);
    if (row !== undefined) pickerSelected = { month: row.month, yearOffset: row.yearOffset };
  }
  // On a wide screen the dropdown is drawn by the section that holds the field it belongs to.
  const monthDropdown = picker !== null && picker.wide
    ? {
        at: picker.mode === "row" ? picker.key : null,
        node: (
          <MonthDropdown
            label={pickerTitle}
            planYear={plan.year}
            withNextYear={picker.list === "refunds"}
            selected={pickerSelected}
            onPick={pickMonth}
            onClose={() => setPicker(null)}
          />
        ),
      }
    : null;

  const allCategories = categories.retired === null ? categories.list : [...categories.list, categories.retired];
  const category = allCategories.find((entry) => entry.id === state.categoryId) ?? null;

  function update(change: (held: ItemFormState) => ItemFormState) {
    setState(change);
    setToast(null);
  }

  function setKind(kind: ItemFormState["kind"]) {
    if (kind === state.kind) return;
    update((held) => ({ ...held, kind }));
    if (collapseTimer.current !== null) clearTimeout(collapseTimer.current);
    if (kind === "wplyw") {
      setRefundsShown(false);
      collapseTimer.current = setTimeout(() => setRefundsMounted(false), foldMs());
    } else {
      setRefundsMounted(true);
      // Drawn hidden first, then shown, so that the change is animated.
      requestAnimationFrame(() => requestAnimationFrame(() => setRefundsShown(true)));
    }
  }

  function setRowText(list: "payments" | "refunds", key: string, text: string) {
    update((held) => ({ ...held, [list]: held[list].map((row) => (row.key === key ? { ...row, text } : row)) }));
  }

  function removeRow(list: "payments" | "refunds", key: string) {
    update((held) => ({ ...held, [list]: held[list].filter((row) => row.key !== key) }));
  }

  function openMonth(target: MonthTarget) {
    // The field of an open dropdown closes it again, as a select's does.
    if (picker !== null && picker.wide && sameTarget(picker, target)) {
      setPicker(null);
      return;
    }
    const wide = typeof window.matchMedia === "function" && window.matchMedia(WIDE_SCREEN).matches;
    setPicker({ ...target, wide });
  }

  function pickMonth(month: number, yearOffset: 0 | 1) {
    const target = picker;
    // The phone's sheet leaves by its own exit and clears the picker from its `onClose`.
    if (target === null || target.wide) setPicker(null);
    if (target === null) return;
    if (target.mode === "add") {
      const key = rowKey();
      pendingFocus.current = key;
      update((held) => ({ ...held, [target.list]: [...held[target.list], { key, month, yearOffset, text: "" }] }));
      if (target.list === "payments") setServerPayments(null);
    } else {
      update((held) => ({
        ...held,
        [target.list]: held[target.list].map((row) => (row.key === target.key ? { ...row, month, yearOffset } : row)),
      }));
    }
  }

  function failed(message: string, retry: boolean) {
    toastCount.current += 1;
    setToast({ message, retry, id: toastCount.current });
  }

  async function save() {
    if (busy) return;
    // Whatever started this save, it is the one that goes: a waiting automatic one is off.
    waitingForOnline.current = false;
    setAttempted(true);
    setServerName(null);
    setToast(null);
    // `follow` (W5): a month changed here and in the grid meanwhile is not saved over either; its rows
    // are reloaded with what is saved, and the member saves again having seen them.
    if (props.follow === true && saved !== null && conflicts.length > 0) {
      const reloaded = reloadConflicts(saved, state, conflicts, rowKey);
      setConflicts([]);
      if (reloaded.stale.length > 0) {
        setState({ ...state, payments: reloaded.payments, refunds: reloaded.refunds });
        failed(STALE_AMOUNTS, false);
        return;
      }
    }
    const payload: ItemPayload | null = evaluation.payload;
    if (payload === null) return;
    const context = actionContext();
    setBusy(true);
    const input = {
      ...(item === null
        ? { planId: plan.id, creationKey: creationKey.current ??= crypto.randomUUID() }
        : { id: item.id }),
      ...(item?.suggestion === true ? { suggestion: false } : {}),
      ...payload,
      refunds: payload.kind === "wydatek" ? payload.refunds : [],
    };
    let outcome: ItemOutcome | SaveAndPinOutcome;
    try {
      outcome = item === null && props.pin != null
        ? await saveItemAndPin({ item: input, piece: props.pin })
        : await (item !== null && props.saveVia !== undefined ? props.saveVia(input) : saveItem(input));
    } catch {
      outcome = { ok: false, reason: "save-failed" };
    }
    if (outcome.ok) {
      trackAction("budget_item_saved", itemSavedProps(payload, item === null, from), context);
      // The busy state stays on until the host moves on, so „Zapisz” cannot be pressed twice.
      const pinError: string | null = "pinError" in outcome ? (outcome.pinError as string | null) : null;
      // Saved and pinned: the details screen the host returns to says so once (frame B7 note `GfYNk`).
      // A refused pin says nothing there: the host goes back to the picker instead.
      if (props.pin != null && "pinError" in outcome && pinError === null) {
        noteNotice(`/transakcje/${props.pin.transactionId}`, pinnedToNewItemNotice(payload.name));
      }
      props.onSaved(outcome.itemId, pinError);
      return;
    }
    setBusy(false);
    switch (outcome.reason) {
      case "no-payment":
        setServerPayments(outcome.message);
        return;
      case "name-empty":
        setServerName(NAME_MISSING);
        return;
      case "not-found":
        failed(ITEM_GONE, false);
        return;
      default:
        failed(SAVE_NOT_SENT, true);
        if (navigator.onLine === false) waitingForOnline.current = true;
    }
  }

  // The `online` event sends the waiting save with the form as it is then (what was typed since
  // included), through the same path as „Ponów”: `latestSave` is this render's `save`.
  const latestSave = useRef(save);
  useEffect(() => {
    latestSave.current = save;
  });
  useEffect(() => {
    const online = () => {
      if (!waitingForOnline.current) return;
      waitingForOnline.current = false;
      void latestSave.current();
    };
    window.addEventListener("online", online);
    return () => window.removeEventListener("online", online);
  }, []);

  async function remove() {
    if (item === null || deleting) return;
    const context = actionContext();
    setDeleting(true);
    setDeleteError(null);
    let outcome: Awaited<ReturnType<typeof deleteItem>>;
    try {
      outcome = await deleteItem({ itemId: item.id });
    } catch {
      outcome = { ok: false, reason: "save-failed" };
    }
    if (outcome.ok || outcome.reason === "not-found") {
      // #229: a plan corrected by deleting an item (not one that was already gone).
      if (outcome.ok) trackAction("budget_item_deleted", { from: "item_form" }, context);
      props.onDeleted();
      return;
    }
    setDeleting(false);
    setDeleteError(SAVE_FAILED);
  }

  const sheetLoad: SheetLoad = {
    kind: "ready",
    choices: {
      categories: categories.list,
      frequent: categories.frequent,
      frequentSharePercent: null,
      currentCategoryId: state.categoryId,
    },
    toggle: null,
  };

  const title = item === null ? "Nowa pozycja" : "Edytuj pozycję";
  const cancelClass = "press-text justify-self-start py-2 pr-3 t-body font-semibold text-ink-muted focus-ring";
  const panel = props.layout === "panel";
  const onCancel = "onCancel" in props.cancel ? props.cancel.onCancel : null;

  return (
    <div aria-busy={busy} data-sections className={panel ? "flex flex-col gap-(--space-20)" : SCREEN_ROOT}>
      {panel ? (
        // W5 `udOxS`: the title, its meta and × (the panel's way out, as „Anuluj”).
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-0.5">
            <h2 className="truncate t-title text-ink">{title}</h2>
            <span className="t-caption text-ink-muted">pozycja · plan {plan.year}</span>
          </div>
          {"href" in props.cancel ? null : (
            <button
              type="button"
              aria-label="Zamknij"
              data-track="flow-back"
              onClick={onCancel ?? undefined}
              className={`press flex size-8 shrink-0 items-center justify-center rounded-full text-ink-muted focus-ring`}
            >
              <ItemIcon name="x" size={20} />
            </button>
          )}
        </div>
      ) : (
      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
        {"href" in props.cancel ? (
          <Link href={props.cancel.href} onNavigate={props.cancel.onNavigate} prefetch={false} data-track="flow-back" data-back className={cancelClass}>
            Anuluj
          </Link>
        ) : (
          <button type="button" data-track="flow-back" onClick={props.cancel.onCancel} className={cancelClass}>
            Anuluj
          </button>
        )}
        <h1 className="t-title text-ink">{title}</h1>
        {/* #207: „Zapisz pozycję” moved to the pinned bottom button; this column keeps the title centred. */}
        <span aria-hidden="true" />
      </div>
      )}

      <Field
        id="item-name"
        label="NAZWA"
        type="text"
        value={state.name}
        maxLength={NAME_MAX_LENGTH}
        onChange={(event) => {
          setServerName(null);
          update((held) => ({ ...held, name: event.target.value }));
        }}
        autoComplete="off"
        enterKeyHint="next"
        error={nameError ?? undefined}
      />

      <Segmented
        aria-label="Rodzaj"
        options={[
          { value: "wydatek", label: "Wydatek" },
          { value: "wplyw", label: "Wpływ" },
        ]}
        value={state.kind}
        onChange={setKind}
      />

      <div className="flex flex-col gap-(--space-8)">
        <span id="item-category-label" className={FIELD_LABEL}>KATEGORIA</span>
        <button
          type="button"
          aria-haspopup="dialog"
          aria-labelledby="item-category-label item-category-value"
          aria-describedby={categoryError !== null ? "item-category-error" : undefined}
          onClick={() => setCategoryOpen(true)}
          className={`press flex h-12 w-full items-center gap-2 rounded-control border bg-surface px-[14px] text-left focus-ring ${
            categoryError !== null ? ERROR_BORDER : "border-line"
          }`}
        >
          {category !== null && (
            <span aria-hidden="true" className={`size-[9px] shrink-0 rounded-full ${dotClass(category.colorGroup)}`} />
          )}
          <span
            id="item-category-value"
            className={`min-w-0 flex-1 truncate t-field ${category === null ? "text-ink-muted" : "text-ink"}`}
          >
            {category?.name ?? "Wybierz kategorię"}
          </span>
          <ItemIcon name="chevron-right" size={16} className="shrink-0 text-ink-faint" />
        </button>
        {categoryError !== null && <FieldError id="item-category-error" message={categoryError} />}
      </div>

      <AmountSection
        title={`PŁATNOŚCI · PLAN ${plan.year}`}
        total={total === null ? null : `Razem ${formatNet(expense ? -total : total, BASE_CURRENCY, { wholeUnits: true })}`}
        rows={state.payments}
        planYear={plan.year}
        error={paymentsError}
        rowErrors={rowErrors}
        addLabel="Dodaj płatność"
        amountLabel="Kwota płatności"
        onInput={registerInput}
        onAdd={() => openMonth({ list: "payments", mode: "add" })}
        onMonth={(key) => openMonth({ list: "payments", mode: "row", key })}
        dropdown={picker !== null && picker.wide && picker.list === "payments" ? monthDropdown : null}
        onText={(key, text) => setRowText("payments", key, text)}
        onRemove={(key) => removeRow("payments", key)}
      />

      {refundsMounted && (
        <div
          data-item-refunds
          aria-hidden={!refundsShown}
          className={`transition-[opacity,transform] duration-(--duration-fast) ease-(--ease-exit) ${
            refundsShown ? "translate-y-0 opacity-100" : "pointer-events-none -translate-y-1 opacity-0"
          }`}
        >
          <AmountSection
            title="ZWROTY · OPCJONALNIE"
            total={null}
            rows={state.refunds}
            planYear={plan.year}
            error={null}
            rowErrors={rowErrors}
            addLabel="Dodaj zwrot"
            amountLabel="Kwota zwrotu"
            onInput={registerInput}
            onAdd={() => openMonth({ list: "refunds", mode: "add" })}
            onMonth={(key) => openMonth({ list: "refunds", mode: "row", key })}
            dropdown={picker !== null && picker.wide && picker.list === "refunds" ? monthDropdown : null}
            onText={(key, text) => setRowText("refunds", key, text)}
            onRemove={(key) => removeRow("refunds", key)}
          />
        </div>
      )}

      <p className="t-meta text-ink-muted">
        {expense
          ? "Płatności tylko z roku planu. Zwrot może przypaść też w następnym roku: nie liczy się wtedy w tym planie, a sam pojawi się w siatce planu następnego roku. Kwoty zawsze dodatnie — znak wynika z rodzaju."
          : "Płatności tylko z roku planu. Kwoty zawsze dodatnie — znak wynika z rodzaju."}
      </p>

      {panel ? (
        // W5 `g5EIz`: the buttons at the bottom, „Usuń pozycję” on the left in edit mode (note).
        <div className="flex items-center gap-2.5">
          {item !== null && (
            <Button
              variant="destructive-text"
              data-track="budget-item-delete"
              onClick={() => setConfirmDelete(true)}
              className="py-2 pr-2"
            >
              Usuń pozycję
            </Button>
          )}
          <span className="flex-1" />
          <Button variant="secondary" size="small" data-track="flow-back" onClick={onCancel ?? undefined}>
            Anuluj
          </Button>
          <Button size="small" data-track="budget-item-save" data-item-save disabled={busy} onClick={() => void save()}>
            Zapisz pozycję
          </Button>
        </div>
      ) : item !== null && (
        <Button
          variant="destructive-text"
          data-track="budget-item-delete"
          onClick={() => setConfirmDelete(true)}
          className="self-center py-2.5"
        >
          Usuń pozycję
        </Button>
      )}

      {picker !== null && !picker.wide && (
        <MonthSheet
          title={pickerTitle}
          planYear={plan.year}
          withNextYear={picker.list === "refunds"}
          selected={pickerSelected}
          onPick={pickMonth}
          onClose={() => setPicker(null)}
        />
      )}

      {categoryOpen && (
        <CategorySheet
          title="Kategoria pozycji"
          heading="Kategoria pozycji"
          backLabel="Pozycja"
          summary={null}
          load={sheetLoad}
          onRetry={() => undefined}
          onChoose={async (picked) => {
            update((held) => ({ ...held, categoryId: picked.id }));
            return null;
          }}
          onClose={() => setCategoryOpen(false)}
        />
      )}

      {confirmDelete && item !== null && (
        <DeleteConfirm
          name={state.name.trim() || item.name}
          pinCount={item.pinCount}
          busy={deleting}
          error={deleteError}
          onConfirm={() => void remove()}
          onClose={() => {
            setConfirmDelete(false);
            setDeleteError(null);
          }}
        />
      )}

      {!panel && (
        // #207: the phone's pinned save button, above the tab bar and the safe area, in the 390 px column.
        <div data-toast-floor className="fixed inset-x-0 bottom-[calc(var(--spacing-tab-bar)+env(safe-area-inset-bottom))] z-30 mx-auto w-full max-w-[390px] bg-canvas px-4 py-[10px]">
          <Button data-track="budget-item-save" data-item-save disabled={busy} onClick={() => void save()} className="w-full">
            {busy ? "Zapisuję…" : "Zapisz pozycję"}
          </Button>
        </div>
      )}

      {/* AC66: in the plan's panel the toast stands 10 px above the panel's bottom edge, inside the panel
          (`(plan)/area.css`, `[data-panel-toast]`); on its own screen it follows the Toast's floor rule. */}
      <div data-panel-toast={panel ? "" : undefined} className="contents">
      <Toast
        toast={
          toast === null
            ? null
            : {
                id: toast.id,
                message: toast.message,
                phase: "failed",
                retry: toast.retry ? { track: "budget-item-save", onRetry: () => void save() } : undefined,
              }
        }
        onDone={(id) => setToast((held) => (held?.id === id ? null : held))}
      />
      </div>
    </div>
  );
}

function FieldError({ message, id }: { message: string; id?: string }) {
  return (
    <p id={id} role="alert" className={`flex items-center gap-2 t-caption font-semibold ${ERROR_TEXT}`}>
      <ItemIcon name="circle-alert" size={16} className="shrink-0" />
      {message}
    </p>
  );
}

/** A row's month as the field shows it: its name, with its year when it is the next year's. */
function rowMonthLabel(row: AmountRow, planYear: number): string {
  const key = `${planYear + row.yearOffset}-${String(row.month).padStart(2, "0")}`;
  const label = monthLabel(key);
  return row.yearOffset === 0 ? (label.split(" ")[0] ?? label) : label;
}

// One card of payment or refund rows (frames B4 `cvGA8`, `ZRM1C`; B4b `iPc6Q`): each row a month (the
// month sheet), an amount and „×”; then „Dodaj …”. B4b: with no row, the card is outlined red and says
// AC29's words above „Dodaj płatność”; a row whose amount does not read is outlined and says why.
function AmountSection({
  title,
  total,
  rows,
  planYear,
  error,
  rowErrors,
  addLabel,
  amountLabel,
  onInput,
  onAdd,
  onMonth,
  dropdown,
  onText,
  onRemove,
}: {
  title: string;
  total: string | null;
  rows: AmountRow[];
  planYear: number;
  error: string | null;
  rowErrors: Record<string, string>;
  addLabel: string;
  amountLabel: string;
  onInput: (key: string, element: HTMLInputElement | null) => void;
  onAdd: () => void;
  onMonth: (key: string) => void;
  /** The wide screen's month dropdown, when it is open in this card: under the row `at`, or under
   * „Dodaj …” when `at` is `null`. */
  dropdown: { at: string | null; node: ReactNode } | null;
  onText: (key: string, text: string) => void;
  onRemove: (key: string) => void;
}) {
  // The field with the cursor shows its text as typed; the others show it as Podziel draws an amount,
  // thousands grouped (`amountFieldDisplay`).
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  return (
    <section aria-label={title} className="flex flex-col gap-(--space-8)">
      <div className="flex items-center justify-between gap-2">
        <h2 className={SECTION_LABEL}>{title}</h2>
        {total !== null && <span className="t-small font-bold whitespace-nowrap text-ink-muted">{total}</span>}
      </div>
      <Card className={`flex flex-col px-3 py-1 ${error !== null ? "border-warning-ink!" : ""}`}>
        {error !== null && (
          <>
            <p role="alert" data-item-payments-error className={`flex items-center gap-2 py-3 t-caption font-semibold ${ERROR_TEXT}`}>
              <ItemIcon name="circle-alert" size={16} className="shrink-0" />
              {error}
            </p>
            <div aria-hidden="true" className="h-px bg-line" />
          </>
        )}
        {rows.map((row) => {
          const rowError = rowErrors[row.key] ?? null;
          const month = rowMonthLabel(row, planYear);
          return (
            <div key={row.key} data-item-row>
              <div className="flex items-center gap-2 py-2">
                <div className="relative min-w-0 flex-1">
                  <button
                    type="button"
                    aria-haspopup={dropdown?.at === row.key ? "listbox" : "dialog"}
                    aria-expanded={dropdown?.at === row.key ? true : undefined}
                    aria-label={`Miesiąc: ${month}`}
                    onClick={() => onMonth(row.key)}
                    className="press flex h-10 w-full min-w-0 items-center gap-1.5 rounded-control bg-canvas px-3 text-left focus-ring"
                  >
                    <span className="min-w-0 flex-1 truncate t-body font-semibold text-ink">{month}</span>
                    <ItemIcon name="chevron-down" size={16} className="shrink-0 text-ink-muted" />
                  </button>
                  {dropdown?.at === row.key && dropdown.node}
                </div>
                <label
                  className={`flex h-10 w-[130px] shrink-0 items-center rounded-control border bg-canvas px-3 ${
                    rowError !== null ? ERROR_BORDER : "border-transparent focus-within:border-accent"
                  }`}
                >
                  <input
                    ref={(element) => onInput(row.key, element)}
                    type="text"
                    inputMode="decimal"
                    value={focusedKey === row.key ? row.text : amountFieldDisplay(row.text)}
                    onChange={(event) => onText(row.key, event.target.value)}
                    onFocus={() => setFocusedKey(row.key)}
                    onBlur={() => setFocusedKey((held) => (held === row.key ? null : held))}
                    placeholder="0,00"
                    autoComplete="off"
                    autoCorrect="off"
                    spellCheck={false}
                    enterKeyHint="done"
                    aria-label={`${amountLabel}: ${month}`}
                    aria-invalid={rowError !== null}
                    className="min-w-0 flex-1 bg-transparent text-right t-field font-semibold text-ink outline-none placeholder:text-ink-muted"
                  />
                </label>
                <button
                  type="button"
                  aria-label={`Usuń: ${month}`}
                  onClick={() => onRemove(row.key)}
                  className="press flex size-8 shrink-0 items-center justify-center rounded-full text-ink-muted focus-ring"
                >
                  <ItemIcon name="x" size={16} />
                </button>
              </div>
              {rowError !== null && (
                <p role="alert" className={`flex items-center gap-2 pb-2.5 t-caption font-semibold ${ERROR_TEXT}`}>
                  <ItemIcon name="circle-alert" size={16} className="shrink-0" />
                  {rowError}
                </p>
              )}
              <div aria-hidden="true" className="h-px bg-line" />
            </div>
          );
        })}
        <div className="relative">
          <Button
            variant="text"
            aria-haspopup={dropdown?.at === null ? "listbox" : undefined}
            aria-expanded={dropdown?.at === null ? true : undefined}
            onClick={onAdd}
            className="my-3"
          >
            <ItemIcon name="plus" size={16} className="shrink-0" />
            {addLabel}
          </Button>
          {dropdown?.at === null && dropdown.node}
        </div>
      </Card>
    </section>
  );
}

/** „Usuń pozycję” (B3 note `SJDMw`, §4.10): the confirmation names the pins that go back to their
 * categories. */
export function DeleteConfirm({
  name,
  pinCount,
  busy,
  error,
  onConfirm,
  onClose,
}: {
  name: string;
  pinCount: number;
  busy: boolean;
  error: string | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <ConfirmSheet
      title={`Usunąć „${name}”?`}
      confirmLabel="Usuń pozycję"
      busyLabel="Usuwam…"
      busy={busy}
      error={error}
      onConfirm={onConfirm}
      onClose={onClose}
      destructive
    >
      {pinCount > 0 && (
        <p className="t-small text-ink-muted">
          {pinCount} {polishPlural(pinCount, PIN_FORMS)} do swoich kategorii.
        </p>
      )}
    </ConfirmSheet>
  );
}

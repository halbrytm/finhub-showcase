"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { IconGeometry } from "@/components/icons";
import Link from "@/components/nav-link";
import { useNavigate, useNavigationActions } from "@/components/navigation-provider";
import { PinIcon, ZapIcon } from "@/components/category-drawer/budget-icons";
import { tintClasses } from "@/components/category-drawer/colours";
import { CategorySheet, type SheetLoad } from "@/components/category-drawer/sheet";
import { Button } from "@/components/standard/button";
import { Card } from "@/components/standard/card";
import { ExpandChevron, ExpandGroup, ExpandItem } from "@/components/standard/expand";
import { Field } from "@/components/standard/field";
import { Sheet, useSheetClose } from "@/components/standard/sheet";
import { LINE_BASE, PressedLayer } from "@/components/pressed-layer";
import { formatAmountInput } from "@shared/cash/entry.ts";
import { FREQUENT_CATEGORY_COUNT } from "@shared/categorise/frequent.ts";
import { currencySymbol } from "@shared/money.ts";
import { compareNames } from "@shared/text/names.ts";
import { plainAmount, remainderText } from "@shared/transactions/split-edit.ts";
import {
  PART_COMMENT_LIMIT,
  buildCzesciSave,
  evaluateCzesci,
  type BudgetContext,
  type BudgetPlace,
  type EditorOrigin,
  type EditorRow,
  type PieceBlock,
  type PieceDraft,
  type PieceEvaluation,
  type RemovedPart,
  type StoredPiece,
} from "@shared/transactions/czesci-edit.ts";
import { partCommentsBucket } from "@shared/usage/buckets.ts";
import { actionContext, trackAction, useUsageError, useUsageFlow } from "@/lib/usage/actions";
import { noPlanMessage, pieceRefusal, type BudgetSectionView, type PickerItem } from "@/lib/budget/pin-outcome";
import { firstLine } from "@/lib/comments/view";
import { OPEN_BOOKED, type CzesciEditorData, type EditorCategory, type SplitOutcome } from "@/lib/transakcje/czesci-view";
import type { DetailsView } from "@/lib/transakcje/details";
import { SAVE_FAILED } from "@/lib/transakcje/outcome";
import { saveCzesci } from "../czesci-actions";

// The CZĘŚCI card as the editor (CZĘŚCI spec 2026-11-09 §4.2, frames CZ4–CZ7, rules
// `.ai/design/split-part-comments/frames/NOTE.md`): the remainder row, one row per extra part (category badge, amount
// field, „×”), „Dodaj kategorię”, the hint or one message, then Anuluj | Zapisz. It is Podziel's screen
// (the former `podziel/podziel-screen.tsx`, removed in 3.4) drawn in the details card on the standard's primitives.
//
// Steps 3.1 and 3.2: amounts, categories, rows, and under each row its comment and budget place (the line „Komentarz i
// budżet” and the panel it opens, one row open at a time). Step 3.3: „×” on a part that has a stored comment asks sheet
// CZ8 first, and leaving with unsaved changes asks sheet CZ9 (below).
// All the arithmetic — the remainder on every
// keystroke, „Maksymalnie X zł”, whether „Zapisz” is on, the payload — is `_shared/transactions/czesci-edit.ts`; this
// file holds the typing and draws what comes back. What the database accepts is its own business: `save_czesci` checks
// everything again, and a refusal is shown here with the entries kept (AC35, AC37).
//
// Edit mode is in the address (`?edycja=czesci`, AC20/AC21): opening it is a navigation, and „Zapisz” and „Anuluj”
// replace the address with the same one without it. The part's category (frame P2b) is the category screen
// (`CategorySheet`) in its own mode, as Podziel used it: state inside this component, not a route, so what was typed
// survives it.
//
// Leaving with unsaved changes (AC39–AC41, spec §7). Every opening of edit mode pushes a same-URL history entry, the
// sentinel, so browser back is a `popstate` this editor sees before the page changes. With changes it opens CZ9 and, if
// the member stays, pushes the sentinel again; with none it goes back once more, to read mode. Zapisz and Anuluj consume
// the sentinel with `history.back()` and only then replace the address, so back never lands on a dead `?edycja` entry.
// A tab and „‹ Transakcje” ask a leave-guard this editor registers with the navigation provider
// (`navigation-provider.tsx`). A refresh is not intercepted.
//
// A pending hold booked by a sync while the editor is open: the save is refused, the typed parts are dropped (the rows go
// back to what is saved) and the message offers the booked row's details (AC36, as Podziel did).
//
// Every amount input is 16 px or more (the Field's), below which Safari on iPhone zooms into it.

const SECTION_LABEL = "t-label text-ink-muted uppercase";

/** What the category screen was opened for. */
type Picker = { kind: "add" } | { kind: "remainder" } | { kind: "part"; key: string };

const REMAINDER_UNSET = "Wybierz kategorię";
const LINE_EMPTY = "Komentarz i budżet";

/** The message under a field takes the row's width, right-aligned at the field's edge (as Podziel's `pr-11`), not the
 * 132 px of the field's column: the Field's own paragraph, taken out of the flow just under the field. */
const FIELD_MESSAGE = "[&_p]:absolute [&_p]:top-full [&_p]:right-0 [&_p]:mt-(--space-4) [&_p]:w-max [&_p]:text-right";

// Podziel's hint and messages (the former `podziel-screen.tsx` HINT; spec §4.2: „the hint and the messages are Podziel's”).
const HINT = {
  // The remainder only.
  fresh: "Reszta to kwota transakcji minus pozostałe części — liczy się sama. Kategorię reszty zmienisz tapnięciem.",
  // The cursor is in a new, empty field.
  empty:
    "Kursor stoi w polu nowej części. Reszta przeliczy się od pierwszej cyfry. Pusta kwota albo 0,00 wyłącza „Zapisz”.",
  // Typing.
  typing: "Reszta przelicza się przy każdej cyfrze.",
  // Parts at rest.
  rest: "Reszta to kwota transakcji minus pozostałe części — liczy się sama. „×” oddaje kwotę części do reszty.",
  // The remainder is 0,00 or less. Replaces the others while it lasts (AC29).
  tooLarge: "Reszta musi zostać większa od zera. Żeby przenieść całą kwotę, zmień kategorię transakcji.",
} as const;

/** The category screen's own wording (frame P2b, reused as it is, spec §3). */
const PICKER_TITLE = "Kategoria części";
const PICKER_BACK = "Transakcja";

/** AC32a: an amount that cannot be read (the standard's refused Field). */
const AMOUNT_UNREADABLE = "Wpisz kwotę, np. 12,50";

export function CzesciEditor({
  transactionId,
  label,
  origin,
  currency,
  editor,
  usageContext,
  backHref,
}: {
  transactionId: string;
  /** The section's label: „Części” for a split transaction, „Kategoria” for one being split (CZ7). */
  label: string;
  /** The transaction as stored when edit mode opened. */
  origin: EditorOrigin;
  currency: string;
  editor: CzesciEditorData;
  /** §2 „Transaction context" of the row, for `flow_ended` `split`: coarse buckets and slugs only. */
  usageContext: Record<string, string | boolean>;
  /** Where the screen goes back to; the booked row's details go with it. */
  backHref: string;
}) {
  const navigate = useNavigate();
  const navigation = useNavigationActions();
  const categoryById = new Map<string, EditorCategory>(editor.categories.map((entry) => [entry.id, entry]));

  const [remainderId, setRemainderId] = useState<string | null>(origin.remainderCategoryId);
  const [rows, setRows] = useState<EditorRow[]>(() => storedRows(origin));
  const [remainderDraft, setRemainderDraft] = useState<PieceDraft>(() => draftOf(origin.remainderPiece));
  // Parts removed with „×” that had a stored comment, each with its answer to CZ8.
  const [removed, setRemoved] = useState<RemovedPart[]>([]);
  // The text of a removed part CZ8 appends when it is not the stored one (a comment typed in this edit).
  const [appended, setAppended] = useState<{ part: string; body: string }[]>([]);
  // CZ8: the row whose „×” is waiting for an answer. CZ9: what to do if the member leaves, and if they stay.
  const [asking, setAsking] = useState<string | null>(null);
  const [leaving, setLeaving] = useState<{ discard: () => void; keep: () => void } | null>(null);
  // `flow_ended` `split` never carries `tx_new` (usage-events §2 „Transaction context”): the details cleared it already.
  const flowContext = Object.fromEntries(Object.entries(usageContext).filter(([key]) => key !== "tx_new"));
  const nextKey = useRef(0);
  const [picker, setPicker] = useState<Picker | null>(null);
  // The field that has the cursor, and the one last typed in: „Maksymalnie" stays under the latter when the cursor
  // has left it.
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useUsageError(error);
  // The booked row's details, while the message of a hold booked meanwhile is shown.
  const [bookedHref, setBookedHref] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  // A row added through the category screen takes the cursor as soon as the screen is out of the way (AC24).
  const pendingFocus = useRef<string | null>(null);
  useEffect(() => {
    if (picker !== null || pendingFocus.current === null) return;
    const key = pendingFocus.current;
    pendingFocus.current = null;
    box.current?.querySelector<HTMLInputElement>(`input[data-editor-amount="${key}"]`)?.focus({ preventScroll: true });
  });

  // What each piece needs to be offered a place in the budget (display only; the database's guard decides).
  const budgetContext: BudgetContext = {
    year: editor.budget.year,
    hasPlan: editor.budget.hasPlan,
    outsideTotals: editor.budget.outsideTotals,
    sides: editor.budget.sides,
    categories: Object.fromEntries(
      editor.categories.map((entry) => [entry.id, { isOwnTransfer: entry.isOwnTransfer, countsInTotals: entry.countsInTotals }]),
    ),
  };
  const state = { remainderCategoryId: remainderId, remainder: remainderDraft, rows, removed, appended };
  const evaluation = evaluateCzesci(state, origin, budgetContext);
  // `changed` on `abandoned` only (usage-events → CZĘŚCI, 2026-11-20): a look vs a give-up.
  const savedFlow = useUsageFlow("split", rows.length + 1, flowContext, { changed: evaluation.changed });
  const over = evaluation.remainderMinor <= 0;
  const itemsById = itemLabels(editor.budget.items, origin);
  // The remainder's line is offered once a second part exists (CZ7).
  const remainderLine = rows.length > 0;
  const symbol = currencySymbol(currency);

  const remainderCategory = remainderId === null ? undefined : categoryById.get(remainderId);
  const focusedIndex = rows.findIndex((row) => row.key === focusedKey);
  const focusedEntry = focusedIndex === -1 ? undefined : evaluation.entries[focusedIndex];
  // AC32a: the unreadable amount that has the message: the one being edited, else the first.
  const invalidIndex = (() => {
    const active = rows.findIndex((row) => row.key === activeKey);
    if (active !== -1 && evaluation.entries[active]?.kind === "invalid") return active;
    return evaluation.entries.findIndex((entry) => entry.kind === "invalid");
  })();
  // AC31: the first piece set to „Przypięta do pozycji” with no item, the remainder's first.
  const pinMissingName = (() => {
    if (remainderLine && evaluation.remainderPiece.pinMissing) return remainderCategory?.name ?? REMAINDER_UNSET;
    const index = evaluation.pieces.findIndex((piece) => piece.pinMissing);
    return index === -1 ? null : (categoryById.get(rows[index]!.categoryId)?.name ?? "Kategoria");
  })();
  // Only one message at a time, Podziel's order first: the remainder's, then the field's own, then the new one.
  const hint = over
    ? HINT.tooLarge
    : invalidIndex === -1 && pinMissingName !== null
      ? `Wybierz pozycję dla części ${pinMissingName}.`
      : rows.length === 0
      ? HINT.fresh
      : focusedEntry === undefined
        ? HINT.rest
        : focusedEntry.kind === "empty"
          ? HINT.empty
          : HINT.typing;
  // „Maksymalnie" goes under the input being edited; the last row when that one is gone.
  const maxIndex = (() => {
    const edited = rows.findIndex((row) => row.key === activeKey);
    return edited !== -1 ? edited : rows.length - 1;
  })();

  function clearError() {
    setError(null);
    setBookedHref(null);
  }

  function setText(key: string, text: string) {
    setRows((held) => held.map((row) => (row.key === key ? { ...row, text } : row)));
    setActiveKey(key);
    clearError();
  }

  /** A row's comment or budget place; `key` `null` is the remainder's. */
  function setDraft(key: string | null, patch: Partial<PieceDraft>) {
    if (key === null) setRemainderDraft((held) => ({ ...held, ...patch }));
    else setRows((held) => held.map((row) => (row.key === key ? { ...row, ...patch } : row)));
    clearError();
  }

  /**
   * „×” was tapped (AC43, AC44). CZ8 is about the comment the member sees in the row: the draft if edited in this
   * session, else the stored text. It asks whenever that text is not empty, a comment typed only in this edit included.
   * Without one the row goes at once; a stored comment the member cleared is deleted with it.
   */
  function tapRemove(key: string) {
    const index = rows.findIndex((entry) => entry.key === key);
    const row = rows[index];
    if (row === undefined) return;
    if ((evaluation.pieces[index]?.comment ?? "") !== "") {
      setAsking(key);
      return;
    }
    const stored = storedComment(row);
    if (stored !== null && row.from !== null) {
      setRemoved((held) => [...held, { part: row.from!, comment: "delete", seenUpdatedAt: stored.updatedAt }]);
    }
    removeRow(key);
  }

  /** The stored comment of a row's `from`, the one the database holds. */
  function storedComment(row: EditorRow): { body: string; updatedAt: string } | null {
    return row.from === null ? null : (origin.pieces?.[row.from]?.comment ?? null);
  }

  function removeRow(key: string) {
    setRows((held) => held.filter((row) => row.key !== key));
    if (activeKey === key) setActiveKey(null);
    if (focusedKey === key) setFocusedKey(null);
    clearError();
  }

  // CZ8: the answer takes effect at Zapisz; Anuluj on the editor undoes it (§4.2). `cancel` keeps the part.
  const answered = useRef(false);
  function answer(choice: "append" | "delete") {
    answered.current = true;
    const index = asking === null ? -1 : rows.findIndex((entry) => entry.key === asking);
    const row = rows[index];
    if (row === undefined) return;
    trackAction("part_removed_with_comment", { choice, part: "category", ...usageContext });
    const stored = storedComment(row);
    const visible = evaluation.pieces[index]?.comment ?? "";
    if (stored !== null && row.from !== null) {
      // „Dopisz” of the stored text as it is: the database appends the stored row. Of text changed or typed in this edit:
      // the stored row is deleted unfolded (unless another member changed it meanwhile) and the visible text is appended
      // once, as an entry for a part that no longer exists. „Usuń”: the stored row is deleted.
      const sameText = visible === stored.body;
      setRemoved((held) => [
        ...held,
        { part: row.from!, comment: choice === "append" && sameText ? "append" : "delete", seenUpdatedAt: stored.updatedAt },
      ]);
      if (choice === "append" && !sameText) setAppended((held) => [...held, { part: row.categoryId, body: visible }]);
    } else if (choice === "append") {
      setAppended((held) => [...held, { part: row.categoryId, body: visible }]);
    }
    removeRow(row.key);
  }
  function closeAsk() {
    if (!answered.current) trackAction("part_removed_with_comment", { choice: "cancel", part: "category", ...usageContext });
    answered.current = false;
    setAsking(null);
  }

  // Leaving (CZ9). The latest values, for the handlers registered once.
  const sentinel = useRef(false);
  const exit = useRef<(() => void) | null>(null);
  const latest = useRef({ changed: false, busy: false });
  useEffect(() => {
    latest.current = { changed: evaluation.changed, busy };
  });
  function pushSentinel() {
    window.history.pushState(null, "");
    sentinel.current = true;
  }
  useEffect(() => {
    if (!sentinel.current) pushSentinel();
    const onPop = () => {
      const then = exit.current;
      if (then !== null) {
        // The editor's own `history.back()` (Zapisz, Anuluj).
        exit.current = null;
        sentinel.current = false;
        // After Next's own `popstate` handler, which was registered later than this one (effects run children first):
        // it restores the entry's address (`?edycja=czesci` when the editor was opened from it) and, run first, would
        // override a navigation started here. A `setTimeout` puts ours behind it in the router's queue.
        window.setTimeout(then, 0);
        return;
      }
      // The member's back: the sentinel is gone, the page is still the editor's.
      sentinel.current = false;
      if (latest.current.changed && !latest.current.busy) {
        setLeaving({ discard: () => stepBack(), keep: pushSentinel });
        return;
      }
      stepBack();
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  useEffect(() => {
    if (navigation === null) return;
    navigation.setLeaveGuard((proceed) => {
      if (!latest.current.changed || latest.current.busy) return false;
      setLeaving({ discard: proceed, keep: () => undefined });
      return true;
    });
    return () => navigation.setLeaveGuard(null);
  }, [navigation]);

  /**
   * One `history.back()` that is the editor's own: the `popstate` it causes is not the member's back, so it runs `then`
   * instead of asking or stepping back again. A `popstate` that never comes must not leave the editor stuck.
   */
  function stepBack(then: () => void = () => undefined) {
    exit.current = then;
    window.history.back();
    window.setTimeout(() => {
      if (exit.current !== then) return;
      exit.current = null;
      sentinel.current = false;
      then();
    }, 1500);
  }

  /** Zapisz and Anuluj: consume the sentinel with `history.back()`, then show read mode (spec §7). */
  function leaveEdit(then: () => void) {
    if (sentinel.current) stepBack(then);
    else then();
  }

  // What a tap in the category screen does (P2b): a new row, or a new category on an existing one. A row keeps its
  // `from`, so the part's comment and budget place follow it (AC23). Nothing is saved: „Zapisz" saves everything at once.
  async function choose(category: { id: string }): Promise<string | null> {
    const target = picker;
    if (target === null) return null;
    clearError();
    if (target.kind === "add") {
      const key = `new-${nextKey.current}`;
      nextKey.current += 1;
      pendingFocus.current = key;
      setRows((held) => [...held, { key, from: null, categoryId: category.id, text: "", ...draftOf(undefined) }]);
      setActiveKey(key);
    } else if (target.kind === "remainder") {
      setRemainderId(category.id);
    } else {
      setRows((held) => held.map((row) => (row.key === target.key ? { ...row, categoryId: category.id } : row)));
    }
    return null;
  }

  /** The same address without `edycja`: read mode, on the details the member is on. */
  function readAddress(): string {
    const params = new URLSearchParams(window.location.search);
    params.delete("edycja");
    const query = params.toString();
    return `${window.location.pathname}${query === "" ? "" : `?${query}`}`;
  }

  async function save() {
    if (busy || !evaluation.canSave) return;
    const payload = buildCzesciSave(state, origin, budgetContext);
    if (payload === null) return;
    const commentsChanged = evaluation.commentsChanged;
    const context = actionContext();
    setBusy(true);
    clearError();
    let outcome: SplitOutcome;
    try {
      outcome = await saveCzesci({ transactionId, save: payload });
    } catch {
      outcome = { ok: false, error: SAVE_FAILED };
    }
    if (outcome.ok) {
      // Read mode shows what is stored (AC34); the action has refreshed the screens that list the row. The busy state
      // stays on until the editor is replaced, so the button cannot be pressed twice.
      leaveEdit(() => navigate.replace(readAddress()));
      // Usage: how many part comments this save changed, as a bucket (`flow_ended` `split` `part_comments`).
      const bucket = partCommentsBucket(commentsChanged);
      savedFlow(context, true, bucket === null ? {} : { part_comments: bucket });
      return;
    }
    setBusy(false);
    setError(outcome.error);
    if (outcome.bookedId !== undefined) {
      // The typed parts are not kept (as Podziel did).
      setRemainderId(origin.remainderCategoryId);
      setRows(storedRows(origin));
      setRemainderDraft(draftOf(origin.remainderPiece));
      setRemoved([]);
      setAppended([]);
      setActiveKey(null);
      setFocusedKey(null);
      setBookedHref(`/transakcje/${outcome.bookedId}?wroc=${encodeURIComponent(backHref)}`);
    }
  }

  // The category screen's own data: what is eligible now. A category already in this split, a retired one and an
  // own-transfer one are not offered; Najczęstsze takes the next most used ones in their place and still holds eight
  // when eight eligible ones exist.
  const inSplit = new Set<string>(rows.map((row) => row.categoryId));
  if (remainderId !== null) inSplit.add(remainderId);
  const eligible = editor.categories.filter((category) => category.active && !category.isOwnTransfer && !inSplit.has(category.id));
  const eligibleIds = new Set(eligible.map((category) => category.id));
  const sheetLoad: SheetLoad = {
    kind: "ready",
    choices: {
      categories: eligible.map(({ id, name, colorGroup }) => ({ id, name, colorGroup })),
      frequent: editor.frequent.filter((id) => eligibleIds.has(id)).slice(0, FREQUENT_CATEGORY_COUNT),
      frequentSharePercent: null,
      currentCategoryId: null,
    },
    toggle: null,
  };

  // CZ8's quote: the category over the comment the member sees.
  const askedIndex = asking === null ? -1 : rows.findIndex((row) => row.key === asking);
  const askedPart =
    askedIndex === -1
      ? null
      : {
          category: categoryById.get(rows[askedIndex]!.categoryId)?.name ?? "Kategoria",
          comment: evaluation.pieces[askedIndex]?.comment ?? "",
        };

  return (
    <section aria-label={label} aria-busy={busy} data-czesci-editor className="flex flex-col gap-2">
      <h2 className={SECTION_LABEL}>{label}</h2>
      <Card>
        <div ref={box}>
          {/* One row open at a time (AC25); a tap elsewhere does not close it: only the row's own line does. */}
          <ExpandGroup closeOnOutside={false}>
            <div className="mx-(--space-14)">
              <div data-editor-row="remainder" className={`flex items-start gap-(--space-12) pt-(--space-12) ${remainderLine ? "pb-(--space-4)" : "pb-(--space-12)"}`}>
                <div className="flex min-w-0 flex-1">
                  <Badge
                    name={remainderCategory?.name ?? REMAINDER_UNSET}
                    colorGroup={remainderCategory?.colorGroup ?? "nieskat"}
                    onClick={() => setPicker({ kind: "remainder" })}
                  />
                </div>
                <div className="flex shrink-0 flex-col items-end">
                  <span
                    data-editor-remainder-amount
                    className={`t-body font-bold whitespace-nowrap ${over ? "text-warning-ink" : "text-ink"}`}
                  >
                    {remainderText(evaluation.remainderMinor, currency)}
                  </span>
                  <span className="t-caption text-ink-muted">reszta</span>
                </div>
              </div>
              {remainderLine && (
                <PieceRow
                  id="remainder"
                  kind="remainder"
                  piece={evaluation.remainderPiece}
                  draft={remainderDraft}
                  categoryId={remainderId}
                  categoryName={remainderCategory?.name ?? REMAINDER_UNSET}
                  budget={editor.budget}
                  items={itemsById}
                  onDraft={(patch) => setDraft(null, patch)}
                />
              )}
            </div>

            {rows.map((row, index) => {
              const category = categoryById.get(row.categoryId);
              const name = category?.name ?? "Kategoria";
              const entry = evaluation.entries[index];
              const maxShown = over && index === maxIndex && invalidIndex === -1;
              const unreadable = index === invalidIndex;
              const message = unreadable
                ? AMOUNT_UNREADABLE
                : maxShown
                  ? `Maksymalnie ${plainAmount(evaluation.maxMinor[index] ?? 0, currency)}`
                  : undefined;
              const piece = evaluation.pieces[index]!;
              return (
                <div key={row.key} className="mx-(--space-14) border-t border-line">
                  <div data-editor-row="part" className={`flex items-start gap-(--space-8) pt-(--space-12) pb-(--space-4) ${message === undefined ? "" : "mb-(--space-20)"}`}>
                    <div className="flex min-w-0 flex-1">
                      <Badge name={name} colorGroup={category?.colorGroup ?? "neutral"} onClick={() => setPicker({ kind: "part", key: row.key })} />
                    </div>
                    <div className={`relative w-[110px] shrink-0 ${FIELD_MESSAGE}`}>
                      <Field
                        kind="amount"
                        compact
                        alignment="right"
                        suffix={symbol}
                        value={row.text}
                        onChange={(event) => setText(row.key, event.target.value)}
                        onFocus={() => {
                          setFocusedKey(row.key);
                          setActiveKey(row.key);
                        }}
                        onBlur={() => setFocusedKey((held) => (held === row.key ? null : held))}
                        placeholder="0,00"
                        autoComplete="off"
                        autoCorrect="off"
                        spellCheck={false}
                        enterKeyHint="done"
                        aria-label={`Kwota części: ${name}`}
                        aria-invalid={entry?.kind === "invalid"}
                        data-editor-amount={row.key}
                        error={message}
                      />
                    </div>
                    <button
                      type="button"
                      data-editor-remove
                      aria-label={`Usuń część: ${name}`}
                      onClick={() => tapRemove(row.key)}
                      // 48 px tap target centred on the 38 px compact field: the row aligns to the top, so pull the
                      // button up by half the difference (/pm-cpo, CZ4 frame check).
                      className="press -my-[5px] -ml-(--space-6) flex size-12 shrink-0 items-center justify-center rounded-full text-ink-muted focus-ring"
                    >
                      <Icon size={20} strokeWidth={2}>
                        <IconGeometry name="x" />
                      </Icon>
                    </button>
                  </div>
                  <PieceRow
                    id={row.key}
                    kind="part"
                    piece={piece}
                    draft={{ comment: row.comment ?? "", place: row.place ?? "line", itemId: row.itemId ?? null }}
                    categoryId={row.categoryId}
                    categoryName={name}
                    budget={editor.budget}
                    items={itemsById}
                    onDraft={(patch) => setDraft(row.key, patch)}
                  />
                </div>
              );
            })}

            <div className="mx-(--space-14) border-t border-line">
              <button
                type="button"
                data-editor-add
                onClick={() => setPicker({ kind: "add" })}
                className={`${LINE_BASE} t-body flex w-full items-center gap-(--space-8) py-(--space-12) text-left font-semibold text-accent focus-ring`}
              >
                <PressedLayer />
                <Icon size={16} strokeWidth={2.5}>
                  <IconGeometry name="plus" />
                </Icon>
                Dodaj kategorię
              </button>
            </div>
          </ExpandGroup>
        </div>
      </Card>

      {/* Under the card: the hint, or one message (spec §4.2). A server refusal takes the hint's place. */}
      {error === null ? (
        <p data-editor-hint className={over ? "t-small font-semibold text-warning-ink" : "t-caption text-ink-muted"}>
          {hint}
        </p>
      ) : bookedHref === null ? (
        <p role="alert" data-editor-error className="t-small font-semibold text-warning-ink">
          {error}
        </p>
      ) : (
        <div role="alert" data-editor-booked className="flex flex-col items-start gap-(--space-8)">
          <p className="t-small font-semibold text-warning-ink">{error}</p>
          <Link href={bookedHref} prefetch={false} className="press-text t-body font-semibold text-accent focus-ring">
            {OPEN_BOOKED}
          </Link>
        </div>
      )}

      <div className="flex gap-(--space-12)">
        <Button
          variant="secondary"
          data-track="flow-back"
          data-editor-cancel
          disabled={busy}
          onClick={() => leaveEdit(() => navigate.replace(readAddress()))}
          className="flex-1"
        >
          Anuluj
        </Button>
        <Button
          data-track="split-save"
          data-editor-save
          disabled={busy || !evaluation.canSave}
          onClick={() => void save()}
          className="flex-1"
        >
          {busy ? "Zapisuję…" : "Zapisz"}
        </Button>
      </div>

      {asking !== null && askedPart !== null && (
        <RemoveCommentSheet category={askedPart.category} comment={askedPart.comment} onAnswer={answer} onClose={closeAsk} />
      )}
      {leaving !== null && <LeaveSheet leaving={leaving} onClose={() => setLeaving(null)} />}

      {picker !== null && (
        <CategorySheet
          title={PICKER_TITLE}
          heading={PICKER_TITLE}
          backLabel={PICKER_BACK}
          summary={null}
          load={sheetLoad}
          onRetry={() => undefined}
          onChoose={choose}
          onClose={() => setPicker(null)}
        />
      )}
    </section>
  );
}

/** A piece's draft as it starts: the stored comment and place, or none. */
function draftOf(stored: StoredPiece | undefined): PieceDraft {
  return { comment: stored?.comment?.body ?? "", place: stored?.place ?? "line", itemId: stored?.itemId ?? null };
}

/** The stored extra parts as editor rows: each is its own `from`, its amount the text a member would type, its comment
 * and place those stored for it. */
function storedRows(origin: EditorOrigin): EditorRow[] {
  return origin.parts.map((part, index) => ({
    key: `saved-${index}`,
    from: part.categoryId,
    categoryId: part.categoryId,
    text: formatAmountInput(part.amountMinor),
    ...draftOf(origin.pieces?.[part.categoryId]),
  }));
}

/**
 * What the editor opens on, from what the details already hold: the transaction's amount and categories, and for the
 * remainder and each extra part its comment (with the version the editor saw, the stored `updated_at` string untouched)
 * and its pin or one-off flag. On an unsplit transaction the whole transaction's pin or flag is the remainder's (AC48):
 * the database already keys it `part IS NULL`.
 */
export function editorOrigin(details: DetailsView, budget: BudgetSectionView | null): EditorOrigin {
  const pieceOf = (part: string | null, comment: { body: string; updatedAt: string } | null): StoredPiece => {
    const piece = budget?.pieces.find((entry) => entry.part === part) ?? null;
    const base: StoredPiece = {
      comment,
      place: piece?.pin != null ? "pin" : piece?.flagged === true ? "one_off" : "line",
      itemId: piece?.pin?.itemId ?? null,
    };
    return piece?.pin == null ? base : { ...base, itemName: piece.pin.itemName, planYear: piece.pin.planYear };
  };
  const commentOf = (part: { comment: { body: string; updatedAt: string } | null }) =>
    part.comment === null ? null : { body: part.comment.body, updatedAt: part.comment.updatedAt };
  const parts = details.split?.parts ?? [];
  const remainder = parts.find((part) => part.remainder);
  return {
    amountMinor: details.splitBasis.amountMinor,
    remainderCategoryId: details.splitBasis.remainderCategoryId,
    parts: details.splitBasis.extraParts,
    remainderPiece: pieceOf(null, remainder === undefined ? null : commentOf(remainder)),
    pieces: Object.fromEntries(
      parts.filter((part) => !part.remainder).map((part) => [part.categoryId, pieceOf(part.categoryId, commentOf(part))]),
    ),
  };
}

/** The items a piece can be pinned to, by id: the picker's list, and the stored pins (an item the list does not hold,
 * for the marker's name). */
function itemLabels(items: readonly PickerItem[], origin: EditorOrigin): Map<string, { name: string; planYear: number }> {
  const labels = new Map<string, { name: string; planYear: number }>();
  for (const stored of [origin.remainderPiece, ...Object.values(origin.pieces ?? {})]) {
    if (stored?.itemId != null && stored.itemName !== undefined && stored.planYear !== undefined) {
      labels.set(stored.itemId, { name: stored.itemName, planYear: stored.planYear });
    }
  }
  for (const item of items) labels.set(item.id, { name: item.name, planYear: item.planYear });
  return labels;
}

type ItemLabels = ReturnType<typeof itemLabels>;

// The words of a piece that cannot be in the budget: today's refusals of the marks' guard (`pieceRefusal`), BU014
// (outside every total: an excluded or paired transaction, an own transfer) and BU016 (the category has no place in the
// plan, or is outside it). A part with no category has its own words, not BU013's „Transakcja…” (/pm-cpo, 2026-11-09).
const BLOCK_CODE: Record<PieceBlock, string> = { no_category: "BU013", outside_totals: "BU014", outside_plan: "BU016" };
const NO_CATEGORY_NOTE = "Część bez kategorii — najpierw wybierz kategorię";

/**
 * The line under a row and the panel it opens (§4.2, frames CZ4–CZ6): the row's markers, or „Komentarz i budżet”, with a
 * chevron; the panel holds KOMENTARZ CZĘŚCI (a field and its n/500) and W BUDŻECIE {rok} (one of three places).
 */
function PieceRow({
  id,
  kind,
  piece,
  draft,
  categoryId,
  categoryName,
  budget,
  items,
  onDraft,
}: {
  id: string;
  kind: "remainder" | "part";
  piece: PieceEvaluation;
  draft: PieceDraft;
  categoryId: string | null;
  categoryName: string;
  budget: CzesciEditorData["budget"];
  items: ItemLabels;
  onDraft: (patch: Partial<PieceDraft>) => void;
}) {
  return (
    <ExpandItem
      id={id}
      indent={false}
      keepMounted={false}
      data-editor-piece={kind}
      head={({ triggerProps }) => (
        <button
          {...triggerProps}
          data-editor-piece-line
          aria-label={`Komentarz i budżet: ${categoryName}`}
          className={`${LINE_BASE} flex w-full items-start gap-(--space-12) pt-(--space-4) pb-(--space-12) text-left focus-ring`}
        >
          <PressedLayer />
          <Markers piece={piece} year={budget.year} items={items} />
          <ExpandChevron className="mt-(--space-2) text-ink-faint" />
        </button>
      )}
    >
      <PiecePanel piece={piece} draft={draft} categoryId={categoryId} budget={budget} items={items} onDraft={onDraft} />
    </ExpandItem>
  );
}

/** What a row says under its badge, in the read card's order: the pin, „jednorazowy”, the comment's first line. */
function Markers({ piece, year, items }: { piece: PieceEvaluation; year: number; items: ItemLabels }) {
  const pinned = piece.place === "pin" && piece.itemId !== null ? items.get(piece.itemId) : undefined;
  const line = firstLine(piece.comment);
  const oneOff = piece.place === "one_off";
  const empty = pinned === undefined && !oneOff && piece.comment === "";
  return (
    <span className="flex min-w-0 flex-1 flex-col items-start gap-(--space-6)">
      {empty && <span className="t-small text-ink-muted">{LINE_EMPTY}</span>}
      {pinned !== undefined && (
        <span data-part-pin className="t-small flex max-w-full min-w-0 items-center gap-(--space-6) font-semibold text-accent">
          <PinIcon size={13} className="shrink-0" />
          <span className="min-w-0 break-words">
            {pinned.name}
            {pinned.planYear !== year ? ` · plan ${pinned.planYear}` : ""}
          </span>
        </span>
      )}
      {oneOff && (
        <span data-part-one-off className="t-small flex items-center gap-(--space-6) font-semibold text-warning-ink">
          <ZapIcon size={13} className="shrink-0" />
          jednorazowy
        </span>
      )}
      {piece.comment !== "" && (
        <span data-part-comment className="t-small flex max-w-full min-w-0 items-center gap-(--space-6) text-ink-muted">
          <Icon size={13} strokeWidth={2.5} className="shrink-0">
            <IconGeometry name="message-square" />
          </Icon>
          {/* „…” whenever the comment goes on past the line shown, a further line included (§4.1). */}
          <span className="min-w-0 truncate">{piece.comment.length > line.length ? `${line}…` : line}</span>
        </span>
      )}
    </span>
  );
}

/**
 * The panel's items, in the pin picker's order (`category-drawer/item-list.tsx`): the open items first, then the
 * *zrealizowana* ones — they stay in the list, after the rest (/pm-cpo, 2026-11-09); within each, expenses before
 * inflows, and in each block the piece's own category first, then by plan year and name. Suggestions cannot be pinned to.
 */
function orderedItems(items: readonly PickerItem[], categoryId: string | null): PickerItem[] {
  const order = (list: readonly PickerItem[]) =>
    [...list].sort(
      (a, b) =>
        Number(a.categoryId !== categoryId) - Number(b.categoryId !== categoryId) ||
        a.planYear - b.planYear ||
        compareNames(a.name, b.name),
    );
  const pinnable = items.filter((item) => !item.suggestion);
  const open = pinnable.filter((item) => item.status !== "zrealizowana");
  const done = pinnable.filter((item) => item.status === "zrealizowana");
  return [
    ...order(open.filter((item) => item.kind === "wydatek")),
    ...order(open.filter((item) => item.kind !== "wydatek")),
    ...order(done.filter((item) => item.kind === "wydatek")),
    ...order(done.filter((item) => item.kind !== "wydatek")),
  ];
}

function PiecePanel({
  piece,
  draft,
  categoryId,
  budget,
  items,
  onDraft,
}: {
  piece: PieceEvaluation;
  draft: PieceDraft;
  categoryId: string | null;
  budget: CzesciEditorData["budget"];
  items: ItemLabels;
  onDraft: (patch: Partial<PieceDraft>) => void;
}) {
  const group = useId();
  const itemGroup = useId();
  const choose = (place: BudgetPlace) => onDraft({ place });
  const chosenName = draft.itemId === null ? undefined : items.get(draft.itemId)?.name;
  const pinnable = orderedItems(budget.items, categoryId);
  const side = categoryId === null ? undefined : budget.sides[categoryId];
  const oneOffNote = !budget.hasPlan
    ? noPlanMessage(budget.year)
    : side === "przychody"
      ? "poza linią kategorii"
      : "poza linią kategorii; w budżecie w „Nieplanowane”";
  return (
    <div data-editor-piece-panel className="mb-(--space-12) flex flex-col gap-(--space-12) rounded-control bg-canvas px-(--space-14) py-(--space-12)">
      <section aria-label="Komentarz części" className="flex flex-col gap-(--space-8)">
        <h3 className={SECTION_LABEL}>Komentarz części</h3>
        <Field
          multiline
          value={draft.comment}
          onChange={(event) => onDraft({ comment: event.target.value })}
          aria-label="Komentarz części"
          autoComplete="off"
          enterKeyHint="enter"
          data-editor-piece-comment
        />
        <div
          data-editor-piece-counter
          aria-hidden="true"
          className={`t-meta text-right ${piece.commentTooLong ? "font-semibold text-warning-ink" : "text-ink-muted"}`}
        >
          {piece.commentLength}/{PART_COMMENT_LIMIT}
        </div>
      </section>
      <section aria-label={`W budżecie ${budget.year}`} className="flex flex-col border-t border-line pt-(--space-8)">
        <h3 className={SECTION_LABEL}>W budżecie {budget.year}</h3>
        {piece.block !== null ? (
          // AC27: today's reason, in place of the three options.
          <p data-editor-piece-block role="note" className="t-small py-(--space-8) text-ink-muted">
            {piece.block === "no_category" ? NO_CATEGORY_NOTE : pieceRefusal(BLOCK_CODE[piece.block], budget.year)}
          </p>
        ) : (
          <div role="radiogroup" aria-label={`W budżecie ${budget.year}`} className="flex flex-col">
            <Choice group={group} checked={draft.place === "line"} onSelect={() => choose("line")} title="W linii kategorii" subtitle="domyślnie" data-editor-place="line" />
            <Choice
              group={group}
              checked={draft.place === "pin"}
              onSelect={() => choose("pin")}
              title="Przypięta do pozycji"
              subtitle={chosenName}
              data-editor-place="pin"
              bordered
            >
              {draft.place === "pin" && (
                <div data-editor-items role="radiogroup" aria-label="Pozycja" className="mb-(--space-10) ml-(--space-10) flex flex-col border-l-2 border-line pl-(--space-14)">
                  {pinnable.length === 0 && (
                    <p className="t-caption py-(--space-8) text-ink-muted">
                      {budget.hasPlan ? `Brak pozycji w planie ${budget.year}` : noPlanMessage(budget.year)}
                    </p>
                  )}
                  {pinnable.map((item) => {
                    const on = draft.itemId === item.id;
                    return (
                      <label key={item.id} data-editor-item className={`${LINE_BASE} flex cursor-pointer items-center gap-(--space-12) py-(--space-10)`}>
                        <PressedLayer />
                        <input type="radio" name={itemGroup} checked={on} onChange={() => onDraft({ place: "pin", itemId: item.id })} className="peer sr-only" />
                        <span className={`t-body min-w-0 flex-1 break-words focus-ring-peer ${on ? "font-semibold text-accent" : "text-ink"}`}>
                          {item.name}
                          {item.planYear !== budget.year && <span className="t-caption font-normal text-ink-muted"> · plan {item.planYear}</span>}
                        </span>
                        {on && (
                          <Icon size={16} strokeWidth={2.5} className="shrink-0 text-accent">
                            <IconGeometry name="check" />
                          </Icon>
                        )}
                      </label>
                    );
                  })}
                </div>
              )}
            </Choice>
            <Choice
              group={group}
              checked={draft.place === "one_off"}
              onSelect={() => choose("one_off")}
              disabled={!budget.hasPlan}
              title="Jednorazowy"
              subtitle={oneOffNote}
              data-editor-place="one_off"
              bordered
            />
          </div>
        )}
      </section>
    </div>
  );
}

// The sheets. CZ8 and CZ9 are the Sheet primitive's confirm anatomy (`standard/components/Sheet/README.md`), drawn as frames
// `Clz6d` and `oA9kM`: the question as the title, a line in `ink-muted`, the buttons, „Anuluj” last as a text button.
// Closing without an answer (the dim, Escape, „Anuluj”) is „Anuluj”.

/** CZ8: „×” on a part that has a comment (frame `Clz6d`). The choice takes effect at Zapisz. */
function RemoveCommentSheet({
  category,
  comment,
  onAnswer,
  onClose,
}: {
  category: string;
  comment: string;
  onAnswer: (choice: "append" | "delete") => void;
  onClose: () => void;
}) {
  return (
    <Sheet title="Zachować komentarz tej części?" onClose={onClose}>
      <p className="t-small text-ink-muted">Część zniknie z podziału. Komentarz możesz dopisać do komentarza całej transakcji.</p>
      <Card data-editor-remove-quote className="flex flex-col gap-(--space-4) px-(--space-14) py-(--space-12)">
        <span className="t-caption font-semibold text-ink-muted">{category}</span>
        <span className="t-body break-words whitespace-pre-wrap text-ink">{comment}</span>
      </Card>
      <RemoveCommentChoices onAnswer={onAnswer} />
    </Sheet>
  );
}

function RemoveCommentChoices({ onAnswer }: { onAnswer: (choice: "append" | "delete") => void }) {
  const close = useSheetClose();
  const pick = (choice: "append" | "delete") => {
    onAnswer(choice);
    close();
  };
  return (
    <div className="flex flex-col gap-(--space-12)">
      <Button data-editor-remove-append onClick={() => pick("append")} className="w-full">
        Dopisz do komentarza transakcji
      </Button>
      <Button variant="secondary" data-editor-remove-delete onClick={() => pick("delete")} className="w-full">
        Usuń komentarz
      </Button>
      <Button variant="text" data-editor-remove-cancel onClick={close} className="w-full text-ink-muted!">
        Anuluj
      </Button>
    </div>
  );
}

/** CZ9: leaving the editor with unsaved changes (frame `oA9kM`). „Porzuć zmiany” leaves; „Anuluj” returns to the editor. */
function LeaveSheet({ leaving, onClose }: { leaving: { discard: () => void; keep: () => void }; onClose: () => void }) {
  const left = useRef(false);
  return (
    <Sheet
      title="Porzucić zmiany?"
      onClose={() => {
        if (!left.current) leaving.keep();
        onClose();
      }}
    >
      <p className="t-small text-ink-muted">Kwoty, komentarze i przypięcia z tej edycji nie zostaną zapisane.</p>
      <LeaveChoices
        onDiscard={() => {
          left.current = true;
          leaving.discard();
        }}
      />
    </Sheet>
  );
}

function LeaveChoices({ onDiscard }: { onDiscard: () => void }) {
  const close = useSheetClose();
  return (
    <div className="flex flex-col gap-(--space-12)">
      <Button
        variant="destructive"
        data-editor-leave-discard
        onClick={() => {
          onDiscard();
          close();
        }}
        className="w-full"
      >
        Porzuć zmiany
      </Button>
      <Button variant="text" data-editor-leave-cancel onClick={close} className="w-full text-ink-muted!">
        Anuluj
      </Button>
    </div>
  );
}

/** One of the three places: a radio, its title and a line under it; `children` open under it. */
function Choice({
  group,
  checked,
  disabled = false,
  onSelect,
  title,
  subtitle,
  bordered = false,
  children,
  ...rest
}: {
  group: string;
  checked: boolean;
  disabled?: boolean;
  onSelect: () => void;
  title: string;
  subtitle?: string;
  bordered?: boolean;
  children?: ReactNode;
  "data-editor-place": string;
}) {
  return (
    <div className={`flex flex-col ${bordered ? "border-t border-line" : ""}`}>
      <label className={`${LINE_BASE} flex items-start gap-(--space-12) py-(--space-10) ${disabled ? "cursor-default opacity-(--opacity-disabled)" : "cursor-pointer"}`}>
        <PressedLayer />
        <input type="radio" name={group} checked={checked} disabled={disabled} onChange={onSelect} className="peer sr-only" {...rest} />
        <span
          aria-hidden="true"
          className={`mt-(--space-2) flex size-5 shrink-0 items-center justify-center rounded-full border-2 focus-ring-peer ${checked ? "border-accent bg-accent" : "border-line bg-surface"}`}
        >
          {checked && <span className="size-2 rounded-full bg-surface" />}
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="t-body font-semibold text-ink">{title}</span>
          {subtitle !== undefined && <span className="t-caption text-ink-muted">{subtitle}</span>}
        </span>
      </label>
      {children}
    </div>
  );
}

// A category as a badge on a row of the editor (frames CZ4–CZ7): tapping it opens the category screen to change that
// row's category. A long name is cut with „…” here; in read mode it wraps (spec §4.2).
function Badge({
  name,
  colorGroup,
  onClick,
}: {
  name: string;
  colorGroup: EditorCategory["colorGroup"];
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      data-editor-badge
      aria-haspopup="dialog"
      onClick={onClick}
      className={`press t-small flex max-w-full min-w-0 items-center gap-(--space-6) rounded-card px-(--space-12) py-(--space-6) font-semibold ${tintClasses(colorGroup)} focus-ring`}
    >
      <span className="truncate">{name}</span>
      <Icon size={13} strokeWidth={2.5} className="shrink-0">
        <IconGeometry name="chevron-down" />
      </Icon>
    </button>
  );
}

function Icon({
  size = 18,
  strokeWidth = 2,
  className,
  children,
}: {
  size?: number;
  strokeWidth?: number;
  className?: string;
  children: ReactNode;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

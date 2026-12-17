"use client";

import { IconGeometry } from "@/components/icons";

import { actionContext, elapsed, trackAction, useUsageFlow, useUsageError } from "@/lib/usage/actions";
import { rowContext } from "@/lib/usage/transaction";
import Link from "@/components/nav-link";
import { useNavigate } from "@/components/navigation-provider";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { shortDateLabel, warsawDate } from "@shared/calendar.ts";
import {
  formatAmountInput,
  parseAmountMinor,
  parseCashEntry,
  type CashField,
  type CashFieldErrors,
} from "@shared/cash/entry.ts";
import type { Direction } from "@shared/money.ts";
import { addCashEntry, deleteCashEntry, editCashEntry } from "@/app/(app)/transakcje/actions";
import { checkComment } from "@/components/comment-drawer/submit";
import { COMMENT_MAX, COMMENT_TOO_LONG } from "@/lib/comments/view";
import { dotClass } from "@/components/category-drawer/colours";
import { Button } from "@/components/standard/button";
import { Field } from "@/components/standard/field";
import { CategorySheet, SheetSummary, type SheetLoad } from "@/components/category-drawer/sheet";
import { noteReturn } from "@/lib/place-memory";
import type { PickerChoices } from "@/lib/transakcje/category-choices";
import { SAVE_FAILED, type CashOutcome } from "@/lib/transakcje/outcome";
import type { CashView, RowView } from "@/lib/transakcje/view";

// The cash form (spec §4.6, frame E2): a full screen — „‹ Więcej" and „Transakcja gotówkowa" —
// that adds a cash entry, or, opened on one, edits or deletes it. Wydatek / Wpływ, Kwota, Kategoria
// (picked with the category drawer's own sheet, with no memory toggle), Data and Opis, and — on a new
// entry only — Komentarz (#143, G2), which is saved as the entry's comment, the one its details show.
// An existing entry's comment is edited on its details screen.
//
// The form decides nothing about what is valid. It runs `parseCashEntry` so that a mistake is named
// before the request leaves, and the Server Actions run the same function again on what they
// receive (AC30 must hold when the form is bypassed); it sends the fields as typed, and the server
// reads the amount. Nothing here does arithmetic on an amount.
//
// Every input is 16 px or more, below which Safari on iPhone zooms into it.

export type CashTarget =
  | { kind: "add" }
  /** An entry of the list, opened for editing: `cash` is what the row knows about it. */
  | { kind: "edit"; row: RowView; cash: CashView };

const LABEL = "t-label text-ink-muted uppercase";
// Kwota, Opis and Komentarz are the Field primitive (`components/standard/field.tsx`). What stays local is
// shaped like a field but is not one: the category and date pickers, which are a button and a native date input
// laid over a row. Their frame copies the primitive's look (48 px, `surface`, a 1 px `line` border,
// `radius-control`, 14 px sides, `accent` on focus, `warning-ink` when refused) and their refusals are
// `role="alert"` messages of their own.
const FIELD =
  "flex min-h-12 items-center gap-(--space-8) rounded-control border bg-surface px-(--space-14) py-2.5";
const edge = (refused: boolean) => (refused ? "border-warning-ink" : "border-line focus-within:border-accent");
const MESSAGE = "t-small font-semibold text-warning-ink";

/** `2026-09-30` as the frame draws it, `30.09.2026`. */
function displayDay(day: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  return match === null ? "Wybierz dzień" : `${match[3]}.${match[2]}.${match[1]}`;
}

export function CashForm({
  target,
  choices,
  backHref,
  backLabel,
  deletedHref,
  startConfirmingDelete = false,
  split = null,
}: {
  target: CashTarget;
  /** The categories and the eight, read with the screen's render (#119): the category screen opens
   * with them at once. */
  choices: PickerChoices;
  /** Where „‹" goes, and where a saved edit lands. An add lands on Transakcje of the saved month. */
  backHref: string;
  backLabel: string;
  /** Where a deletion lands: the list, never the details of an entry that is gone. */
  deletedHref: string;
  /** Opens an edit on the "Usunąć?" question (the details screen's "…" → Usuń). Ignored for an add. */
  startConfirmingDelete?: boolean;
  /** Set on an entry that is split (split spec AC30): the category field is read-only, reads
   * „Podzielona — edytuj części" and opens the details in edit mode at `editHref` (CZĘŚCI spec §4.8, AC76). What is saved is the
   * remainder's category, unchanged: the database refuses any other change of a split row's
   * category (§6a.3). Amount, date and note stay editable. */
  split?: { editHref: string } | null;
}) {
  const editing = target.kind === "edit";
  // §2 „Transaction context" goes with an edit and a deletion of an existing entry, not with a new one.
  const txContext = target.kind === "edit" ? rowContext(target.row) : undefined;
  const savedFlow = useUsageFlow(editing ? "cash_edit" : "cash_new", undefined, txContext);
  const saveContext = useRef<Record<string, unknown>>({});
  const navigate = useNavigate();
  const amountInput = useRef<HTMLInputElement>(null);
  const categoryButton = useRef<HTMLButtonElement>(null);
  const dateInput = useRef<HTMLInputElement>(null);
  const noteInput = useRef<HTMLInputElement>(null);
  const commentInput = useRef<HTMLTextAreaElement>(null);
  const ids = useId();
  const amountId = `${ids}-amount`;
  const dateId = `${ids}-date`;
  const noteId = `${ids}-note`;
  const commentId = `${ids}-comment`;
  const categoryLabelId = `${ids}-category-label`;
  const categoryValueId = `${ids}-category-value`;
  const categoryMessageId = `${ids}-category-message`;
  const dateMessageId = `${ids}-date-message`;
  const dateHintId = `${ids}-date-hint`;

  const [today] = useState(() => warsawDate(new Date()));
  const cash = target.kind === "edit" ? target.cash : null;
  const [direction, setDirection] = useState<Direction>(cash?.direction ?? "DBIT");
  const [amount, setAmount] = useState(cash?.amountInput ?? "");
  const [day, setDay] = useState(target.kind === "edit" ? target.row.resolvedDate : today);
  const [note, setNote] = useState(cash?.note ?? "");
  const [comment, setComment] = useState("");
  const [category, setCategory] = useState<{ id: string; name: string } | null>(
    target.kind === "edit" && cash?.categoryId != null && target.row.categoryName !== null
      ? { id: cash.categoryId, name: target.row.categoryName }
      : null,
  );
  const [fieldErrors, setFieldErrors] = useState<CashFieldErrors>({});
  const [error, setError] = useState<string | null>(null);
  useUsageError(error);
  const [busy, setBusy] = useState(false);
  // The new entry was saved but its Komentarz was not (#143, G2): the form says so and takes no second
  // save, which would add the entry twice.
  const [savedWithoutComment, setSavedWithoutComment] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(startConfirmingDelete && editing);

  // #229: `flow_ended` `cash_delete` — the „Usunąć?" question answered „Tak, usuń" (`deleted`) or „Nie, zostaw",
  // or left unanswered (`abandoned`). `start` is set while the question is on the screen.
  const deleteFlow = useRef<{ start: number | null; generation: number }>({ start: null, generation: 0 });
  function endDeleteFlow(outcome: "deleted" | "abandoned", context = actionContext()) {
    const flow = deleteFlow.current;
    if (flow.start === null) return;
    const start = flow.start;
    flow.start = null;
    trackAction("flow_ended", { flow: "cash_delete", outcome, duration_ms: elapsed(start), ...txContext }, context);
  }
  useEffect(() => {
    if (confirmingDelete && deleteFlow.current.start === null) deleteFlow.current.start = performance.now();
  }, [confirmingDelete]);
  useEffect(() => {
    const flow = deleteFlow.current;
    const generation = ++flow.generation;
    // Leaving with the question open; a StrictMode rehearsal is cancelled by the next setup.
    return () => queueMicrotask(() => { if (flow.generation === generation) endDeleteFlow("abandoned"); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [picking, setPicking] = useState(false);

  // A new entry starts in Kwota, which is what is filled in first. An edit opens on the question
  // when it was asked to, and otherwise has nothing to start in.
  useEffect(() => {
    if (!editing) amountInput.current?.focus({ preventScroll: true });
  }, [editing]);

  function clearError(field: CashField) {
    setFieldErrors((held) => {
      if (held[field] === undefined) return held;
      const rest = { ...held };
      delete rest[field];
      return rest;
    });
  }

  // The first field with a mistake takes focus, in the order they are on the sheet.
  function focusFirst(errors: CashFieldErrors) {
    if (errors.amount !== undefined) amountInput.current?.focus();
    else if (errors.category !== undefined) categoryButton.current?.focus();
    else if (errors.date !== undefined) dateInput.current?.focus();
    else if (errors.note !== undefined) noteInput.current?.focus();
    else if (errors.comment !== undefined) commentInput.current?.focus();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || savedWithoutComment) return;

    const fields = {
      amount,
      direction,
      date: day,
      categoryId: category?.id ?? "",
      note,
    };
    const parsed = parseCashEntry(fields, warsawDate(new Date()));
    // Komentarz has the comment's own limit; it is sent with a new entry only.
    const commentTooLong = !editing && checkComment(comment).tooLong;
    if (!parsed.ok || commentTooLong) {
      const errors: CashFieldErrors = {
        ...(parsed.ok ? {} : parsed.errors),
        ...(commentTooLong ? { comment: COMMENT_TOO_LONG } : {}),
      };
      setFieldErrors(errors);
      setError(null);
      focusFirst(errors);
      return;
    }

    saveContext.current = actionContext();
    setBusy(true);
    setFieldErrors({});
    setError(null);
    let outcome: CashOutcome;
    try {
      outcome =
        target.kind === "edit"
          ? await editCashEntry({ id: target.row.id, ...fields })
          : await addCashEntry({ ...fields, comment });
    } catch {
      outcome = { ok: false, fields: {}, error: SAVE_FAILED };
    }
    finish(outcome, day);
  }

  async function confirmDelete() {
    if (busy || target.kind !== "edit") return;
    saveContext.current = actionContext();
    setBusy(true);
    setError(null);
    let outcome: CashOutcome;
    try {
      outcome = await deleteCashEntry({ id: target.row.id });
    } catch {
      outcome = { ok: false, fields: {}, error: SAVE_FAILED };
    }
    finish(outcome, null);
  }

  function finish(outcome: CashOutcome, savedDay: string | null) {
    if (outcome.ok) {
      if (savedDay === null) endDeleteFlow("deleted", saveContext.current);
      // #143: the comment is saved with a new entry when it is not blank after the trim
      // (`performAddCashWithComment`); an edit has no Komentarz.
      savedFlow(saveContext.current, savedDay !== null, { with_comment: !editing && checkComment(comment).length > 0 });
      // The actions have refreshed the screens; this one is left for where the member goes next. An
      // edit or a deletion goes back to the screen it came from, which comes back to its place (#117);
      // an add opens the saved month afresh.
      if (outcome.patch === null) {
        noteReturn(deletedHref);
        navigate.replace(deletedHref);
      } else if (!editing && savedDay !== null) {
        navigate.replace(`/transakcje?miesiac=${savedDay.slice(0, 7)}`);
      } else {
        if (editing) noteReturn(backHref);
        navigate.replace(backHref);
      }
      return;
    }
    if (outcome.savedWithoutComment) {
      savedFlow(saveContext.current, true, { with_comment: false });
      setSavedWithoutComment(true);
    }
    setBusy(false);
    setFieldErrors(outcome.fields);
    setError(outcome.error);
    focusFirst(outcome.fields);
  }

  // The category drawer's data comes with the screen (#119): the same categories and the same eight as
  // every other drawer, there at once, with the chosen category ticked.
  const sheetLoad: SheetLoad = {
    kind: "ready",
    choices: { ...choices, currentCategoryId: category?.id ?? null },
    // "No memory toggle" (§4.6, AC23): a cash entry has no merchant to remember.
    toggle: null,
  };

  const typedAmount = parseAmountMinor(amount);
  const categoryColour =
    category === null ? undefined : choices.categories.find((entry) => entry.id === category.id)?.colorGroup;

  return (
    <main aria-busy={busy} className="px-4 pt-1 pb-[max(18px,env(safe-area-inset-bottom))]">
      <Link
        href={backHref}
        onNavigate={() => {
          if (editing) noteReturn(backHref);
        }}
        data-track="cash-back"
        data-back
        className={`press-text t-field flex w-fit items-center gap-1 py-2 pr-3 font-semibold text-ink focus-ring`}
      >
        <Icon size={20} strokeWidth={2.5}>
          <IconGeometry name="chevron-left" />
        </Icon>
        {backLabel}
      </Link>
      <h1 className="t-title mb-4 text-ink">
        {editing ? "Edycja transakcji gotówkowej" : "Transakcja gotówkowa"}
      </h1>

      <div className="flex flex-col gap-3.5">
        {/* noValidate: the form names the field itself, in Polish, and the browser's own bubble
            would speak in the phone's language instead (AC30). */}
        <form noValidate onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
          <fieldset
            aria-label="Rodzaj"
            className="grid min-w-0 grid-cols-2 gap-1 rounded-control border border-line bg-surface p-1"
          >
            <DirectionOption value="DBIT" checked={direction === "DBIT"} onSelect={setDirection}>
              Wydatek
            </DirectionOption>
            <DirectionOption value="CRDT" checked={direction === "CRDT"} onSelect={setDirection}>
              Wpływ
            </DirectionOption>
          </fieldset>

          <Field
            ref={amountInput}
            id={amountId}
            label="Kwota"
            kind="amount"
            type="text"
            value={amount}
            onChange={(event) => {
              setAmount(event.target.value);
              clearError("amount");
            }}
            placeholder="0,00"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="done"
            error={fieldErrors.amount}
            className="placeholder:font-normal"
          />

          <div className="flex flex-col gap-(--space-8)">
            <span id={categoryLabelId} className={LABEL}>
              Kategoria
            </span>
            {split !== null ? (
              <Link
                href={split.editHref}
                data-cash-split-category
                aria-labelledby={`${categoryLabelId} ${categoryValueId}`}
                className={`press ${FIELD} w-full text-left focus-ring ${edge(false)}`}
              >
                <Icon className="shrink-0 text-ink-muted" size={16}>
                  <IconGeometry name="tag" />
                </Icon>
                <span id={categoryValueId} className="t-field min-w-0 flex-1 truncate font-semibold">
                  Podzielona — edytuj części
                </span>
                <Icon className="shrink-0 text-ink-muted" size={16} strokeWidth={2.5}>
                  <IconGeometry name="chevron-right" />
                </Icon>
              </Link>
            ) : (
              <button
                ref={categoryButton}
                type="button"
                aria-haspopup="dialog"
                aria-labelledby={`${categoryLabelId} ${categoryValueId}`}
                aria-describedby={fieldErrors.category ? categoryMessageId : undefined}
                data-track="cash-category"
                onClick={() => setPicking(true)}
                className={`press ${FIELD} w-full text-left focus-ring ${
                  edge(fieldErrors.category !== undefined)
                }`}
              >
                <Icon className="shrink-0 text-ink-muted" size={16}>
                  <IconGeometry name="tag" />
                </Icon>
                {category !== null && categoryColour !== undefined && (
                  <span
                    aria-hidden="true"
                    className={`size-2.5 shrink-0 rounded-full ${dotClass(categoryColour)}`}
                  />
                )}
                <span
                  id={categoryValueId}
                  className={`t-field min-w-0 flex-1 truncate ${
                    category === null ? "text-ink-muted" : "font-semibold"
                  }`}
                >
                  {category === null ? "Wybierz kategorię" : category.name}
                </span>
                <Icon className="shrink-0 text-ink-muted" size={16} strokeWidth={2.5}>
                  <IconGeometry name="chevron-right" />
                </Icon>
              </button>
            )}
            <Message id={categoryMessageId}>{fieldErrors.category}</Message>
          </div>

          <div className="flex flex-col gap-(--space-8)">
            <label htmlFor={dateId} className={LABEL}>
              Data
            </label>
            {/* The native date picker, laid invisibly over a row that says the day the way the
                frame does: on iPhone a tap on the row opens the picker, and the input is the one
                that holds the value. */}
            <div
              className={`${FIELD} relative focus-ring-container ${
                edge(fieldErrors.date !== undefined)
              }`}
            >
              <Icon className="shrink-0 text-ink-muted" size={16}>
                <IconGeometry name="calendar" />
              </Icon>
              <span aria-hidden="true" className="t-field min-w-0 flex-1 font-semibold">
                {displayDay(day)}
                {day === today && <span className="font-normal text-ink-muted"> · dziś</span>}
              </span>
              <Icon className="shrink-0 text-ink-muted" size={16} strokeWidth={2.5}>
                <IconGeometry name="chevron-down" />
              </Icon>
              <input
                ref={dateInput}
                id={dateId}
                type="date"
                value={day}
                max={today}
                onChange={(event) => {
                  setDay(event.target.value);
                  clearError("date");
                }}
                aria-invalid={fieldErrors.date !== undefined}
                aria-describedby={`${dateHintId}${fieldErrors.date ? ` ${dateMessageId}` : ""}`}
                className="t-field absolute inset-0 size-full cursor-pointer opacity-0"
              />
            </div>
            <p id={dateHintId} className="t-small text-ink-muted">
              Miesiąc księgowy = miesiąc tej daty.
            </p>
            <Message id={dateMessageId}>{fieldErrors.date}</Message>
          </div>

          <Field
            ref={noteInput}
            id={noteId}
            label="Opis (opcjonalnie)"
            type="text"
            value={note}
            onChange={(event) => {
              setNote(event.target.value);
              clearError("note");
            }}
            placeholder="np. targ, fryzjer, kieszonkowe"
            autoComplete="off"
            enterKeyHint="done"
            error={fieldErrors.note}
          />

          {!editing && (
            <Field
              multiline
              ref={commentInput}
              id={commentId}
              label="Komentarz (opcjonalnie)"
              value={comment}
              onChange={(event) => {
                setComment(event.target.value);
                clearError("comment");
              }}
              autoComplete="off"
              error={fieldErrors.comment}
            />
          )}
          {!editing && (
            // AC66 (CZĘŚCI, /pm-cpo 2026-11-09): the comment card's own counter, always shown; the too-long error
            // stays the spoken message.
            <div
              data-comment-counter
              aria-hidden="true"
              className={`-mt-2 t-meta text-right ${checkComment(comment).tooLong ? "font-semibold text-warning-ink" : "text-ink-muted"}`}
            >
              {checkComment(comment).length}/{COMMENT_MAX}
            </div>
          )}

          {error !== null && (
            <p
              role="alert"
              className="t-caption rounded-control bg-warning-bg px-3 py-2 font-semibold text-warning-ink"
            >
              {error}
            </p>
          )}

          {confirmingDelete ? (
            <div
              role="group"
              aria-label="Potwierdź usunięcie"
              className="flex flex-col gap-2.5 rounded-control bg-warning-bg p-3"
            >
              <p className="t-small font-semibold text-warning-ink">
                Usunąć tę transakcję gotówkową?
              </p>
              {target.kind === "edit" && (
                <p className="t-caption break-words text-warning-ink">
                  {target.row.title} · {target.row.amount}
                </p>
              )}
              <div className="flex gap-2">
                <Button variant="destructive" disabled={busy} onClick={() => void confirmDelete()} className="flex-1">
                  {busy ? "Usuwam…" : "Tak, usuń"}
                </Button>
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() => {
                    endDeleteFlow("abandoned");
                    setConfirmingDelete(false);
                    setError(null);
                  }}
                  className="flex-1"
                >
                  Nie, zostaw
                </Button>
              </div>
            </div>
          ) : (
            <>
              <Button data-track="cash-save" type="submit" disabled={busy || savedWithoutComment || (!editing && checkComment(comment).tooLong)} className="w-full gap-2">
                {!busy && (
                  <Icon size={16}>
                    <IconGeometry name="check" />
                  </Icon>
                )}
                {busy ? "Zapisuję…" : "Zapisz"}
              </Button>
              {editing && (
                <Button
                  variant="destructive-text"
                  disabled={busy}
                  onClick={() => {
                    setError(null);
                    setConfirmingDelete(true);
                  }}
                  className="-my-1 py-2.5"
                >
                  Usuń
                </Button>
              )}
            </>
          )}
        </form>
      </div>

      {picking && (
        <CategorySheet
          usageSheet="cash"
          title="Kategoria transakcji"
          backLabel="Transakcja gotówkowa"
          summary={
            <SheetSummary
              title={note.trim() === "" ? "Gotówka" : note.trim()}
              amount={typedAmount.ok ? `${formatAmountInput(typedAmount.minor)} zł` : null}
              meta={day === "" ? "Gotówka" : `${shortDateLabel(day)} · Gotówka`}
            />
          }
          load={sheetLoad}
          // Nothing is fetched, so nothing can fail.
          onRetry={() => undefined}
          onChoose={async (picked) => {
            setCategory({ id: picked.id, name: picked.name });
            clearError("category");
            return null;
          }}
          onClose={() => setPicking(false)}
        />
      )}
    </main>
  );
}

// "Wydatek" and "Wpływ" as the frame's segmented control: two radios, so that the keyboard and a
// screen reader get the semantics of a choice of one for free; the selected one is drawn dark.
function DirectionOption({
  value,
  checked,
  onSelect,
  children,
}: {
  value: Direction;
  checked: boolean;
  onSelect: (value: Direction) => void;
  children: ReactNode;
}) {
  return (
    <label className={`${checked ? "press-ink" : "press"} t-body relative flex min-h-11 cursor-pointer items-center justify-center rounded-segment font-bold text-ink-muted has-[:checked]:bg-ink has-[:checked]:text-white focus-ring-within`}>
      <input
        type="radio"
        name="direction"
        value={value}
        checked={checked}
        onChange={() => onSelect(value)}
        className="sr-only"
      />
      {children}
    </label>
  );
}

// What is wrong with a field, drawn under it; nothing when it is fine.
function Message({ id, children }: { id: string; children: string | undefined }) {
  return children === undefined ? null : (
    <p id={id} role="alert" className={MESSAGE}>
      {children}
    </p>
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

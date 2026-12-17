"use client";

import { IconGeometry } from "@/components/icons";

import { Button } from "@/components/standard/button";
import { Field } from "@/components/standard/field";
import { Card } from "@/components/standard/card";
import { actionContext, trackAction, useUsageFlow, useUsageError } from "@/lib/usage/actions";
import { useBalanceUndo } from "@/components/balance-undo";
import { useNavigate } from "@/components/navigation-provider";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { warsawDate } from "@shared/calendar.ts";
import { parseAmountMinor } from "@shared/cash/entry.ts";
import { parseItemName } from "@shared/manual/balances.ts";
import {
  DELETE_CONFIRM_BODY,
  ENTRY_MESSAGES,
  amountFieldText,
  deleteConfirmTitle,
  editingBarText,
  entryToReplace,
  expectedTarget,
  moveConfirmBody,
  moveConfirmTitle,
  overwriteWarning,
  toastDeleted,
  toastEdited,
  toastSaved,
} from "@shared/manual/entries.ts";
import { ConfirmSheet } from "@/components/month-lock/confirm-sheet";
import {
  formatChange,
  parseBalanceForm,
  type ManualEntryView,
  type ManualFieldErrors,
} from "@/lib/manual/form";
import type { ManualHistoryRowView, ManualItemScreenView } from "@/lib/manual/view";
import {
  archiveManualItem,
  deleteManualBalance,
  editManualBalance,
  renameManualItem,
  saveManualBalance,
} from "../actions";
import { CheckIcon, Failure, groupAmountText, LABEL, attempt } from "../ui";

// One manual item's screen (spec §4.2, AC6, AC7, AC13, AC25, AC26; frames E4a/E4b): group and name,
// „Stan na", the amount (focused on open, numeric keyboard), the note, „Zapisz stan", the history,
// „Zmień nazwę" / „Archiwizuj". A full screen, not a sheet: a sheet jumps when the keyboard opens.
//
// The „Zmiana wobec" bar appears when the amount field has lost focus with a valid amount, never while
// it has focus, and only when the item has a current balance. The save button and the history's pencil
// and trash do not take focus from the field on press, so that the bar appearing above them cannot move
// them out from under the tap (#221 round 1: the bar moved the history 53 px and the tap was lost). Every input is 16 px, below which Safari on iPhone zooms in.
//
// ED1-ED4 (edit-delete-undo spec §4, frames ED1-ED4): each history row has a pencil and a trash. The pencil
// fills the form with that entry and marks it as an edit („Edytujesz wpis z …", „Anuluj", „Zapisz zmianę");
// the trash asks first (ED4). Under „Stan na" a line says when the date already has an entry that a save
// would replace (ED6; any entry of the item, `item.entries`, not only the listed ones); it informs, nothing
// is blocked. An edit that moves onto a date with an entry asks first (ED3), and sends the entry it showed
// as `expectedTarget`, so that a change in between asks again with the current entry (ED5c). A delete
// leaves the screen where it is, the row gone (ED8). After a save, an edit and a delete the Cofnij toast is
// handed to `BalanceUndoProvider` (ED14), which lives above this screen and so survives the navigation.
//
// Opened from a savings detail (savings spec AC20), `returnHref` is that detail: a save goes back to it
// (replacing this screen, as the cash form's save does), where the new balance shows. Opened from
// Więcej it is `null` and a save goes to the list of balances (owner 2026-10-31).

export function ItemScreen({ item, returnHref = null }: { item: ManualItemScreenView; returnHref?: string | null }) {
  const navigate = useNavigate();
  const balanceUndo = useBalanceUndo();
  const savedFlow = useUsageFlow("balance_update", undefined, { from: returnHref === null ? "more" : "savings_detail" });
  const ids = useId();
  const amountInput = useRef<HTMLInputElement>(null);
  const [amount, setAmount] = useState("");
  const [day, setDay] = useState(item.defaultDate);
  const [note, setNote] = useState("");
  // True from the moment the amount field loses focus until it is focused or edited again (AC26).
  const [settled, setSettled] = useState(false);
  const [errors, setErrors] = useState<ManualFieldErrors>({});
  const [error, setError] = useState<string | null>(null);
  useUsageError(error);
  const [busy, setBusy] = useState(false);

  // The date of the entry the form edits, or `null` for a new balance (ED2).
  const [editing, setEditing] = useState<string | null>(null);
  const editBar = useRef<HTMLDivElement>(null);
  // ED3: the entry an edit onto another date would replace, asked about before saving.
  const [moveTarget, setMoveTarget] = useState<ManualEntryView | null>(null);
  // ED4: the row whose trash was tapped.
  const [deleting, setDeleting] = useState<ManualHistoryRowView | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  // What a delete that found the entry already gone says (spec §8).
  const [listError, setListError] = useState<string | null>(null);
  useUsageError(listError);

  const [renaming, setRenaming] = useState(false);
  const [newName, setNewName] = useState(item.name);
  const [renameError, setRenameError] = useState<string | null>(null);
  useUsageError(renameError);
  const [confirming, setConfirming] = useState(false);
  const [archiveError, setArchiveError] = useState<string | null>(null);

  useEffect(() => {
    amountInput.current?.focus();
  }, []);

  // The pencil of a row far down the history: bring the bar into view.
  useEffect(() => {
    if (editing === null) return;
    amountInput.current?.focus({ preventScroll: true });
    editBar.current?.scrollIntoView({ block: "nearest" });
  }, [editing]);

  const replaced = entryToReplace(item.entries, day, editing);

  /** ED2: back to the form as it opened. */
  function resetForm() {
    setEditing(null);
    setDay(item.defaultDate);
    setAmount("");
    setNote("");
    setSettled(false);
    setErrors({});
    setError(null);
  }

  function startEdit(row: ManualHistoryRowView) {
    if (busy) return;
    setEditing(row.asOf);
    setDay(row.asOf);
    setAmount(groupAmountText(amountFieldText(row.amountMinor)));
    setNote(row.note ?? "");
    setSettled(false);
    setErrors({});
    setError(null);
    setListError(null);
  }

  const typed = parseAmountMinor(amount, true);
  const showBar = settled && typed.ok && item.currentMinor !== null && item.currentDay !== null;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = { itemId: item.id, amount, date: day, note };
    const parsed = parseBalanceForm(fields, warsawDate(new Date()));
    if (!parsed.ok) {
      setErrors(parsed.errors);
      setError(null);
      return;
    }
    if (editing !== null) {
      // ED5: another date that has an entry asks first; the same date, or an empty one, saves at once.
      if (replaced !== null) setMoveTarget(replaced);
      else await submitEdit(null);
      return;
    }
    setBusy(true);
    setErrors({});
    setError(null);
    const context = actionContext();
    const outcome = await attempt(() => saveManualBalance(fields));
    setBusy(false);
    if (outcome.ok) {
      savedFlow(context, true, { edit: false });
      // ED14: the toast lives above the screens, so it outlives this navigation.
      balanceUndo.show({ itemId: item.id, changes: outcome.changes, message: toastSaved(fields.date) });
      // Opened from savings: back to that detail; opened from Więcej: the list of balances.
      navigate.replace(returnHref ?? "/wiecej/aktualizacja-salda");
      return;
    }
    setErrors(outcome.fields);
    setError(outcome.error);
  }

  /** ED3-ED5c: `shown` is the entry at the form's date that the member was shown, or `null` for none. */
  async function submitEdit(shown: ManualEntryView | null) {
    if (busy || editing === null) return;
    setBusy(true);
    setErrors({});
    setError(null);
    const context = actionContext();
    const outcome = await attempt(() =>
      editManualBalance({
        itemId: item.id,
        fromDate: editing,
        date: day,
        amount,
        note,
        expectedTarget: expectedTarget(shown),
      }),
    );
    setBusy(false);
    if (outcome.ok) {
      setMoveTarget(null);
      // #229: a past entry edited, told apart from a new balance.
      savedFlow(context, true, { edit: true });
      balanceUndo.show({ itemId: item.id, changes: outcome.changes, message: toastEdited(day) });
      navigate.replace(returnHref ?? "/wiecej/aktualizacja-salda");
      return;
    }
    // ED5c: the target changed meanwhile: ask again, with the entry that is there now.
    if (outcome.targetChanged !== undefined) {
      setMoveTarget(outcome.targetChanged);
      return;
    }
    // ED5b and the rest: the screen's own failure line, nothing changed.
    setMoveTarget(null);
    setErrors(outcome.fields);
    setError(outcome.error);
    // The entry being edited is gone (another member deleted it): the form keeps what was typed, as a new balance.
    if (outcome.stale && outcome.error === ENTRY_MESSAGES.editGone) setEditing(null);
  }

  /** ED8: the screen stays, the row gone. An entry that is already gone is said so, and no more. */
  async function remove() {
    if (busy || deleting === null) return;
    const context = actionContext();
    setBusy(true);
    setDeleteError(null);
    const outcome = await attempt(() => deleteManualBalance({ itemId: item.id, date: deleting.asOf }));
    setBusy(false);
    if (outcome.ok || outcome.stale) {
      // ED14: the screen stays, so the toast shows on it.
      if (outcome.ok) {
        trackAction("balance_entry_action", { action: "delete" }, context);
        balanceUndo.show({ itemId: item.id, changes: outcome.changes, message: toastDeleted(deleting.asOf), deleted: true });
      }
      if (editing === deleting.asOf) resetForm();
      setDeleting(null);
      setListError(outcome.ok ? null : outcome.error);
      return;
    }
    setDeleteError(outcome.error);
  }

  async function rename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const parsed = parseItemName(newName);
    if (!parsed.ok) {
      setRenameError(parsed.message);
      return;
    }
    const context = actionContext();
    setBusy(true);
    setRenameError(null);
    const outcome = await attempt(() => renameManualItem({ itemId: item.id, name: newName }));
    setBusy(false);
    if (outcome.ok) {
      trackAction("balance_entry_action", { action: "rename" }, context);
      setRenaming(false);
      return;
    }
    setRenameError(outcome.fields.name ?? outcome.error);
  }

  async function archive() {
    if (busy) return;
    const context = actionContext();
    setBusy(true);
    setArchiveError(null);
    const outcome = await attempt(() => archiveManualItem({ itemId: item.id }));
    if (outcome.ok) {
      trackAction("balance_entry_action", { action: "archive" }, context);
      // Same return as a save (F21): opened from savings, back to savings.
      if (returnHref !== null) navigate.replace(returnHref);
      else navigate.push("/wiecej/aktualizacja-salda");
      return;
    }
    setBusy(false);
    setArchiveError(outcome.error);
  }

  return (
    <>
      <p className="mt-1 t-label text-ink-muted uppercase">{item.groupTitle}</p>
      <h1 className="t-title break-words text-ink">{item.name}</h1>

      {editing !== null && (
        <div
          ref={editBar}
          data-testid="manual-edit-bar"
          className="mt-3.5 flex items-center gap-2 rounded-control bg-accent-soft px-3 py-2.5 t-small font-bold"
        >
          <PencilIcon size={16} className="shrink-0 text-accent" />
          <span className="min-w-0 flex-1 text-accent">{editingBarText(editing)}</span>
          <Button
            type="button"
            disabled={busy}
            onClick={resetForm}
            variant="text" className="shrink-0 text-ink-muted!"
          >
            Anuluj
          </Button>
        </div>
      )}

      <div data-sections className="mt-5 flex flex-col gap-(--space-20)">
        <form noValidate onSubmit={(event) => void save(event)} data-sections className="flex flex-col gap-(--space-20)">
          <div className="flex flex-col gap-1.5">
            <div>
              <Field
                id={`${ids}-date`} label="Stan na" error={errors.date}
                type="date"
                value={day}
                max={warsawDate(new Date())}
                onChange={(event) => setDay(event.target.value)}
              />
            </div>
            {replaced !== null && (
              <p
                role="status"
                data-testid="manual-overwrite-warning"
                className="flex items-center gap-1.5 rounded-control bg-warning-bg px-2.5 py-[7px] t-caption font-semibold text-warning-ink"
              >
                <InfoIcon />
                <span className="min-w-0 flex-1">{overwriteWarning(day, replaced.amount)}</span>
              </p>
            )}
          </div>
          <div>
            <Field
              id={`${ids}-amount`} label={item.amountLabel} error={errors.amount} kind="amount"
              ref={amountInput}
              type="text"
              inputMode="decimal"
              value={amount}
              onChange={(event) => {
                setAmount(event.target.value);
                setSettled(false);
              }}
              onFocus={() => setSettled(false)}
              onBlur={() => {
                setAmount((current) => groupAmountText(current));
                setSettled(true);
              }}
              placeholder="0,00"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="done"
            />
          </div>
          <div>
            <Field
              id={`${ids}-note`} label="Notatka (opcjonalnie)" error={errors.note}
              type="text"
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="np. nadpłata, rata wrzesień"
              autoComplete="off"
            />
          </div>

          {showBar && typed.ok && item.currentMinor !== null && (
            <p
              data-testid="manual-change-bar"
              className="flex items-center justify-between gap-3 rounded-control bg-accent-soft px-3.5 py-2.5 t-body text-ink-muted"
            >
              <span>Zmiana wobec {item.currentDay}</span>
              <span className="font-bold whitespace-nowrap text-accent">
                {formatChange(typed.minor, item.currentMinor)}
              </span>
            </p>
          )}

          <Failure message={error} />
          <Button
            data-track="balance-save"
            type="submit"
            disabled={busy}
            onMouseDown={(event) => event.preventDefault()}
            className="w-full"
          >
            <CheckIcon />
            {busy ? "Zapisuję…" : editing === null ? "Zapisz stan" : "Zapisz zmianę"}
          </Button>
        </form>

        <section aria-label="Historia" className="flex flex-col gap-2">
          <h2 className={LABEL}>Historia</h2>
          <Failure message={listError} />
          {item.history.length === 0 ? (
            <p className="t-small text-ink-muted">Brak wpisów</p>
          ) : (
            <Card className="px-3.5"><ul className="flex flex-col">
              {item.history.map((entry) => (
                <li
                  key={entry.asOf}
                  data-entry={entry.asOf}
                  data-editing={entry.asOf === editing ? "true" : undefined}
                  className={`flex min-h-11 items-center gap-2 py-0.5 ${entry.asOf === editing
                    ? "-mx-2 rounded-control border-b border-transparent bg-accent-soft px-2"
                    : "border-b border-line last:border-b-0"
                    }`}
                >
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5 py-1.5">
                    <div className="flex items-baseline justify-between gap-3 t-body">
                      <span className="min-w-0">
                        <span className="font-semibold text-ink">{entry.date}</span>{" "}
                        <span className="t-caption text-ink-muted">{entry.author}</span>
                      </span>
                      <span className="font-semibold whitespace-nowrap text-ink">{entry.amount}</span>
                    </div>
                    {entry.note !== null && (
                      <p className="t-caption break-words text-ink-muted">{entry.note}</p>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <Button
                      type="button"
                      aria-label={`Edytuj wpis z ${entry.date}`}
                      data-entry-action="edit"
                      onMouseDown={(event) => event.preventDefault()}
                      disabled={busy}
                      onClick={() => startEdit(entry)}
                      variant="text" className="h-11 w-11 text-ink-muted!"
                    >
                      <PencilIcon size={16} />
                    </Button>
                    <Button
                      type="button"
                      aria-label={`Usuń wpis z ${entry.date}`}
                      data-entry-action="delete"
                      onMouseDown={(event) => event.preventDefault()}
                      disabled={busy}
                      onClick={() => {
                        setDeleteError(null);
                        setListError(null);
                        setDeleting(entry);
                      }}
                      variant="text" className="h-11 w-11 text-ink-muted!"
                    >
                      <TrashIcon />
                    </Button>
                  </div>
                </li>
              ))}
            </ul></Card>
          )}
          {item.history.length >= 12 && <p className="px-1 t-caption text-ink-muted">… do 12 wpisów</p>}
        </section>

        {renaming ? (
          <form noValidate onSubmit={(event) => void rename(event)} className="flex flex-col gap-2">
            <div>
              <Field
                id={`${ids}-rename`} label="Nowa nazwa" error={renameError ?? undefined}
                type="text"
                value={newName}
                onChange={(event) => setNewName(event.target.value)}
                autoComplete="off"
              />
            </div>
            <div className="flex gap-2">
              <Button type="submit" disabled={busy} className="flex-1">
                Zapisz nazwę
              </Button>
              <Button
                type="button"
                disabled={busy}
                onClick={() => {
                  setRenaming(false);
                  setNewName(item.name);
                  setRenameError(null);
                }}
                variant="secondary" className="flex-1"
              >
                Anuluj
              </Button>
            </div>
          </form>
        ) : (
          <div className="flex justify-between">
            <Button
              type="button"
              onClick={() => {
                setNewName(item.name);
                setRenaming(true);
              }}
              variant="text" className="py-2.5"
            >
              Zmień nazwę
            </Button>
            <Button
              type="button"
              onClick={() => {
                setArchiveError(null);
                setConfirming(true);
              }}
              variant="destructive-text" className="py-2.5"
            >
              Archiwizuj
            </Button>
          </div>
        )}

      </div>

      {moveTarget !== null && editing !== null && (
        <ConfirmSheet
          title={moveConfirmTitle(day, moveTarget.amount)}
          confirmLabel="Zastąp"
          busyLabel="Zastępuję…"
          busy={busy}
          error={null}
          onConfirm={() => void submitEdit(moveTarget)}
          onClose={() => setMoveTarget(null)}
        >
          <p data-testid="manual-move-body" className="t-small text-ink-muted">
            {moveConfirmBody(editing, day)}
          </p>
        </ConfirmSheet>
      )}

      {deleting !== null && (
        <ConfirmSheet
          title={deleteConfirmTitle(deleting.asOf, deleting.amount)}
          destructive
          confirmLabel="Usuń"
          busyLabel="Usuwam…"
          busy={busy}
          error={deleteError}
          onConfirm={() => void remove()}
          onClose={() => {
            setDeleting(null);
            setDeleteError(null);
          }}
        >
          <p data-testid="manual-delete-body" className="t-small text-ink-muted">
            {DELETE_CONFIRM_BODY}
          </p>
        </ConfirmSheet>
      )}

      {confirming && (
        <ConfirmSheet
          title={`Archiwizować ${item.name}? Zniknie z Home; historia zostanie.`}
          confirmLabel="Archiwizuj"
          busyLabel="Archiwizuję…"
          busy={busy}
          error={archiveError}
          onConfirm={() => void archive()}
          onClose={() => setConfirming(false)}
        >
          {null}
        </ConfirmSheet>
      )}
    </>
  );
}

// The frames' icons (lucide `pencil`, `trash-2`, `info`), drawn in the colour of the text around them.
function Icon({ size, className, children }: { size: number; className?: string; children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      {children}
    </svg>
  );
}

function PencilIcon({ size, className }: { size: number; className?: string }) {
  return (
    <Icon size={size} className={className}>
      <IconGeometry name="pencil" />
    </Icon>
  );
}

function TrashIcon() {
  return (
    <Icon size={16}>
      <IconGeometry name="trash-2" />
    </Icon>
  );
}

function InfoIcon() {
  return (
    <Icon size={16} className="shrink-0">
      <IconGeometry name="info" />
    </Icon>
  );
}

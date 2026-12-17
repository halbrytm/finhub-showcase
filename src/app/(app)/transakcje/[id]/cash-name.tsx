"use client";

import { actionContext, trackAction, useUsageError } from "@/lib/usage/actions";
import { rowContext } from "@/lib/usage/transaction";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { NOTE_MAX_LENGTH, parseCashName } from "@shared/cash/entry.ts";
import { renameCashEntry } from "@/app/(app)/transakcje/actions";
import { SAVE_FAILED, type RenameOutcome } from "@/lib/transakcje/outcome";
import { Button } from "@/components/standard/button";
import { Field } from "@/components/standard/field";
import type { RowView } from "@/lib/transakcje/view";
import { PencilIcon } from "./comment-card";

// The name of a cash entry on its details screen, edited in place (#143, G1): the comment card's
// pattern (frames C1/C2, `comment-card.tsx`). At rest the title is the control, with the pencil the
// empty comment card draws; a tap turns it into a field with a counter and „Anuluj"/„Zapisz". Only a
// cash entry gets this: a bank row keeps the bank's words, drawn as plain text by the screen.
//
// The name is the form's Opis (`merchant_display`), with Opis's rule: a blank name is saved as none and
// the entry is drawn as „Gotówka" again (G4, changed 2026-10-24), and „Zapisz" is off over the limit,
// as the comment's is over its own; the server refuses that again. The rename is logged by the
// cash-row trigger (G3). „Anuluj", „‹" or leaving the screen send nothing. A saved rename is the usage
// event `detail_action` `cash_rename` (#143, added 2026-10-24).

export function CashName({ row }: { row: RowView }) {
  const [editing, setEditing] = useState(false);
  const title = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  useEffect(() => {
    if (!editing && wasEditing.current) title.current?.focus({ preventScroll: true });
    wasEditing.current = editing;
  }, [editing]);

  if (editing) return <NameEditor row={row} onDone={() => setEditing(false)} />;

  return (
    <button
      ref={title}
      type="button"
      data-cash-name
      onClick={() => setEditing(true)}
      className={`press -mx-1 flex items-center gap-2 self-start rounded-segment px-1 text-left focus-ring`}
    >
      <span data-details-title className="t-headline min-w-0 break-words text-ink">
        {row.title}
      </span>
      <span className="text-ink-muted">
        <PencilIcon />
      </span>
    </button>
  );
}

function NameEditor({ row, onDone }: { row: RowView; onDone: () => void }) {
  const field = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(row.cash?.note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useUsageError(error);
  const parsed = parseCashName(text);
  const length = [...text.trim()].length;
  const tooLong = !parsed.ok;

  useEffect(() => {
    const element = field.current;
    if (element) {
      element.focus({ preventScroll: true });
      element.setSelectionRange(element.value.length, element.value.length);
    }
  }, []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !parsed.ok) return;
    const context = actionContext();
    setBusy(true);
    setError(null);
    let outcome: RenameOutcome;
    try {
      outcome = await renameCashEntry({ id: row.id, name: text });
    } catch {
      outcome = { ok: false, error: SAVE_FAILED };
    }
    if (outcome.ok) {
      trackAction("detail_action", { action: "cash_rename", ...rowContext(row) }, context);
      onDone();
      return;
    }
    setBusy(false);
    setError(outcome.error);
  }

  return (
    <form data-cash-name-editor noValidate onSubmit={(event) => void save(event)} className="flex flex-col gap-2">
      <div className="flex flex-col gap-1">
        {/* The Field primitive: 16 px, since Safari on iPhone zooms into any smaller field. */}
        <Field
          ref={field}
          data-cash-name-field
          type="text"
          aria-label="Opis"
          value={text}
          readOnly={busy}
          onChange={(event) => {
            setText(event.target.value);
            setError(null);
          }}
          aria-invalid={tooLong}
          autoComplete="off"
          enterKeyHint="done"
        />
        <div
          data-cash-name-counter
          aria-hidden="true"
          className={`t-meta text-right ${tooLong ? "font-semibold text-warning-ink" : "text-ink-muted"}`}
        >
          {length}/{NOTE_MAX_LENGTH}
        </div>
      </div>
      {error !== null && (
        <p role="alert" className="t-caption rounded-control bg-warning-bg px-3 py-2 font-semibold text-warning-ink">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2.5">
        <Button variant="secondary" size="small" data-cash-name-cancel disabled={busy} onClick={onDone}>
          Anuluj
        </Button>
        <Button type="submit" size="small" data-cash-name-save disabled={busy || !parsed.ok}>
          Zapisz
        </Button>
      </div>
    </form>
  );
}

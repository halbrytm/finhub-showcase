"use client";

import { IconGeometry } from "@/components/icons";
import { Button } from "@/components/standard/button";
import { Sheet, useSheetClose } from "@/components/standard/sheet";

import { actionContext, elapsed, trackAction, useUsageError } from "@/lib/usage/actions";
import { rowContext } from "@/lib/usage/transaction";

import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { shortDateLabel } from "@shared/calendar.ts";
import { ACCOUNT_STRIP } from "@/components/account-strip";
import {
  COMMENT_MAX,
  COMMENT_TOO_LONG,
  type CommentOutcome,
  type CommentView,
} from "@/lib/comments/view";
import { checkComment, deleteCommentOf, saveCommentText, settleComment, storedAfterRefusal } from "./submit";
import type { RowView } from "@/lib/transakcje/view";

// The comment drawer (job 2, spec §4.3, frame 03): a bottom sheet with the transaction's summary,
// a multiline field holding the current comment (empty when there is none), who last edited it
// and when, and Usuń and Zapisz. Saving empty text deletes the comment (AC18); a comment over 2000
// characters is not saved and the drawer says so (AC20). The database is the backstop for that
// limit; the drawer refuses first so that nothing is sent.
//
// It is the Sheet primitive (`components/standard/sheet.tsx`, standard adoption S.1), in its second anatomy:
// no drawn title (`hideTitle`: „Komentarz” names the dialog), and the field takes focus as it opens
// (`initialFocus`), so the on-screen keyboard is up at once. The primitive owns the native modal `<dialog>`,
// the page pin, the keyboard fit, the motion and the one close path; every way out (the dim, Escape, ×, a
// finished save or delete) goes through the `close` it hands to `useSheetClose`. The field is 16 px, below
// which Safari on iPhone zooms into it.
//
// What it saved is handed to `onSaved`; the provider draws the row from it without a reload.

type Visit = { start: number; ended: boolean; generation: number; via: "button" | "backdrop" | undefined };

export function CommentDrawer({
  row,
  onSaved,
  onChanged,
  onClose,
}: {
  row: RowView;
  /** Called once a save or delete went through, before the drawer closes: the comment the
   * transaction now has, `null` for none. */
  onSaved: (comment: CommentView | null) => void;
  /** Called when a save was refused because the comment changed meanwhile (#180 S3): the comment the
   * transaction has now, `null` for none. The drawer stays open on the typed text and the version it
   * opened with; the screen behind draws the stored comment, so opening again shows it. */
  onChanged: (comment: CommentView | null) => void;
  onClose: () => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);

  // #229: `flow_ended` `comment` from the list's drawer, once per visit: saved, deleted (a delete, or a save of
  // empty text, AC18) or abandoned — by the close button, the backdrop, or any other way out.
  const visit = useRef<Visit>({ start: 0, ended: false, generation: 0, via: undefined });
  function endFlow(outcome: "saved" | "deleted" | "abandoned", context = actionContext()) {
    const state = visit.current;
    if (state.ended) return;
    state.ended = true;
    trackAction("flow_ended", {
      flow: "comment", from: "list", outcome, duration_ms: elapsed(state.start),
      ...(outcome === "abandoned" && state.via !== undefined ? { abandoned_by: state.via } : {}),
      ...rowContext(row),
    }, context);
  }
  useEffect(() => {
    const state = visit.current;
    state.start = performance.now();
    const generation = ++state.generation;
    // The drawer can go with its screen (Back) without its own close; a StrictMode rehearsal is cancelled by the next setup.
    return () => queueMicrotask(() => { if (state.generation === generation) endFlow("abandoned"); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const noteLeaving = (via: "button" | "backdrop") => {
    visit.current.via = via;
  };

  // A tap on the dim lands on the dialog itself, a tap inside on something within it. The primitive closes on it;
  // this only notes how the member left (`abandoned_by`).
  useEffect(() => {
    const dialog = field.current?.closest("dialog");
    if (!dialog) return;
    const noteDim = (event: MouseEvent) => {
      if (event.target === dialog) visit.current.via = "backdrop";
    };
    dialog.addEventListener("click", noteDim);
    return () => dialog.removeEventListener("click", noteDim);
  }, []);

  return (
    <Sheet
      title="Komentarz"
      hideTitle
      initialFocus={field}
      onClose={() => {
        endFlow("abandoned");
        onClose();
      }}
    >
      <CommentSheet row={row} field={field} noteLeaving={noteLeaving} endFlow={endFlow} onSaved={onSaved} onChanged={onChanged} />
    </Sheet>
  );
}

function CommentSheet({
  row,
  field,
  noteLeaving,
  endFlow,
  onSaved,
  onChanged,
}: {
  row: RowView;
  field: RefObject<HTMLTextAreaElement | null>;
  /** How the member left, for the abandoned flow's `abandoned_by`. */
  noteLeaving: (via: "button" | "backdrop") => void;
  endFlow: (outcome: "saved" | "deleted" | "abandoned", context?: ReturnType<typeof actionContext>) => void;
  onSaved: (comment: CommentView | null) => void;
  onChanged: (comment: CommentView | null) => void;
}) {
  const close = useSheetClose();
  const fieldId = useId();
  const messageId = useId();

  const [saved] = useState(row.comment);
  const [text, setText] = useState(row.comment?.body ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useUsageError(error);

  const { length, tooLong } = checkComment(text);
  const message = tooLong ? COMMENT_TOO_LONG : error;

  async function run(action: () => Promise<CommentOutcome>) {
    if (busy) return;
    const context = actionContext();
    setBusy(true);
    setError(null);
    const outcome = await settleComment(action);
    if (outcome.ok) {
      endFlow(outcome.comment === null ? "deleted" : "saved", context);
      onSaved(outcome.comment);
      close();
      return;
    }
    const stored = await storedAfterRefusal(row.id, outcome);
    if (stored !== undefined) onChanged(stored);
    setBusy(false);
    setError(outcome.error);
  }

  function save() {
    // Nothing is sent over the limit (AC20); the message is already on the screen.
    if (tooLong) {
      field.current?.focus();
      return;
    }
    void run(() => saveCommentText(row.id, text, saved?.updatedAt ?? null));
  }

  return (
    <>
      <div
        className={`flex flex-col gap-[5px] rounded-control border-l-[3px] bg-surface py-2.5 pr-[11px] pl-2.5 ${ACCOUNT_STRIP[row.accountColour]}`}
      >
        <div className="flex items-baseline justify-between gap-3">
          <span className="t-strong min-w-0 break-words">{row.title}</span>
          <span className="t-headline shrink-0 whitespace-nowrap">{row.amount}</span>
        </div>
        <div className="t-meta text-ink-muted">
          {shortDateLabel(row.resolvedDate)} · {row.accountName}
        </div>
      </div>

      <div className="flex items-center justify-between">
        <label htmlFor={fieldId} className="t-label text-ink-muted uppercase">
          Komentarz
        </label>
        <button
          type="button"
          aria-label="Zamknij"
          onClick={() => {
            noteLeaving("button");
            close();
          }}
          className={`press -m-2.5 rounded-full p-2.5 text-ink-muted focus-ring`}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <IconGeometry name="x" />
          </svg>
        </button>
      </div>

      {/* 16 px: Safari on iPhone zooms into any smaller field. With a keyboard up the sheet is as tall as the
          visible area at most, so the field gives way (its `min-h`), not the buttons under the keyboard. */}
      <textarea
        ref={field}
        id={fieldId}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setError(null);
        }}
        rows={5}
        aria-invalid={tooLong}
        aria-describedby={message === null ? undefined : messageId}
        autoComplete="off"
        enterKeyHint="enter"
        className={`t-field min-h-[84px] w-full resize-none rounded-control border bg-canvas px-3.5 py-3 text-ink outline-none ${
          tooLong ? "border-warning-ink" : "border-accent"
        }`}
      />

      <div className="t-caption flex items-start justify-between gap-3 text-ink-muted">
        <span>{saved === null ? "" : `${saved.author} · ${saved.stamp}`}</span>
        <span aria-hidden="true" className={tooLong ? "font-semibold text-warning-ink" : undefined}>
          {length}/{COMMENT_MAX}
        </span>
      </div>

      {message !== null && (
        <p
          id={messageId}
          role="alert"
          className="t-caption rounded-control bg-warning-bg px-3 py-2 font-semibold text-warning-ink"
        >
          {message}
        </p>
      )}

      <div className="grid grid-cols-2 gap-2.5">
        <Button variant="secondary" disabled={busy || saved === null} onClick={() => void run(() => deleteCommentOf(row.id))}>
          Usuń
        </Button>
        <Button variant="ink" disabled={busy || tooLong} onClick={save}>
          Zapisz
        </Button>
      </div>
    </>
  );
}

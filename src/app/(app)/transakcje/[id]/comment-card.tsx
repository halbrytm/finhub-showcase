"use client";

import { IconGeometry } from "@/components/icons";

import { actionContext, elapsed, trackAction, useUsageError } from "@/lib/usage/actions";
import { rowContext } from "@/lib/usage/transaction";
import { useEffect, useRef, useState } from "react";
import { useCategoryDrawer } from "@/components/category-drawer/provider";
import { Button } from "@/components/standard/button";
import { Card } from "@/components/standard/card";
import { checkComment, saveCommentText, storedAfterRefusal } from "@/components/comment-drawer/submit";
import { COMMENT_MAX, type CommentView } from "@/lib/comments/view";
import type { RowView } from "@/lib/transakcje/view";

// The comment of the details screen, edited in place (smooth-fixes spec §4.4, frames C1 and C2).
// At rest the card is the control: with a comment it shows the text and who wrote it and when, without
// one it reads „Dodaj komentarz". A tap turns it into a field with a counter and „Anuluj"/„Zapisz".
//
// Saving is the comment drawer's own: `saveCommentText` (`components/comment-drawer/submit.ts`),
// which reaches the same Server Action and the same database function, so empty text deletes
// (job 2 AC18), over 2000 characters is not sent (AC20) and a failure is the drawer's text. What came
// back is drawn at once through the provider's patches (`rememberComment`), as the drawer does.
// „Anuluj", „‹" or leaving the screen send nothing: the text lives only in this component.

export function CommentCard({ row }: { row: RowView }) {
  const [editing, setEditing] = useState(false);
  const card = useRef<HTMLButtonElement>(null);
  // Focus goes back to the card when the field closes; nothing is focused on first render.
  const wasEditing = useRef(false);
  useEffect(() => {
    if (!editing && wasEditing.current) card.current?.focus({ preventScroll: true });
    wasEditing.current = editing;
  }, [editing]);

  if (editing) return <CommentEditor row={row} onDone={() => setEditing(false)} />;

  const comment: CommentView | null = row.comment;
  return (
    <Card>
      <button
        ref={card}
        type="button"
        data-comment-card
        data-track="detail-comment"
        onClick={() => { setEditing(true); trackAction("detail_action", { action: "comment_edit", ...rowContext(row) }); }}
        className={`press flex w-full flex-col rounded-card px-(--space-14) py-3 text-left focus-ring ${
          comment === null ? "" : "gap-[3px]"
        }`}
      >
        {comment === null ? (
          <span data-comment-empty className="t-small flex items-center gap-2 text-ink-muted">
            <PencilIcon />
            Dodaj komentarz
          </span>
        ) : (
          <>
            <span data-comment-body className="t-body copyable block break-words whitespace-pre-wrap text-ink">
              {comment.body}
            </span>
            <span
              data-comment-author
              className="t-meta block w-full text-right text-ink-muted"
            >
              {comment.author} · {comment.stamp}
            </span>
          </>
        )}
      </button>
    </Card>
  );
}

function CommentEditor({ row, onDone }: { row: RowView; onDone: () => void }) {
  const drawer = useCategoryDrawer();
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(row.comment?.body ?? "");
  const [expectedUpdatedAt] = useState(row.comment?.updatedAt ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useUsageError(error);
  const { length, tooLong } = checkComment(text);

  // #229: `flow_ended` `comment` from the details card, once per edit: saved, deleted (empty text, AC18) or
  // abandoned (Anuluj, „‹", leaving the screen). The unmount that follows a save finds it already ended.
  const visit = useRef({ start: 0, ended: false, generation: 0 });
  function endFlow(outcome: "saved" | "deleted" | "abandoned", context = actionContext()) {
    const state = visit.current;
    if (state.ended) return;
    state.ended = true;
    trackAction("flow_ended", { flow: "comment", from: "details", outcome, duration_ms: elapsed(state.start), ...rowContext(row) }, context);
  }
  useEffect(() => {
    const state = visit.current;
    state.start = performance.now();
    const generation = ++state.generation;
    return () => queueMicrotask(() => { if (state.generation === generation) endFlow("abandoned"); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The field opens focused with the caret after the text, and the field with its buttons is
  // scrolled into view. The keyboard rises after the focus, shrinking the visual viewport, so the
  // scroll is done again on every resize of it while the field is open.
  useEffect(() => {
    const element = field.current;
    if (element) {
      element.focus({ preventScroll: true });
      element.setSelectionRange(element.value.length, element.value.length);
    }
    // The fixed tab bar covers the bottom of the layout viewport, so the wrapper's
    // `scroll-margin-bottom` is the room the shell reserves for it (`--spacing-tab-bar` plus the
    // safe area) and a gap: „nearest" then stops with the buttons above the bar, not under it.
    const fit = () => box.current?.scrollIntoView({ block: "nearest" });
    fit();
    const viewport = window.visualViewport;
    viewport?.addEventListener("resize", fit);
    return () => viewport?.removeEventListener("resize", fit);
  }, []);

  async function save() {
    // Nothing is sent over the limit; the counter is already red and „Zapisz" is off.
    if (busy || tooLong) return;
    const context = actionContext();
    setBusy(true);
    setError(null);
    const outcome = await saveCommentText(row.id, text, expectedUpdatedAt);
    if (outcome.ok) {
      endFlow(outcome.comment === null ? "deleted" : "saved", context);
      drawer.rememberComment(row.id, outcome.comment);
      onDone();
      return;
    }
    // Refused because the comment changed (#180 S3): the field keeps the typed text; the screen draws
    // the stored comment, so Anuluj and opening again shows it with its version.
    const stored = await storedAfterRefusal(row.id, outcome);
    if (stored !== undefined) drawer.rememberComment(row.id, stored);
    setBusy(false);
    setError(outcome.error);
  }

  return (
    <div ref={box} data-comment-editor className="flex scroll-mb-[calc(var(--spacing-tab-bar)+env(safe-area-inset-bottom)+16px)] flex-col gap-2">
      <div className={`flex flex-col gap-2 rounded-control border bg-surface px-(--space-14) py-3 ${tooLong ? "border-warning-ink" : "border-accent"}`}>
        {/* 16 px: Safari on iPhone zooms into any smaller field (the drawer's field is the same). */}
        <textarea
          ref={field}
          data-comment-field
          aria-label="Komentarz"
          value={text}
          readOnly={busy}
          onChange={(event) => {
            setText(event.target.value);
            setError(null);
          }}
          rows={2}
          aria-invalid={tooLong}
          autoComplete="off"
          enterKeyHint="enter"
          className="t-field field-sizing-content min-h-[44px] w-full resize-none bg-transparent text-ink outline-none"
        />
        <div
          data-comment-counter
          aria-hidden="true"
          className={`t-meta text-right ${tooLong ? "font-semibold text-warning-ink" : "text-ink-muted"}`}
        >
          {length}/{COMMENT_MAX}
        </div>
      </div>
      {error !== null && (
        <p role="alert" className="t-caption rounded-control bg-warning-bg px-3 py-2 font-semibold text-warning-ink">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2.5">
        <Button variant="secondary" size="small" data-comment-cancel disabled={busy} onClick={onDone}>
          Anuluj
        </Button>
        <Button size="small" data-comment-save disabled={busy || tooLong} onClick={() => void save()}>
          Zapisz
        </Button>
      </div>
    </div>
  );
}

// Lucide „pencil", as frame C1 draws the empty card (and the cash entry's name, `cash-name.tsx`).
export function PencilIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="shrink-0"
      aria-hidden="true"
    >
      <IconGeometry name="pencil" />
    </svg>
  );
}

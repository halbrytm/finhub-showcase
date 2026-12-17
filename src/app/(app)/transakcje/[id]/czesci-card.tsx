"use client";

import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { IconGeometry } from "@/components/icons";
import Link from "@/components/nav-link";
import { PinIcon, ZapIcon } from "@/components/category-drawer/budget-icons";
import { tintClasses } from "@/components/category-drawer/colours";
import { Button } from "@/components/standard/button";
import { Card } from "@/components/standard/card";
import {
  EXPAND_ACTION_CLASS,
  ExpandAction,
  ExpandChevron,
  ExpandGroup,
  ExpandItem,
  useExpandItem,
} from "@/components/standard/expand";
import { LINE_BASE, PressedLayer } from "@/components/pressed-layer";
import { actionContext, elapsed, trackAction, useUsageError } from "@/lib/usage/actions";
import { flagPiece, unflagPiece, unpinPiece } from "@/app/(app)/transakcje/budget-actions";
import { noPlanMessage, type BudgetSectionView, type PieceView, type PinOutcome } from "@/lib/budget/pin-outcome";
import { checkPartComment, savePartCommentText } from "@/lib/comments/part-client";
import { PART_COMMENT_MAX, commentLength, firstLine, type CommentView } from "@/lib/comments/view";
import type { SplitPartView, SplitSummaryView } from "@/lib/transakcje/details";
import { OPEN_REMAINDER, detailsOpenPart } from "@/lib/transakcje/details-return";
import type { EditorOrigin } from "@shared/transactions/czesci-edit.ts";
import type { CzesciEditorData } from "@/lib/transakcje/czesci-view";
import { PencilIcon } from "./comment-card";
import { oneOffSubline, pickerHref, pinnedTitle, useWrite } from "./budget-section";
import { CzesciEditor } from "./czesci-editor";

// The CZĘŚCI card of a split transaction's details (CZĘŚCI spec 2026-11-09 §4.1, frames CZ1–CZ3, rules
// `.ai/design/split-part-comments/frames/NOTE.md`): one card in place of „Kategorie · podział” and the
// per-part budget card. A row per part, the remainder included, in the order the list's badges use; under
// the badge its markers (the pin, „jednorazowy”, the comment's first line); the stamp line last.
//
// A tap on a row opens its panel under it (`Expand`, one open at a time, a tap outside closes it); every row has
// one, the remainder's included (AC19). The panel is the part's KOMENTARZ CZĘŚCI above its BUDŻET {rok}.
//
// KOMENTARZ CZĘŚCI reads „Dodaj komentarz do tej części” or the full text with „{autor} · {czas}”, and a tap turns it
// into the whole comment's in-place editor (a field, n/500, Anuluj, Zapisz). Unsaved text is dropped when the panel
// opens again, which is what a tap on another part or outside the card leads to (AC13).
//
// BUDŻET {rok}: „Przypnij do pozycji…” (the picker) and „Oznacz jako jednorazowy”; a pinned piece is one state line
// with „Odepnij” (CZ2), a one-off one a state line with „Zdejmij” (CZ3). An action saves at once, as it did in the „…”
// menu this replaces, and the panel closes when it has finished. The picker comes back here with `?otworz=` naming
// the part, so that part is open again (AC18). A piece that is not in the budget has no BUDŻET part.
//
// „Edytuj” opens edit mode in place (frames CZ4–CZ6, step 3.1): the address carries `?edycja=czesci`, and while it
// does the same card is `CzesciEditor` (`czesci-editor.tsx`), with no „Edytuj” link.
//
// Nothing here decides what may be written: the loader says which pieces qualify, the database's guard
// decides, and a refusal is shown in the panel.

const SECTION_LABEL = "t-label text-ink-muted uppercase";

/** The row's id in its group, and `otworz`'s value for it: the part's category, `reszta` for the remainder. */
const keyOf = (part: SplitPartView) => (part.remainder ? OPEN_REMAINDER : part.categoryId);

/** The usage events' `part`: the remainder or an extra part, the literal word `category` and never the category itself. */
const usagePart = (part: SplitPartView): "remainder" | "category" => (part.remainder ? "remainder" : "category");

/** What the editor opens on, given while the address asks for edit mode. */
export interface CzesciEditing {
  data: CzesciEditorData;
  /** The transaction as stored. */
  origin: EditorOrigin;
  currency: string;
}

export function CzesciCard({
  transactionId,
  split,
  budget,
  usageContext,
  backHref,
  editHref,
  editing = null,
}: {
  transactionId: string;
  split: SplitSummaryView;
  /** The pieces' pins, flags and eligibility; `null` when nothing qualifies or carries a mark. */
  budget: BudgetSectionView | null;
  /** §2 „Transaction context" of the row, for the usage events. */
  usageContext: Record<string, string | boolean>;
  backHref: string;
  /** Where „Edytuj” goes: this screen in edit mode (`?edycja=czesci`). */
  editHref: string;
  /** Not `null` while the address asks for edit mode: the card is then the editor. */
  editing?: CzesciEditing | null;
}) {
  const opened = detailsOpenPart(useSearchParams().get("otworz"));
  if (editing !== null) {
    return (
      <CzesciEditor
        transactionId={transactionId}
        label="Części"
        origin={editing.origin}
        currency={editing.currency}
        editor={editing.data}
        usageContext={usageContext}
        backHref={backHref}
      />
    );
  }
  return (
    <section aria-label="Części" data-split-card className="flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <h2 className={SECTION_LABEL}>Części</h2>
        <Button
          variant="text"
          href={editHref}
          data-track="detail-split"
          usage={{ name: "detail_action", props: { action: "split_open", ...usageContext } }}
          data-split-edit
          className="py-1"
        >
          Edytuj
        </Button>
      </div>
      <Card>
        <ExpandGroup defaultOpenId={opened}>
          {split.parts.map((part) => {
            const piece = budget?.pieces.find((entry) => entry.part === (part.remainder ? null : part.categoryId)) ?? null;
            const face = <PartFace part={part} piece={piece} year={budget?.year ?? null} />;
            return (
              <ExpandItem
                key={keyOf(part)}
                id={keyOf(part)}
                indent={false}
                data-split-part={part.remainder ? "remainder" : "part"}
                className="mx-(--space-14) border-t border-line first:border-t-0"
                head={({ open, triggerProps }) => (
                  <button
                    {...triggerProps}
                    onClick={() => {
                      // Usage: a part's panel expanded (the tap that opens it, not the one that closes it).
                      if (!open) trackAction("detail_action", { action: "part_open", part: usagePart(part), ...usageContext });
                      triggerProps.onClick();
                    }}
                    data-split-part-trigger className={`${LINE_BASE} flex w-full items-start gap-(--space-12) py-(--space-12) text-left focus-ring`}
                  >
                    <PressedLayer />
                    {face}
                    <ExpandChevron className="mt-(--space-2) text-ink-faint" />
                  </button>
                )}
              >
                <div data-split-part-panel className="mb-(--space-12) flex flex-col gap-(--space-8) rounded-control bg-canvas px-(--space-14) py-(--space-12)">
                  <PartCommentPanel transactionId={transactionId} part={part.remainder ? null : part.categoryId} comment={part.comment} usageContext={usageContext} />
                  {piece !== null && budget !== null && (
                    <BudgetPanel transactionId={transactionId} piece={piece} budget={budget} usageContext={usageContext} backHref={backHref} />
                  )}
                </div>
              </ExpandItem>
            );
          })}
          <div className="flex items-start gap-(--space-8) border-t border-line px-(--space-14) py-(--space-10)">
            <SplitIcon className="mt-px shrink-0 text-ink-muted" />
            <span data-split-source className="t-caption text-ink-muted">
              {split.source}
            </span>
          </div>
        </ExpandGroup>
      </Card>
    </section>
  );
}

/** What a row says: the category badge and its markers on the left, the amount (and „reszta”) on the right. */
function PartFace({ part, piece, year }: { part: SplitPartView; piece: PieceView | null; year: number | null }) {
  const pin = piece?.pin ?? null;
  const line = part.comment === null ? null : firstLine(part.comment.body);
  return (
    <>
      <span className="flex min-w-0 flex-1 flex-col items-start gap-(--space-6)">
        <span data-part-badge className={`t-small max-w-full rounded-card px-(--space-12) py-(--space-6) font-semibold break-words ${tintClasses(part.colorGroup)}`}>
          {part.name}
        </span>
        {pin !== null && (
          <span data-part-pin className="t-small flex max-w-full min-w-0 items-center gap-(--space-6) font-semibold text-accent">
            <PinIcon size={13} className="shrink-0" />
            <span className="min-w-0 break-words">
              {pin.itemName}
              {year !== null && pin.planYear !== year ? ` · plan ${pin.planYear}` : ""}
            </span>
          </span>
        )}
        {piece?.flagged === true && (
          <span data-part-one-off className="t-small flex items-center gap-(--space-6) font-semibold text-warning-ink">
            <ZapIcon size={13} className="shrink-0" />
            jednorazowy
          </span>
        )}
        {line !== null && (
          <span data-part-comment className="t-small flex max-w-full min-w-0 items-center gap-(--space-6) text-ink-muted">
            <CommentIcon />
            {/* „…” whenever the comment goes on past the line shown, a further line included (§4.1); the
                CSS cut covers a first line that is itself too long. */}
            <span className="min-w-0 truncate">{part.comment !== null && part.comment.body.length > line.length ? `${line}…` : line}</span>
          </span>
        )}
      </span>
      <span className="flex shrink-0 flex-col items-end">
        <span data-part-amount className="t-body font-bold whitespace-nowrap text-ink">
          {part.amount}
        </span>
        {part.remainder && (
          <span data-part-remainder className="t-caption text-ink-muted">
            reszta
          </span>
        )}
      </span>
    </>
  );
}

/**
 * The KOMENTARZ CZĘŚCI part of a part's panel (§4.1, AC7–AC13, AC79). At rest the line is the control; a tap turns it
 * into the editor. The editor is dropped, with its text, when the panel opens again: a panel is closed by a tap on
 * another part or outside the card, and the unsaved text goes with it (AC13).
 */
function PartCommentPanel({
  transactionId,
  part,
  comment,
  usageContext,
}: {
  transactionId: string;
  part: string | null;
  comment: CommentView | null;
  usageContext: Record<string, string | boolean>;
}) {
  const item = useExpandItem();
  const [editing, setEditing] = useState(false);
  const [wasOpen, setWasOpen] = useState(item.open);
  if (item.open !== wasOpen) {
    setWasOpen(item.open);
    if (item.open) setEditing(false);
  }
  // Focus goes back to the line when the field closes; nothing is focused on first render.
  const line = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  useEffect(() => {
    if (!editing && wasEditing.current && item.open) line.current?.focus({ preventScroll: true });
    wasEditing.current = editing;
  }, [editing, item.open]);

  return (
    <section aria-label="Komentarz części" data-part-comment-section className="flex flex-col gap-(--space-4)">
      <h3 className={SECTION_LABEL}>Komentarz części</h3>
      {editing ? (
        <PartCommentEditor transactionId={transactionId} part={part} comment={comment} open={item.open} usageContext={usageContext} onDone={() => setEditing(false)} />
      ) : (
        <button
          ref={line}
          type="button"
          data-part-comment-card
          onClick={() => {
            setEditing(true);
            trackAction("detail_action", { action: "part_comment_edit", part: part === null ? "remainder" : "category", ...usageContext });
          }}
          className={`press flex w-full flex-col rounded-control py-(--space-4) text-left focus-ring ${comment === null ? "" : "gap-[3px]"}`}
        >
          {comment === null ? (
            <span data-part-comment-empty className="t-small flex items-center gap-2 text-ink-muted">
              <PencilIcon />
              Dodaj komentarz do tej części
            </span>
          ) : (
            <>
              <span data-part-comment-body className="t-body copyable block break-words whitespace-pre-wrap text-ink">
                {comment.body}
              </span>
              <span data-part-comment-author className="t-meta block w-full text-right text-ink-muted">
                {comment.author} · {comment.stamp}
              </span>
            </>
          )}
        </button>
      )}
    </section>
  );
}

/**
 * The in-place editor of a part comment, the whole comment's (`comment-card.tsx`) at 500 characters. Over the limit
 * Zapisz is off and nothing is sent (AC11). A save of empty text deletes the comment (AC10). A refusal because the
 * comment changed (AC12) keeps the typed text and shows the refusal; the server action has the screen draw the stored
 * comment, so Anuluj and opening again shows it with its version.
 */
function PartCommentEditor({
  transactionId,
  part,
  comment,
  open,
  usageContext,
  onDone,
}: {
  transactionId: string;
  part: string | null;
  comment: CommentView | null;
  /** Whether the panel holding the editor is open: a closed panel keeps the editor mounted, but the edit is over. */
  open: boolean;
  usageContext: Record<string, string | boolean>;
  onDone: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(comment?.body ?? "");
  const [expectedUpdatedAt] = useState(comment?.updatedAt ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useUsageError(error);
  const { length, tooLong } = checkPartComment(text);

  // Usage: `flow_ended` `part_comment` from the details card, once per edit, as the whole comment's (#229): saved,
  // deleted (empty text) or abandoned (Anuluj, the panel closing, leaving the screen). The unmount that follows a
  // save finds it already ended.
  const visit = useRef({ start: 0, ended: false, generation: 0 });
  function endFlow(outcome: "saved" | "deleted" | "abandoned", context = actionContext()) {
    const state = visit.current;
    if (state.ended) return;
    state.ended = true;
    trackAction(
      "flow_ended",
      { flow: "part_comment", from: "details", outcome, duration_ms: elapsed(state.start), part: part === null ? "remainder" : "category", ...usageContext },
      context,
    );
  }
  useEffect(() => {
    const state = visit.current;
    state.start = performance.now();
    const generation = ++state.generation;
    return () => queueMicrotask(() => { if (state.generation === generation) endFlow("abandoned"); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // The panel closed under an open field (a tap on another part or outside the card): the draft is as good as gone.
  useEffect(() => {
    if (!open) endFlow("abandoned");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // The field opens focused with the caret after the text and is scrolled into view; the keyboard rises after
  // the focus, so the scroll is done again on every resize of the visual viewport while the field is open.
  useEffect(() => {
    const element = field.current;
    if (element) {
      element.focus({ preventScroll: true });
      element.setSelectionRange(element.value.length, element.value.length);
    }
    const fit = () => box.current?.scrollIntoView({ block: "nearest" });
    fit();
    const viewport = window.visualViewport;
    viewport?.addEventListener("resize", fit);
    return () => viewport?.removeEventListener("resize", fit);
  }, []);

  async function save() {
    // Nothing is sent over the limit; the counter is already red and „Zapisz” is off.
    if (busy || tooLong) return;
    const context = actionContext();
    setBusy(true);
    setError(null);
    const outcome = await savePartCommentText(transactionId, part, text, expectedUpdatedAt);
    if (outcome.ok) {
      // Empty text deleted the comment; a non-empty text that left none was appended to the whole comment (AC79).
      endFlow(commentLength(text) === 0 ? "deleted" : "saved", context);
      onDone();
      return;
    }
    setBusy(false);
    setError(outcome.error);
  }

  return (
    <div ref={box} data-part-comment-editor className="flex scroll-mb-[calc(var(--spacing-tab-bar)+env(safe-area-inset-bottom)+16px)] flex-col gap-2">
      <div className={`flex flex-col gap-2 rounded-control border bg-surface px-(--space-14) py-3 ${tooLong ? "border-warning-ink" : "border-accent"}`}>
        {/* 16 px: Safari on iPhone zooms into any smaller field (the whole comment's field is the same). */}
        <textarea
          ref={field}
          data-part-comment-field
          aria-label="Komentarz części"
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
          data-part-comment-counter
          aria-hidden="true"
          className={`t-meta text-right ${tooLong ? "font-semibold text-warning-ink" : "text-ink-muted"}`}
        >
          {length}/{PART_COMMENT_MAX}
        </div>
      </div>
      {error !== null && (
        <p role="alert" className="t-caption rounded-control bg-warning-bg px-3 py-2 font-semibold text-warning-ink">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2.5">
        <Button variant="secondary" size="small" data-part-comment-cancel disabled={busy} onClick={onDone}>
          Anuluj
        </Button>
        <Button size="small" data-part-comment-save disabled={busy || tooLong} onClick={() => void save()}>
          Zapisz
        </Button>
      </div>
    </div>
  );
}

/**
 * The BUDŻET {rok} part of a part's panel (Expand/README, the CZĘŚCI deviation: a `canvas` ground, a `t-label`,
 * the actions indented 18 px). A pinned piece is one state line with „Odepnij” inline (CZ2, AC15), a one-off one a state
 * line with „Zdejmij” inline and no picker (CZ3, AC16); a piece that carries neither offers the picker and the flag
 * as two Expand action lines when it qualifies (AC14).
 * A write that may fail leaves the panel open with its refusal; one that succeeded closes it (AC17).
 */
function BudgetPanel({
  transactionId,
  piece,
  budget,
  usageContext,
  backHref,
}: {
  transactionId: string;
  piece: PieceView;
  budget: BudgetSectionView;
  usageContext: Record<string, string | boolean>;
  backHref: string;
}) {
  const write = useWrite();
  const item = useExpandItem();
  const input = { transactionId, part: piece.part };
  const which = piece.part === null ? "remainder" : "part";

  const run = (save: () => Promise<PinOutcome>, after: () => void) =>
    void write.run(save).then((ok) => {
      if (ok) {
        after();
        item.close();
      }
    });
  const unpin = () => {
    const context = actionContext();
    run(() => unpinPiece(input), () => trackAction("budget_unpinned", { piece: which, ...usageContext }, context));
  };
  const unflag = () => {
    const context = actionContext();
    run(() => unflagPiece(input), () => trackAction("budget_one_off_flagged", { mode: "single", on: false, ...usageContext }, context));
  };
  const flag = () => {
    const context = actionContext();
    run(() => flagPiece(input), () => trackAction("budget_one_off_flagged", { mode: "single", on: true, ...usageContext }, context));
  };

  return (
    <section aria-label={`Budżet ${budget.year}`} data-part-budget className="flex flex-col">
      <h3 className={SECTION_LABEL}>Budżet {budget.year}</h3>
      {piece.pin !== null ? (
        // CZ2: one state line, „Odepnij” inline on the right; nothing else.
        <div data-budget-pin-state className="flex items-center gap-(--space-12) py-(--space-4)">
          <PinIcon size={16} className="shrink-0 text-ink" />
          <span className="t-body min-w-0 flex-1 font-semibold break-words text-ink">{pinnedTitle(piece.pin, budget.year)}</span>
          <Button variant="text" data-budget-unpin disabled={write.busy} onClick={unpin} className="py-1">
            Odepnij
          </Button>
        </div>
      ) : piece.flagged ? (
        // CZ3: one state line over its caption, „Zdejmij” inline on the right; no „Przypnij do pozycji…”.
        <div data-budget-one-off-state className="flex items-center gap-(--space-12) py-(--space-4)">
          <ZapIcon size={16} className="shrink-0 text-ink" />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="t-body font-semibold text-ink">Oznaczona jako jednorazowa</span>
            <span className="t-caption text-ink-muted">{oneOffSubline(piece)}</span>
          </span>
          <Button variant="text" data-budget-unflag disabled={write.busy} onClick={unflag} className="py-1">
            Zdejmij
          </Button>
        </div>
      ) : (
        piece.qualifies && (
          <div className="flex flex-col pl-[18px]">
            <Link href={pickerHref(transactionId, piece.part, backHref)} prefetch={false} data-budget-pin className={EXPAND_ACTION_CLASS}>
              <PinIcon size={16} className="shrink-0" />
              Przypnij do pozycji…
            </Link>
            <ExpandAction
              icon={<ZapIcon size={16} className="shrink-0" />}
              closes={false}
              data-budget-flag
              disabled={write.busy || !budget.hasPlan}
              note={budget.hasPlan ? undefined : noPlanMessage(budget.year)}
              onClick={flag}
            >
              Oznacz jako jednorazowy
            </ExpandAction>
          </div>
        )
      )}
      {write.error !== null && (
        <p role="alert" className="t-caption mt-(--space-8) rounded-control bg-warning-bg px-3 py-2 font-semibold text-warning-ink">
          {write.error}
        </p>
      )}
    </section>
  );
}

// Lucide „message-square”, as the transaction list draws a comment's first line.
function CommentIcon() {
  return (
    <svg width={13} height={13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" className="shrink-0" aria-hidden="true">
      <IconGeometry name="message-square" />
    </svg>
  );
}

// Lucide „split”, as the frames draw the source line of a split (P6) and the unsplit card's entry row.
export function SplitIcon({ size = 13, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={size <= 13 ? 2.5 : 2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <IconGeometry name="split" />
    </svg>
  );
}

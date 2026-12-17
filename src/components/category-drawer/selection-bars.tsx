"use client";

import type { ReactNode } from "react";
import { trackAction } from "@/lib/usage/actions";
import { countBucket } from "@shared/usage/buckets.ts";
import { MAX_BULK_IDS, overBulkLimit } from "@shared/transactions/bulk-limit.ts";
import { Button } from "@/components/standard/button";

// The two bars of selection mode (spec §4.5, frame 08), drawn over the screen and not in it, so that
// entering the mode moves nothing under the finger that is still holding the row:
//   - the top one, "Anuluj · Zaznaczono N · Wszystkie bez kategorii" ("Zaznacz wszystkie" while a
//     search or a filter is on, package 6 AC9), in place of the page header;
//   - the bottom one, "Przypisz · N" (package 6 AC8), "Oznacz jako przelew własny", "Edytuj" (only when
//     exactly one cash row is selected) and "Odznacz wszystko", in place of the tab bar (a tab is a way out of the screen, and selection mode has
//     its own: Anuluj).
// Both are drawn by the provider (`provider.tsx`), which owns the selection; they only draw it.
// The top one is pinned directly under the app's top band (`--top-band`, `components/top-band.tsx`;
// owner, 2026-10-28), opaque, rather than over the status bar itself.

export function SelectionTopBar({
  count,
  busy,
  error,
  narrowed,
  onCancel,
  onSelectAll,
}: {
  count: number;
  /** True while "Wszystkie bez kategorii" is asking the server which rows those are. */
  busy: boolean;
  /** What to say when an action of the bars failed, or `null`. */
  error: string | null;
  /** A search or a filter is on: the button selects every row it matches (AC9). */
  narrowed: boolean;
  onCancel: () => void;
  onSelectAll: () => void;
}) {
  return (
    <div data-selection-bar="" className="fixed inset-x-0 top-[var(--top-band)] z-[45] mx-auto w-full max-w-[390px] border-b border-line bg-surface">
      <div className="flex items-center justify-between gap-3 px-4">
        <button
          type="button"
          data-track="selection-cancel"
          onClick={onCancel}
          className={`press-text t-body -ml-1 shrink-0 px-1 py-3 font-semibold text-ink-muted focus-ring`}
        >
          Anuluj
        </button>
        {/* More than one bulk action takes (#213): the count turns warning ink; the reason is the bottom bar's
            note, beside the actions it switches off (/pm-cpo), so this bar keeps its height. */}
        <span
          role="status"
          className={`t-body min-w-0 truncate font-bold ${overBulkLimit(count) ? "text-warning-ink" : "text-ink"}`}
        >
          Zaznaczono {count}
        </span>
        <Button variant="text" onClick={onSelectAll} disabled={busy} className="-mr-1 px-1 py-3">
          {narrowed ? "Zaznacz wszystkie" : "Wszystkie bez kategorii"}
        </Button>
      </div>
      {error !== null && (
        <p
          role="alert"
          className="t-caption bg-warning-bg px-4 py-2 font-semibold text-warning-ink"
        >
          {error}
        </p>
      )}
    </div>
  );
}

export function SelectionBottomBar({
  count,
  busy,
  onAssign,
  onOwnTransfer,
  onClear,
  onEdit,
}: {
  count: number;
  /** True while one of the actions is on its way: nothing else is offered meanwhile. */
  busy: boolean;
  onAssign: () => void;
  onOwnTransfer: () => void;
  onClear: () => void;
  /** "Edytuj" (§4.3): given exactly when one cash row is selected, and opens the cash sheet on it.
   * Not given, the button is not drawn. */
  onEdit?: () => void;
}) {
  const none = count === 0;
  // Past the limit nothing is sent (#213); "Odznacz wszystko" stays, it is the way back under it.
  const tooMany = overBulkLimit(count);
  return (
    <div
      data-selection-actions=""
      role="toolbar"
      aria-label="Działania na zaznaczonych"
      className="fixed inset-x-0 bottom-0 z-[45] mx-auto w-full max-w-[390px] border-t border-line bg-surface px-3 pt-2.5 pb-[max(10px,env(safe-area-inset-bottom))]"
    >
      {tooMany && (
        <p data-bulk-limit-note className="t-caption mb-2 truncate text-center font-semibold text-warning-ink">
          Naraz najwyżej {MAX_BULK_IDS} — zawęź filtr
        </p>
      )}
      <div className="flex gap-2">
        <BarButton track="selection-category" primary disabled={none || tooMany || busy} onClick={onAssign}>
          Przypisz · {count}
        </BarButton>
        <BarButton track="selection-own" disabled={none || tooMany || busy} onClick={onOwnTransfer}>
          Oznacz jako przelew własny
        </BarButton>
      </div>
      {onEdit !== undefined && (
        <div className="mt-2 flex">
          <BarButton track="selection-edit" disabled={busy} onClick={onEdit}>
            Edytuj
          </BarButton>
        </div>
      )}
      <button
        type="button"
        onClick={() => {
          // #229: how many rows were selected when the member started over.
          trackAction("selection_cleared", { selected: countBucket(count) });
          onClear();
        }}
        disabled={none || busy}
        className={`press-text t-small mt-0.5 w-full py-2.5 text-center font-semibold text-ink-muted disabled:opacity-(--opacity-disabled) focus-ring`}
      >
        Odznacz wszystko
      </button>
    </div>
  );
}

function BarButton({
  track,
  primary = false,
  disabled,
  onClick,
  children,
}: {
  track: string;
  primary?: boolean;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      variant={primary ? "primary" : "outline"}
      disabled={disabled}
      data-track={track}
      onClick={onClick}
      className="flex-1 px-2 text-center"
    >
      {children}
    </Button>
  );
}

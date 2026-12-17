"use client";

import { trackAction } from "@/lib/usage/actions";
import { useEffect, useState, type ReactNode } from "react";
import { bulkToggle, overwriteWarning } from "@shared/categorise/bulk.ts";
import { shortDateLabel } from "@shared/calendar.ts";
import { transactionCount } from "@shared/plural.ts";
import { ACCOUNT_STRIP } from "@/components/account-strip";
import { PairedWithLine } from "@/components/paired-with";
import { ExpandGroup, ExpandItem } from "@/components/standard/expand";
import type { BulkBudgetData, BulkPreview } from "@/lib/budget/bulk-preview";
import type { PickerItem } from "@/lib/budget/pin-outcome";
import type { BulkDrawerData } from "@/lib/transakcje/bulk-drawer";
import type { PickerChoices } from "@/lib/transakcje/category-choices";
import type { RowView } from "@/lib/transakcje/view";
import { BudgetBulkScreen, ModeSegment, type BudgetLoad, type DrawerMode } from "./bulk-budget";
import { tintClasses } from "./colours";
import { ReservedRoom, screenIsQuiet } from "./room";
import { CategorySheet, type SheetLoad } from "./sheet";

// The category drawer of a selection (spec §4.5, frame 09): the sheet (`sheet.tsx`) with the list
// of the count of selected rows (their list collapsed), the warning when some of them have one, and the
// "Zapamiętaj {m} sprzedawców" toggle, off by default.
//
// It opens at once with the number of rows the selection holds and the categories, which come with
// the screen (`choices`, #119), and fetches what depends on the selection from
// `POST /transakcje/zbiorcza`: the rows (the selection can hold rows the screen never paged in), how
// many already have a category, and how many merchants they come from. Until those arrive, the room
// of the warning and „Pokaż zaznaczone", and the toggle's, is held empty, and a pick is held
// (`sheet.tsx`); they fade in when they arrive, and the room of one that arrives hidden is given back
// on a quiet screen (`room.tsx`). The words are `_shared/categorise/bulk.ts`'s. It
// decides nothing about what a pick writes: it says which category and whether the toggle is on, and
// the server's rules do the rest (`performBulkPick`, `planPick`).

// E3 (spec §4.5, §4.10, frame B8 `JMU9P`): the drawer has three modes, Kategoria · Pozycja ·
// Jednorazowe, switched by a segment under the back link. Kategoria is the category drawer below,
// unchanged; the other two are `bulk-budget.tsx`, whose data (`POST /transakcje/zbiorcza/budzet`) is
// read the first time one of them is opened and kept while the drawer is open.
/** The ids a 404 of the drawer's reads names as no longer visible (`goneAmong`); none for any other
 * answer. They are dropped from the selection by the caller, and the read repeats for the rest (F24). */
async function goneIn(response: Response): Promise<string[]> {
  if (response.status !== 404) return [];
  const body = (await response.json().catch(() => null)) as { gone?: unknown } | null;
  return Array.isArray(body?.gone) ? body.gone.filter((id): id is string => typeof id === "string") : [];
}

export function BulkDrawer({
  ids,
  query,
  months,
  choices,
  onPick,
  onPin,
  onFlag,
  onGone,
  onClose,
}: {
  ids: readonly string[];
  query: string;
  months: readonly string[] | null;
  choices: PickerChoices;
  onPick: Parameters<typeof BulkCategoryDrawer>[0]["onPick"];
  /** Saves a bulk pin: `null` when it was saved (the drawer is then closed by the caller), the words
   * to show when it was not. */
  onPin: (
    ids: readonly string[],
    item: PickerItem,
    preview: BulkPreview,
    data: BulkBudgetData,
    context: Record<string, unknown>,
  ) => Promise<string | null>;
  onFlag: (ids: readonly string[], preview: BulkPreview, context: Record<string, unknown>) => Promise<string | null>;
  /** Rows of the selection that are no longer visible: the caller drops them from the selection (and
   * closes it when none is left). Must keep its identity: a change of it repeats the reads. */
  onGone: (gone: readonly string[]) => void;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<DrawerMode>("category");
  // Asked for once a budget mode is first opened; `null` while on its way.
  const [asked, setAsked] = useState(false);
  const [result, setResult] = useState<BudgetLoad | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!asked) return;
    const controller = new AbortController();
    fetch("/transakcje/zbiorcza/budzet", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids }),
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) {
          const gone = await goneIn(response);
          if (gone.length > 0) {
            // Dropping rows changes `ids`, which repeats this read for the rest.
            if (!controller.signal.aborted) onGone(gone);
            return null;
          }
          throw new Error(`bulk budget request answered ${response.status}`);
        }
        return (await response.json()) as BulkBudgetData;
      })
      .then((data) => {
        if (data !== null) setResult({ kind: "ready", data });
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult({ kind: "failed" });
      });
    return () => controller.abort();
  }, [asked, ids, attempt, onGone]);

  function choose(next: DrawerMode) {
    setMode(next);
    if (next !== "category") setAsked(true);
  }
  const segment = <ModeSegment mode={mode} onMode={choose} />;

  if (mode === "category") {
    return (
      <BulkCategoryDrawer ids={ids} query={query} months={months} choices={choices} segment={segment} onPick={onPick} onGone={onGone} onClose={onClose} />
    );
  }
  return (
    <BudgetBulkScreen
      mode={mode}
      ids={ids}
      load={result ?? { kind: "loading" }}
      segment={segment}
      onRetry={() => {
        setResult(null);
        setAttempt((held) => held + 1);
      }}
      onPin={(item, preview, data, context) => onPin(ids, item, preview, data, context)}
      onFlag={(preview, context) => onFlag(ids, preview, context)}
      onClose={onClose}
    />
  );
}

/** `quiet`: no finger was on the screen as the data arrived, nor in the 300 ms before — the room of a
 * part that arrived hidden may then be given back (`room.tsx`). */
type Load = { kind: "loading" } | { kind: "ready"; data: BulkDrawerData; quiet: boolean } | { kind: "failed" };

export function BulkCategoryDrawer({
  ids,
  query,
  months,
  choices,
  segment,
  onPick,
  onGone,
  onClose,
}: {
  /** The selected transactions, as they were when the drawer was opened. */
  ids: readonly string[];
  /** The list's address: it names the month the rows are read from. */
  query: string;
  /** The months the selected rows are in, when the screen's address does not name them (Home);
   * `null` for Transakcje, where the address names the one month. */
  months: readonly string[] | null;
  /** The categories and the eight, as the screen's render read them. */
  choices: PickerChoices;
  /** The drawer's mode segment (E3), drawn first in the summary. */
  segment?: ReactNode;
  /** Saves the pick: `null` when it was saved, the words to show when it was not. */
  onPick: (
    ids: readonly string[],
    category: { id: string; name: string },
    remember: boolean,
    context: Record<string, unknown>,
  ) => Promise<string | null>;
  /** Rows of the selection that are no longer visible (see `BulkDrawer`). */
  onGone: (gone: readonly string[]) => void;
  onClose: () => void;
}) {
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/transakcje/zbiorcza?${query}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(months === null ? { ids } : { ids, months }),
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) {
          const gone = await goneIn(response);
          if (gone.length > 0) {
            // Dropping rows changes `ids`, which repeats this read for the rest.
            if (!controller.signal.aborted) onGone(gone);
            return null;
          }
          throw new Error(`bulk drawer request answered ${response.status}`);
        }
        return (await response.json()) as BulkDrawerData;
      })
      .then((data) => {
        if (data !== null) setLoad({ kind: "ready", data, quiet: screenIsQuiet() });
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoad({ kind: "failed" });
      });
    return () => controller.abort();
  }, [ids, query, months, attempt, onGone]);

  function retry() {
    setLoad({ kind: "loading" });
    setAttempt((held) => held + 1);
  }

  const data = load.kind === "ready" ? load.data : null;
  const total = data?.rows.length ?? ids.length;
  const warning = data === null ? null : overwriteWarning(data.categorisedCount, total);

  // The selection has no one category to tick.
  const sheetChoices = { ...choices, currentCategoryId: null };
  let sheetLoad: SheetLoad;
  if (data !== null) {
    const toggle = bulkToggle(data.merchantCount, total);
    sheetLoad = {
      kind: "ready",
      choices: sheetChoices,
      toggle: toggle.visible
        ? { label: toggle.label, subline: toggle.subline, defaultOn: toggle.defaultOn }
        : null,
    };
  } else if (load.kind === "failed") {
    sheetLoad = { kind: "failed" };
  } else {
    sheetLoad = { kind: "partial", choices: sheetChoices };
  }

  // The rooms are measured with the longest words they can hold for this many rows: every row
  // categorised, and as many merchants as rows. Nothing of them is shown.
  const toggleRoom = bulkToggle(ids.length, ids.length);
  const warningRoom = overwriteWarning(ids.length, ids.length);
  // A part that arrived hidden gives its room back only on a quiet screen (`room.tsx`).
  const quiet = load.kind === "ready" && load.quiet;

  return (
    <CategorySheet
      usageSheet="bulk"
      title="Kategoria zaznaczonych"
      summary={
        <section aria-label="Zaznaczone transakcje" className="flex flex-col gap-2">
          {segment !== undefined && <div className="mb-1.5">{segment}</div>}
          <h2 className="t-field font-bold text-ink">{transactionCount(total)}</h2>
          {/* What depends on the selection, each in a room held from the first paint (#119) and filled,
              fading in, when it arrives; a part that arrives hidden gives its room back on a quiet
              screen, the section's gap above it with it. */}
          {warningRoom !== null && (
            <ReservedRoom
              collapse={data !== null && warning === null && quiet}
              collapsedClass="-mt-2"
              holder={
                <span
                  className="room-text t-caption block rounded-control px-3 py-2 font-semibold"
                  data-room={warningRoom}
                />
              }
            >
              {warning !== null && (
                <p className="t-caption rounded-control bg-warning-bg px-3 py-2 font-semibold text-warning-ink">
                  {warning}
                </p>
              )}
            </ReservedRoom>
          )}
          <ReservedRoom
            collapse={data !== null && data.rows.length === 0 && quiet}
            collapsedClass="-mt-2"
            holder={<span className="room-text t-small block w-fit py-1 font-semibold" data-room="Pokaż zaznaczone" />}
          >
            {data !== null && data.rows.length > 0 && (
              // Collapsed: the screen's room is for the categories, the rows are one tap away.
              <ExpandGroup>
                <ExpandItem
                  indent={false}
                  head={({ triggerProps }) => (
                    <button
                      {...triggerProps}
                      className="press-text t-small block w-fit py-1 font-semibold text-accent focus-ring"
                    >
                      Pokaż zaznaczone
                    </button>
                  )}
                >
                  <SelectedRows rows={data.rows} />
                </ExpandItem>
              </ExpandGroup>
            )}
          </ReservedRoom>
        </section>
      }
      load={sheetLoad}
      toggleRoom={toggleRoom.visible ? { label: toggleRoom.label, subline: toggleRoom.subline } : null}
      roomCollapses={quiet}
      onRetry={retry}
      onChoose={async (category, remember, context) => {
        const failure = await onPick(ids, { id: category.id, name: category.name }, remember, context);
        if (failure === null) for (const row of data?.rows ?? []) {
          if (row.split === null && row.categoryName !== null && row.categoryName !== category.name && row.categorySource != null) {
            trackAction("category_changed", { previous_source: row.categorySource, via: "bulk" }, context);
          }
        }
        return failure;
      }}
      onClose={onClose}
    />
  );
}

// The selected rows, with the account strip and the category each has now (frame 09). A list that
// can run to hundreds of rows scrolls inside its own box, so the sheet below it stays where the
// thumb expects it.
function SelectedRows({ rows }: { rows: readonly RowView[] }) {
  return (
    <ul className="-m-1 flex max-h-[19dvh] flex-col gap-1.5 overflow-y-auto p-1">
      {rows.map((row) => (
        <li
          key={row.id}
          className={`flex items-start justify-between gap-2.5 rounded-segment border-l-[3px] bg-surface py-1.5 pr-2.5 pl-2 ${ACCOUNT_STRIP[row.accountColour]}`}
        >
          <div className="flex min-w-0 flex-col gap-[3px]">
            <span className="t-small truncate font-semibold">{row.title}</span>
            <PairedWithLine name={row.pairedWith} className="t-meta" />
            <div className="t-meta flex items-center gap-1.5 text-ink-muted">
              {row.split !== null ? (
                // A split row is skipped by the pick: its largest part, and how many more.
                <>
                  <span
                    className={`max-w-[60%] shrink-0 truncate rounded-full px-[7px] py-px font-semibold ${tintClasses(row.split.parts[0]!.colorGroup)}`}
                  >
                    {row.split.parts[0]!.categoryName}
                  </span>
                  {row.split.parts.length > 1 && (
                    <span className="shrink-0 font-bold">+{row.split.parts.length - 1}</span>
                  )}
                </>
              ) : row.categoryName !== null && row.colorGroup !== null ? (
                <span
                  className={`max-w-[60%] shrink-0 truncate rounded-full px-[7px] py-px font-semibold ${tintClasses(row.colorGroup)}`}
                >
                  {row.categoryName}
                </span>
              ) : (
                <span className="shrink-0 font-semibold text-accent">Bez kategorii</span>
              )}
              <span className="truncate">{shortDateLabel(row.resolvedDate)}</span>
            </div>
          </div>
          <span className="t-small shrink-0 font-bold whitespace-nowrap">{row.amount}</span>
        </li>
      ))}
    </ul>
  );
}

"use client";

import { actionContext, elapsed, trackAction, useSelectionUsage, useUsageError } from "@/lib/usage/actions";
import { rowContext } from "@/lib/usage/transaction";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useNavigate } from "@/components/navigation-provider";
import { createPortal } from "react-dom";
import { bulkPickToast, ownTransferToast, withSplitSkipped } from "@shared/categorise/bulk.ts";
import { withMerchantOthers } from "@shared/categorise/others.ts";
import type { PriorState } from "@shared/categorise/memory.ts";
import { overBulkLimit } from "@shared/transactions/bulk-limit.ts";
import { isUncategorised } from "@shared/transactions/filter.ts";
import {
  markOwnTransfer,
  pickCategory,
  pickCategoryBulk,
  markSeen as markSeenOnServer,
  undoPick,
  undoSeen as undoSeenOnServer,
} from "@/app/(app)/transakcje/actions";
import type { MarkSeenOutcome } from "@/lib/seen/swipe";
import { flagBulk, pinBulk } from "@/app/(app)/transakcje/budget-actions";
import { bulkToast, type BulkBudgetData, type BulkPreview } from "@/lib/budget/bulk-preview";
import { PIN_SAVE_FAILED, type BulkPinOutcome, type PickerItem } from "@/lib/budget/pin-outcome";
import { countBucket } from "@shared/usage/buckets.ts";
import {
  SAVE_FAILED,
  type PickOutcome,
  type RowPatch,
  type UndoOutcome,
} from "@/lib/transakcje/outcome";
import { rememberPlace } from "@/lib/place-memory";
import type { PickerChoices } from "@/lib/transakcje/category-choices";
import { withSplit } from "@/lib/transakcje/split-view";
import type { RowView, ServerRowState } from "@/lib/transakcje/view";
import type { CommentView } from "@/lib/comments/view";
import { CommentDrawer } from "@/components/comment-drawer/comment-drawer";
import { UnlockSheet } from "@/components/month-lock/unlock-sheet";
import { BulkDrawer } from "./bulk-drawer";
import { CategoryDrawer } from "./drawer";
import { SelectionBottomBar, SelectionTopBar } from "./selection-bars";
import { Toast } from "@/components/standard/toast";

// Everything around the category drawers that outlives them (spec §4.4, §4.5): which row the
// drawer is open on, the selection of selection mode and the bulk drawer over it, the toast that
// follows a pick with its Cofnij, and how the rows the picks changed are drawn until the server's
// own copy catches up.
//
// The transaction list keeps its rows in client state (`transaction-list.tsx`), so a pick's
// `refresh()` does not redraw them; the patch each pick and undo returns is kept here, by
// transaction id, and a row is drawn through `apply`. The patches are forgotten when `query`
// changes — the list's address, the same key that starts the list over with fresh rows from the
// server, which by then include the pick. The selection is forgotten with them: a selection is of
// the rows of one address.
//
// The picks and the undo are here, not in the drawers, so that closing a drawer (or a slow
// network) cannot lose the toast of a pick that is still on its way.
//
// The selection is a set of ids, not of rows: it can hold rows that the list has not paged in yet
// ("Wszystkie bez kategorii" reaches the whole month), and a row it holds is drawn selected when
// it arrives. Beside the ids it keeps the rows that are cash entries, as they were drawn when
// they were selected, because the bar offers "Edytuj" when exactly one cash row is selected
// (§4.3), which opens the cash screen (`/transakcje/<id>/edytuj`) on the row.
//
// On Transakcje the list owns the server's side of the rows it holds (task 3b, spec §4.1): every page
// carries its rows' state (`ListSync.addState`), and after each server render the list re-reads the
// whole range it holds and hands the answer over (`settle`). A patch stands until a re-read that
// started after the pick has arrived; from then on the server's row wins. Screens that draw rows
// from the server render itself (Home, the by-category view) give `render`/`serverCategories`
// instead, and a patch stands there until the next render.
//
// A closed month is edited like any other (soft close): nothing here refuses or hides a write for
// it. `closedMonths` only says which months the screen shows are closed, so that the unlock sheet is
// one `requestUnlock(month)` away for the banner under each closed month on Transakcje and the
// button on Miesiąc. The month comes with the call: the stream holds many, and the banner of July
// must unlock July whatever month the page opened on (transaction list spec §4.9, AC35).
//
// The drawers' categories and the eight come with the screen (`choices`, read with its render, #119),
// so a drawer opens with its list at once. They are as fresh as the render: a pick, a cash save and
// every change in Więcej → Kategorie end in `refresh()`, which renders the screen again.

/** What the selection bar says when the server cannot be reached to read something. */
const OFFLINE = "Brak połączenia z serwerem";

export interface RowDrawer {
  /** Opens the drawer on a row, as it is drawn now. */
  open: (row: RowView) => void;
  /** Opens the comment drawer on a row (job 2, §4.3). Works in a closed month too (S7). */
  openComment: (row: RowView) => void;
  /** Draws a comment this member just saved (`null`: deleted) on every row of this address, as the
   * comment drawer does when it closes; the details screen's card edited in place calls it too. */
  rememberComment: (id: string, comment: CommentView | null) => void;
  /** The row tap that opens its details: records the row as opened, until the page is reloaded.
   * Nothing on the current list repaints; a list drawn again from the router's cache (Back) shows
   * the row not „new". */
  markOpened: (id: string) => void;
  /** „Widziane" by a right swipe (#230, frame HM4): the row stops being „new" for this member at once, the
   * mark is written for them only, and the toast offers Cofnij. Only for a row that is new to them. */
  markSeen: (row: RowView) => void;
  /** The row with the category its last pick or undo gave it. */
  apply: (row: RowView) => RowView;
  /** True in selection mode, including when nothing is selected yet. */
  selecting: boolean;
  isSelected: (id: string) => boolean;
  /** Enters selection mode with this row selected (a long-press). */
  beginSelection: (row: RowView) => void;
  /** Selects the row, or unselects it. */
  toggle: (row: RowView) => void;
  /** Opens the sheet that asks whether to unlock `month` (`YYYY-MM`); nothing when the screen does
   * not know it as closed. */
  requestUnlock: (month: string, from: UnlockSource) => void;
}

/** Where an unlock started (usage `month_close.from`, #229): the banner under a closed month, or Miesiąc's button. */
export type UnlockSource = "banner" | "miesiac_button";

/** A closed month the screen shows: its key and its name in the nominative. */
export interface MonthLock {
  month: string;
  name: string;
}

const Context = createContext<RowDrawer | null>(null);

/** What the list tells the provider about the server's side of the rows it holds (Transakcje). */
export interface ListSync {
  /** How many patches have been kept so far. A re-read notes it when it starts: every patch up to
   * that number is something the re-read's answer already reflects. */
  clock: () => number;
  /** The list starts: the opening page's state replaces whatever was known. */
  begin: (state: Readonly<Record<string, ServerRowState>>) => void;
  /** A page brought rows: their state is taken, for the rows nothing is known about yet. */
  addState: (state: Readonly<Record<string, ServerRowState>>) => void;
  /** A re-read that started at `since` answered: its state replaces what is known of those rows,
   * and the patches of those rows up to `since` are over. */
  settle: (state: Readonly<Record<string, ServerRowState>>, since: number) => void;
}

const SyncContext = createContext<ListSync | null>(null);

export function useListSync(): ListSync {
  const value = useContext(SyncContext);
  if (value === null) throw new Error("useListSync: no CategoryDrawerProvider above");
  return value;
}

export function useCategoryDrawer(): RowDrawer {
  const value = useContext(Context);
  if (value === null) throw new Error("useCategoryDrawer: no CategoryDrawerProvider above");
  return value;
}

/** A patch with the server render that was current when it was kept (`render`). A patch stands in
 * only while that render is the current one; once another arrives, the server's row is drawn. */
interface HeldPatch {
  patch: RowPatch;
  render: object | undefined;
  /** The place of this patch in the order patches were kept (`patchSeq`): a re-read that started
   * at or after it has seen the pick (`ListSync.settle`). */
  seq: number;
}

interface Patches {
  key: string;
  byId: ReadonlyMap<string, HeldPatch>;
}

const NO_PATCHES: ReadonlyMap<string, HeldPatch> = new Map();

const NO_CLOSED_MONTHS: readonly MonthLock[] = [];

interface ListState {
  key: string;
  byId: Readonly<Record<string, ServerRowState>>;
}

const NO_STATE: Readonly<Record<string, ServerRowState>> = {};

/** The comments this member saved or deleted, by transaction id: `null` is "now has none". Kept
 * like the category patches, and forgotten with them when the address changes; on Transakcje also
 * settled like them (`ListSync.settle`), so the other member's later comment is drawn (3b round 2).
 * Checked against the render token like them: a screen that gives one draws the server's comment
 * once a newer render has arrived. */
interface CommentPatches {
  key: string;
  byId: ReadonlyMap<string, HeldComment>;
}

interface HeldComment {
  comment: CommentView | null;
  /** The server render that was current when the comment was kept, as `HeldPatch.render`: the
   * comment stands in only while that render is the current one (audit area 5, finding 10). */
  render: object | undefined;
  /** As `HeldPatch.seq`. */
  seq: number;
}

const NO_COMMENTS: ReadonlyMap<string, HeldComment> = new Map();

/** The rows this member has acted on (picked, undone, cash-edited, commented), kept like the
 * patches and forgotten with them. They are drawn not new until reload, whatever the server says:
 * job 2's rule holds even where the database records no clear (an amount-only cash edit). */
interface ActedRows {
  key: string;
  ids: ReadonlySet<string>;
}

const NO_ACTED: ReadonlySet<string> = new Set();

/** The rows whose details this member opened since the page was loaded (spec smooth-small-fixes
 * §4.6). Module-level, not provider state: Back remounts the list from the router's cached render,
 * which still says „new", and a provider's own state is gone with the old mount. A provider reads
 * it once, when it mounts, so the tap itself repaints nothing (owner, 2026-10-09: the highlight goes
 * when the member comes back, not before the details appear). Written only by a tap in the browser,
 * so the server's renders (which share the module) always see it empty. The database holds the
 * real clear; this only bridges the cached render, and a reload drops it. */
const openedThisLoad = new Set<string>();

interface Selection {
  key: string;
  ids: ReadonlySet<string>;
  /** The selected rows that are cash entries, by id. */
  cash: ReadonlyMap<string, RowView>;
  /** The month (`YYYY-MM`) of each row selected by hand or by a long press, by id: the list holds
   * rows of many months, and the bulk drawer reads the months the selection is in (spec §4.9). */
  months: ReadonlyMap<string, string>;
  /** The months "Wszystkie bez kategorii" said its rows are in: it names rows the list may never
   * have loaded, so their months come from the server. */
  allMonths: ReadonlySet<string>;
}

const NO_MONTHS: ReadonlyMap<string, string> = new Map();
const NO_MONTH_SET: ReadonlySet<string> = new Set();

/** The month of a row, `YYYY-MM`. */
function monthOf(row: RowView): string {
  return row.resolvedDate.slice(0, 7);
}

const NO_CASH: ReadonlyMap<string, RowView> = new Map();

/** What a „Widziane" swipe made this member's screen say about a row's „new": `false` while the swipe
 * stands, `true` once Cofnij took it back. Kept like the patches and forgotten with them when the address
 * changes; it outlives a re-read on purpose, because the mark is the member's own and a re-read can only
 * agree with it once the server has the write (a re-read begun before it would say the opposite). */
interface SeenSwipes {
  key: string;
  isNew: ReadonlyMap<string, boolean>;
}

const NO_SWIPES: ReadonlyMap<string, boolean> = new Map();

type ToastPhase = "idle" | "undoing" | "failed";

interface ToastState {
  action: "category" | "bulk_category" | "own_transfer" | "seen";
  /** A bulk pin or one-off flag (E3, frame B8b): its icon instead of the tick; never undoable. A
   * „Widziane" swipe (#230, frame HM4): the eye. */
  icon?: "pin" | "zap" | "eye";
  /** The „Widziane" toast: the row, and the server's answer to the write that is on its way (or has
   * come), which holds the token Cofnij needs. Absent on a toast of any other kind, and cleared when the
   * write added no mark of its own (nothing for Cofnij to take back). */
  seen?: { transactionId: string; written: Promise<MarkSeenOutcome> };
  at: number;
  id: number;
  message: string;
  /** §2 „Transaction context" of the one row the toast is about (#229); absent on a bulk toast. */
  tx?: Record<string, string | boolean>;
  /** What the pick replaced, handed back to the server by Cofnij; `null` for a toast that only
   * says something (a pick that wrote nothing because every row was split): no Cofnij. */
  prior: PriorState | null;
  phase: ToastPhase;
  /** What to say if the undo fails. */
  failure: string;
}

export function CategoryDrawerProvider({
  query,
  choices,
  closedMonths = NO_CLOSED_MONTHS,
  serverCategories,
  render,
  scope,
  narrowed = false,
  children,
}: {
  /** The list's address, serialised: month, search, filters and view. A new one ends what the old
   * one held, and the selection's reads send it back to the server to name the month and filters. */
  query: string;
  /** What the drawers offer to pick from, read with the screen's render (`readPickerChoices`). */
  choices: PickerChoices;
  /** The closed months the screen shows and offers "Odblokuj" for; absent when it shows none. */
  closedMonths?: readonly MonthLock[];
  /** What the server holds for every row of the month as of this render, by transaction id. Given
   * where the screen keeps rows in client state that a refresh does not redraw (Transakcje): the
   * row is then drawn with the server's category once no patch of this member stands in for it. */
  serverCategories?: Readonly<Record<string, ServerRowState>>;
  /** Changes identity with every server render, for a screen whose rows are drawn from the render
   * itself (Home). Not needed when `serverCategories` is given: it serves as the same signal. */
  render?: object;
  /** The rows this screen draws under the provider, when the address cannot name them (Home: a
   * day's rows, which may be of any month). The selection then reaches exactly these rows, and the
   * bulk drawer reads the months they are in. Absent on Transakcje, where the address names them. */
  scope?: readonly RowView[];
  /** A search or a filter is on (Transakcje, package 6 AC9): the top bar offers „Zaznacz wszystkie"
   * — every row the address names — instead of „Wszystkie bez kategorii". Absent: not narrowed. */
  narrowed?: boolean;
  children: ReactNode;
}) {
  // The server render a patch is held against. A patch stands in only until a newer render arrives:
  // a pick refreshes the screen in the same round trip, so that render already reflects it, and from
  // then on the server's row wins, including over a later change by the other member. Without a
  // signal (a screen that passes neither prop) a patch stands until the address changes.
  const renderToken: object | undefined = serverCategories ?? render;
  const [patches, setPatches] = useState<Patches>({ key: query, byId: NO_PATCHES });
  // What the list says the server holds for the rows it holds (Transakcje; `ListSync`), by id, for
  // the address `key`. Not used where `serverCategories` is given.
  const [listState, setListState] = useState<ListState>({ key: query, byId: NO_STATE });
  const patchSeq = useRef(0);
  const [commentPatches, setCommentPatches] = useState<CommentPatches>({ key: query, byId: NO_COMMENTS });
  const [acted, setActed] = useState<ActedRows>({ key: query, ids: NO_ACTED });
  const [swipes, setSwipes] = useState<SeenSwipes>({ key: query, isNew: NO_SWIPES });
  const [openedAtMount] = useState<ReadonlySet<string>>(() => new Set(openedThisLoad));
  const [target, setTarget] = useState<RowView | null>(null);
  const [commentTarget, setCommentTarget] = useState<RowView | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [bulkIds, setBulkIds] = useState<readonly string[] | null>(null);
  const [barBusy, setBarBusy] = useState<"all" | "action" | null>(null);
  const [barError, setBarError] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  // The month whose unlock sheet is open, `YYYY-MM`.
  const [unlocking, setUnlocking] = useState<string | null>(null);
  const [unlockSource, setUnlockSource] = useState<UnlockSource>("banner");
  const toastCount = useRef(0);

  // A selection of another address is over, and must not come back if the address does.
  if (selection !== null && selection.key !== query) {
    setSelection(null);
    setBarError(null);
  }

  const byId = patches.key === query ? patches.byId : NO_PATCHES;
  // The server's word on a row: what the screen gave with its render, or what the list holds.
  const stateById = serverCategories ?? (listState.key === query ? listState.byId : NO_STATE);
  const selected = selection !== null && selection.key === query ? selection.ids : null;
  const endSelection = useSelectionUsage(selected);
  useUsageError(barError);

  const commentsById = commentPatches.key === query ? commentPatches.byId : NO_COMMENTS;
  const actedIds = acted.key === query ? acted.ids : NO_ACTED;
  const swipedIsNew = swipes.key === query ? swipes.isNew : NO_SWIPES;

  const apply = useCallback(
    (row: RowView): RowView => {
      const held = byId.get(row.id);
      const patch =
        held !== undefined && (renderToken === undefined || held.render === renderToken)
          ? held.patch
          : undefined;
      const heldComment = commentsById.get(row.id);
      const comment =
        heldComment !== undefined && (renderToken === undefined || heldComment.render === renderToken)
          ? heldComment.comment
          : undefined;
      const mine = actedIds.has(row.id) || openedAtMount.has(row.id);
      // No patch stands in: the server's own category for the row, when the screen gave it.
      const server = patch === undefined ? stateById[row.id] : undefined;
      // A „Widziane" swipe's word on „new" (#230): drawn unless the member has since acted on the row.
      const swiped = mine ? undefined : swipedIsNew.get(row.id);
      if (patch === undefined && comment === undefined && server === undefined && !mine && swiped === undefined) return row;
      // A patch is this member's own pick, undo, cash edit, comment save or comment delete, which
      // the database records as cleared for them (job 2 AC2, `transactions_zz_clear_for_caller`
      // and the comment trigger): no longer new.
      let shown: RowView =
        patch === undefined && comment === undefined && !mine ? row : { ...row, isNew: false };
      // The server's word on "new" too, for a row this member has not acted on: the held row still
      // says what it said when it was loaded.
      if (server !== undefined && !mine) shown = { ...shown, isNew: server.isNew };
      if (swiped !== undefined) shown = { ...shown, isNew: swiped };
      const category = patch ?? server;
      if (category !== undefined) {
        shown = {
          ...shown,
          categoryName: category.categoryName,
          colorGroup: category.colorGroup,
          // The sheet opens on this row, and must open on the category it has now.
          cash: shown.cash === null ? null : { ...shown.cash, categoryId: category.categoryId },
        };
        // The parts too, when the patch or the server's state speaks of them (split AC32): a list
        // that is open shows a split saved elsewhere, or one that a pick has nothing to do with.
        if (category.split !== undefined) shown = withSplit(shown, category.split);
      }
      // The budget marks too (#204): a pin made or removed on the details screen reaches a held row
      // with the server's next word on it. `null` is „none”; absent is „not read”, which leaves the row.
      if (server?.budgetMarks !== undefined) shown = { ...shown, budgetMarks: server.budgetMarks ?? undefined };
      if (comment !== undefined) shown = { ...shown, comment };
      return shown;
    },
    [byId, commentsById, actedIds, openedAtMount, renderToken, stateById, swipedIsNew],
  );

  const markActed = useCallback(
    (ids: readonly string[]) => {
      setActed((held) => ({ key: query, ids: new Set([...(held.key === query ? held.ids : NO_ACTED), ...ids]) }));
    },
    [query],
  );

  const markOpened = useCallback((id: string) => {
    openedThisLoad.add(id);
  }, []);

  // Sets what the screen says about a row's „new" after a „Widziane" swipe; `null` forgets it.
  const setSeenFor = useCallback(
    (id: string, isNew: boolean | null) => {
      setSwipes((held) => {
        const next = new Map(held.key === query ? held.isNew : NO_SWIPES);
        if (isNew === null) next.delete(id);
        else next.set(id, isNew);
        return { key: query, isNew: next };
      });
    },
    [query],
  );

  // „Widziane" by a right swipe (#230, frame HM4). The row stops being „new" at once; the write goes to the
  // server (`markSeen`) and the toast offers Cofnij for four seconds. Cofnij waits for the write's answer,
  // which holds the token of the mark this swipe added. A write that fails puts the highlight back and the
  // toast says so; a write that added no mark (the member had one already) leaves the toast without Cofnij.
  const markSeen = useCallback(
    (row: RowView) => {
      const id = row.id;
      setSeenFor(id, false);
      // A list drawn again from the router's cache (Back) must not show the row „new" again.
      openedThisLoad.add(id);
      const written = markSeenOnServer({ transactionId: id }).catch(
        (): MarkSeenOutcome => ({ ok: false, error: SAVE_FAILED }),
      );
      toastCount.current += 1;
      const toastId = toastCount.current;
      setToast({
        id: toastId,
        message: "Oznaczono jako widziane.",
        prior: null,
        action: "seen",
        icon: "eye",
        at: performance.now(),
        phase: "idle",
        failure: SAVE_FAILED,
        seen: { transactionId: id, written },
        tx: rowContext(row),
      });
      void written.then((outcome) => {
        if (!outcome.ok) {
          setSeenFor(id, null);
          openedThisLoad.delete(id);
          const failure = outcome.error;
          setToast((held) =>
            held?.id === toastId ? { ...held, phase: "failed", failure, seen: undefined } : held,
          );
        } else if (outcome.token === null) {
          setToast((held) => (held?.id === toastId ? { ...held, seen: undefined } : held));
        }
      });
    },
    [setSeenFor],
  );

  const rememberComment = useCallback(
    (id: string, comment: CommentView | null) => {
      markActed([id]);
      patchSeq.current += 1;
      const seq = patchSeq.current;
      setCommentPatches((held) => {
        const next = new Map(held.key === query ? held.byId : NO_COMMENTS);
        next.set(id, { comment, render: renderToken, seq });
        return { key: query, byId: next };
      });
    },
    [query, renderToken, markActed],
  );

  const remember = useCallback(
    (rowPatches: RowPatch[] | null) => {
      if (rowPatches !== null) markActed(rowPatches.map((patch) => patch.transactionId));
      patchSeq.current += 1;
      const seq = patchSeq.current;
      setPatches((held) => {
        // No read-back (the write succeeded, the read failed): what is held may be of an older
        // pick, so drop it all and let the refresh the action triggers draw the real rows.
        if (rowPatches === null) return { key: query, byId: NO_PATCHES };
        const next = new Map(held.key === query ? held.byId : NO_PATCHES);
        for (const patch of rowPatches) next.set(patch.transactionId, { patch, render: renderToken, seq });
        return { key: query, byId: next };
      });
    },
    [query, renderToken, markActed],
  );

  // The list's side of the contract (`ListSync`). A patch that stood in for a row is over once a
  // re-read that started after it has brought the server's row: from then on the server's word wins,
  // including over a later change by the other member.
  const sync = useMemo<ListSync>(
    () => ({
      clock: () => patchSeq.current,
      begin: (state) => setListState({ key: query, byId: state }),
      addState: (state) =>
        setListState((held) => ({
          key: query,
          // What is already known about a row is at least as new as a page that repeats it.
          byId: { ...state, ...(held.key === query ? held.byId : NO_STATE) },
        })),
      settle: (state, since) => {
        setListState((held) => ({
          key: query,
          byId: { ...(held.key === query ? held.byId : NO_STATE), ...state },
        }));
        setPatches((held) => {
          if (held.key !== query) return held;
          let next: Map<string, HeldPatch> | null = null;
          for (const id of Object.keys(state)) {
            const standing = held.byId.get(id);
            if (standing === undefined || standing.seq > since) continue;
            next ??= new Map(held.byId);
            next.delete(id);
          }
          return next === null ? held : { key: query, byId: next };
        });
        // The same for comments: the answer's rows carry the server's comment.
        setCommentPatches((held) => {
          if (held.key !== query) return held;
          let next: Map<string, HeldComment> | null = null;
          for (const id of Object.keys(state)) {
            const standing = held.byId.get(id);
            if (standing === undefined || standing.seq > since) continue;
            next ??= new Map(held.byId);
            next.delete(id);
          }
          return next === null ? held : { key: query, byId: next };
        });
      },
    }),
    [query],
  );

  // `prior` is null when the pick wrote nothing (every picked row was split, split spec AC26): there
  // is nothing to undo, so the toast offers no Cofnij and only says how many were skipped.
  const showToast = useCallback((message: string, prior: PriorState | null, action: ToastState["action"], tx?: ToastState["tx"]) => {
    toastCount.current += 1;
    setToast({ id: toastCount.current, message, prior, action, at: performance.now(), phase: "idle", failure: SAVE_FAILED, ...(tx === undefined ? {} : { tx }) });
  }, []);

  // The toast of a pick: `written` is how many rows it wrote, and `base` what it says of them. The
  // split rows it skipped are named after (AC26); with none written there is no „Zapisano" and no
  // „Zapamiętano" to claim, and no Cofnij.
  const announce = useCallback(
    (outcome: Extract<PickOutcome, { ok: true }>, written: number, base: string, action: ToastState["action"] = "category", tx?: ToastState["tx"]) => {
      if (outcome.undo === null && outcome.skipped < 1) return;
      showToast(withSplitSkipped(base, outcome.undo === null ? 0 : written, outcome.skipped), outcome.undo, action, tx);
    },
    [showToast],
  );

  const open = useCallback((row: RowView) => setTarget(row), []);
  const close = useCallback(() => setTarget(null), []);

  const openComment = useCallback((row: RowView) => setCommentTarget(row), []);
  const closeComment = useCallback(() => setCommentTarget(null), []);

  const requestUnlock = useCallback(
    (month: string, from: UnlockSource) => {
      if (closedMonths.some((closed) => closed.month === month)) {
        setUnlockSource(from);
        setUnlocking(month);
      }
    },
    [closedMonths],
  );
  const closeUnlock = useCallback(() => setUnlocking(null), []);
  // The sheet is for the month that was asked for, found among the closed months as they are now:
  // once the page no longer lists it (it was unlocked, here or by the other member), there is none.
  const unlockTarget = unlocking === null ? undefined : closedMonths.find((closed) => closed.month === unlocking);
  // A month that is no longer closed ends its question, so that closing it again later does not
  // bring the sheet back.
  if (unlocking !== null && unlockTarget === undefined) setUnlocking(null);

  const beginSelection = useCallback(
    (row: RowView) => {
      setBarError(null);
      setSelection({
        key: query,
        ids: new Set([row.id]),
        cash: row.cash === null ? NO_CASH : new Map([[row.id, row]]),
        months: new Map([[row.id, monthOf(row)]]),
        allMonths: NO_MONTH_SET,
      });
    },
    [query],
  );

  const toggle = useCallback(
    (row: RowView) => {
      setBarError(null);
      setSelection((held) => {
        if (held === null || held.key !== query) return held;
        const ids = new Set(held.ids);
        const cash = new Map(held.cash);
        const months = new Map(held.months);
        if (ids.delete(row.id)) {
          cash.delete(row.id);
          months.delete(row.id);
        } else {
          ids.add(row.id);
          months.set(row.id, monthOf(row));
          if (row.cash !== null) cash.set(row.id, row);
        }
        return { key: query, ids, cash, months, allMonths: held.allMonths };
      });
    },
    [query],
  );

  const cancelSelection = useCallback(() => {
    setBarError(null);
    setSelection(null);
  }, []);

  // "Odznacz wszystko" empties the selection and stays in selection mode: the next tap selects.
  const clearSelection = useCallback(() => {
    setBarError(null);
    setSelection({ key: query, ids: new Set(), cash: NO_CASH, months: NO_MONTHS, allMonths: NO_MONTH_SET });
  }, [query]);

  // "Wszystkie bez kategorii", or „Zaznacz wszystkie" under a search or a filter (package 6, AC9):
  // the server names the rows, since the list holds only the pages it has loaded — every
  // uncategorised row the address names (`bez-kategorii`), or every row it names (`wszystkie`, the
  // set the search line counts). They are added to what is already selected, not put in its place.
  const selectAllUncategorised = useCallback(async () => {
    if (barBusy !== null) return;
    if (scope !== undefined && !narrowed) {
      // The rows the screen draws are all there is to ask about: no month, no request.
      // The shared rule (`isUncategorised`) over what the row view carries of its inputs: the category
      // as drawn now (a pick or undo counts), and the ignored and paired flags the server set. A row
      // with no category is never an own transfer nor in a category outside totals, so those are false.
      const ids = scope
        .filter((row) => {
          const shown = apply(row);
          return isUncategorised({
            categoryId: shown.categoryName,
            categoryIsOwnTransfer: false,
            excludedFromTotals: shown.excludedFromTotals === true,
            paired: shown.paired === true,
          });
        })
        .map((row) => row.id);
      setBarError(null);
      setSelection((held) =>
        held === null || held.key !== query ? held : { ...held, ids: new Set([...held.ids, ...ids]) },
      );
      return;
    }
    setBarBusy("all");
    setBarError(null);
    try {
      const response = await fetch(`/transakcje/${narrowed ? "wszystkie" : "bez-kategorii"}?${query}`);
      if (!response.ok) throw new Error(`select-all request answered ${response.status}`);
      const { ids, months } = (await response.json()) as { ids: string[]; months: string[] };
      if (narrowed) trackAction("select_all_used", { selected: countBucket(ids.length) });
      setSelection((held) =>
        held === null || held.key !== query
          ? held
          : {
              ...held,
              ids: new Set([...held.ids, ...ids]),
              // The rows may be of months the list never loaded: the server says which.
              allMonths: new Set([...held.allMonths, ...months]),
            },
      );
    } catch {
      setBarError(OFFLINE);
    } finally {
      setBarBusy(null);
    }
  }, [barBusy, query, scope, apply, narrowed]);

  // `null` when the pick was saved, the words to show when it was not.
  const pick = useCallback(
    async (
      row: RowView,
      category: { id: string; name: string },
      rememberMerchant: boolean,
    ): Promise<string | null> => {
      let outcome: PickOutcome;
      try {
        outcome = await pickCategory({
          transactionId: row.id,
          categoryId: category.id,
          remember: rememberMerchant,
        });
      } catch {
        return SAVE_FAILED;
      }
      if (!outcome.ok) return outcome.error;

      remember(outcome.patches);
      // "Zapamiętano" only when a pair was in fact written: a toggle that was on, on a pick
      // that wrote no pair, must not claim one. The merchant's other rows it categorised are
      // named after (AC21a).
      announce(
        outcome,
        1,
        withMerchantOthers(
          outcome.remembered ? `Zapamiętano: ${row.title} → ${category.name}` : `Zapisano: ${category.name}`,
          outcome.others,
        ),
        "category",
        rowContext(row),
      );
      return null;
    },
    [remember, announce],
  );

  // The bulk pick (§4.5): one call for the whole selection, so it is saved whole or not at all
  // (AC25), and one toast whose Cofnij restores all of it (AC26).
  const pickMany = useCallback(
    async (
      ids: readonly string[],
      category: { id: string; name: string },
      rememberMerchants: boolean,
      context: Record<string, unknown>,
    ): Promise<string | null> => {
      let outcome: PickOutcome;
      try {
        outcome = await pickCategoryBulk({
          transactionIds: [...ids],
          categoryId: category.id,
          remember: rememberMerchants,
        });
      } catch {
        return SAVE_FAILED;
      }
      if (!outcome.ok) return outcome.error;

      remember(outcome.patches);
      // The rows written are the selected ones less the split ones the pick left alone.
      const written = ids.length - outcome.skipped;
      announce(
        outcome,
        written,
        withMerchantOthers(bulkPickToast(category.name, written, outcome.remembered), outcome.others),
        "bulk_category",
      );
      endSelection("categorised", context);
      setSelection(null);
      return null;
    },
    [remember, announce, endSelection],
  );

  // The bulk drawer's „Pozycja” and „Jednorazowe” modes (E3, AC31, frame B8b): one call for the
  // selection, then the toast with what was written and skipped, and the selection ends. No Cofnij: the
  // frames give these toasts none. A pin or flag changes no row of a list (AC41), so no patch is kept.
  const endBudget = useCallback(
    (message: string, icon: "pin" | "zap", context: Record<string, unknown>) => {
      toastCount.current += 1;
      setToast({
        id: toastCount.current, message, prior: null, action: "bulk_category", icon,
        at: performance.now(), phase: "idle", failure: SAVE_FAILED,
      });
      endSelection("other_action", context);
      setSelection(null);
      setBulkIds(null);
    },
    [endSelection],
  );

  const pinMany = useCallback(
    async (
      ids: readonly string[],
      item: PickerItem,
      preview: BulkPreview,
      data: BulkBudgetData,
      context: Record<string, unknown>,
    ): Promise<string | null> => {
      let outcome: BulkPinOutcome;
      try {
        outcome = await pinBulk({ transactionIds: [...ids], itemId: item.id });
      } catch {
        return PIN_SAVE_FAILED;
      }
      if (!outcome.ok) return outcome.error;
      trackAction("budget_pinned", {
        mode: "bulk",
        piece: "whole",
        item_year: data.rows.every((row) => row.year === item.planYear) ? "same" : "other",
        count: countBucket(outcome.written),
        skipped: countBucket(outcome.skipped),
      }, context);
      endBudget(bulkToast({ mode: "pin", itemName: item.name, written: outcome.written, skipped: outcome.skipped, preview }), "pin", context);
      return null;
    },
    [endBudget],
  );

  const flagMany = useCallback(
    async (ids: readonly string[], preview: BulkPreview, context: Record<string, unknown>): Promise<string | null> => {
      let outcome: BulkPinOutcome;
      try {
        outcome = await flagBulk({ transactionIds: [...ids] });
      } catch {
        return PIN_SAVE_FAILED;
      }
      if (!outcome.ok) return outcome.error;
      trackAction("budget_one_off_flagged", { mode: "bulk", on: true, count: countBucket(outcome.written) }, context);
      endBudget(bulkToast({ mode: "flag", itemName: null, written: outcome.written, skipped: outcome.skipped, skippedReasons: outcome.skippedReasons, preview }), "zap", context);
      return null;
    },
    [endBudget],
  );

  // "Oznacz jako przelew własny" (§4.5, AC28): the server picks the category; no pair is written.
  const markOwn = useCallback(async () => {
    if (selected === null || selected.size === 0 || overBulkLimit(selected.size) || barBusy !== null) return;
    const ids = [...selected];
    const context = actionContext();
    setBarBusy("action");
    setBarError(null);
    let outcome: PickOutcome;
    try {
      outcome = await markOwnTransfer({ transactionIds: ids });
    } catch {
      outcome = { ok: false, error: SAVE_FAILED };
    }
    setBarBusy(null);
    if (!outcome.ok) {
      setBarError(outcome.error);
      return;
    }
    remember(outcome.patches);
    const written = ids.length - outcome.skipped;
    announce(outcome, written, ownTransferToast(written), "own_transfer");
    for (const prior of outcome.undo?.transactions ?? []) {
      const after = outcome.patches?.find((patch) => patch.transactionId === prior.transactionId);
      if (after !== undefined && prior.categoryId !== null && prior.categoryId !== after.categoryId && prior.categorySource !== null) {
        trackAction("category_changed", { previous_source: prior.categorySource, via: "bulk" }, context);
      }
    }
    endSelection("marked_own", context);
    setSelection(null);
  }, [selected, barBusy, remember, announce, endSelection]);

  // The months the selection was in when the bulk drawer was opened on it: every row selected by hand
  // or by a long press adds its own, "Wszystkie bez kategorii" those the server named. `null` where
  // the screen's `scope` names the rows (Home) or nothing was recorded.
  const [selectionMonths, setSelectionMonths] = useState<readonly string[] | null>(null);
  const openBulk = useCallback(() => {
    if (selected === null || selected.size === 0 || overBulkLimit(selected.size)) return;
    setBarError(null);
    setBulkIds([...selected]);
    const months =
      selection === null ? [] : [...new Set([...selection.months.values(), ...selection.allMonths])].sort();
    setSelectionMonths(months.length === 0 ? null : months);
  }, [selected, selection]);
  const closeBulk = useCallback(() => setBulkIds(null), []);
  // Rows of the selection the server can no longer show (a hold paired or expired meanwhile, F24): they
  // leave the selection and the drawer's ids, and the drawer reads again for the rest. With none left,
  // the drawer and the selection close. Identity-stable: the drawer's reads depend on it.
  const dropGone = useCallback((gone: readonly string[]) => {
    const lost = new Set(gone);
    setBulkIds((held) => {
      if (held === null || !held.some((id) => lost.has(id))) return held;
      const rest = held.filter((id) => !lost.has(id));
      return rest.length === 0 ? null : rest;
    });
    setSelection((held) => {
      if (held === null || ![...held.ids].some((id) => lost.has(id))) return held;
      const ids = new Set([...held.ids].filter((id) => !lost.has(id)));
      if (ids.size === 0) return null;
      return {
        ...held,
        ids,
        cash: new Map([...held.cash].filter(([id]) => !lost.has(id))),
        months: new Map([...held.months].filter(([id]) => !lost.has(id))),
      };
    });
  }, []);
  // The months of the rows the bulk drawer was opened on: from `scope` where the screen names its
  // rows (Home), otherwise from the selection, so that a selection across months is read in each.
  const bulkMonths = useMemo(() => {
    if (bulkIds === null) return null;
    if (scope === undefined) return selectionMonths;
    const wanted = new Set(bulkIds);
    return [...new Set(scope.filter((row) => wanted.has(row.id)).map((row) => row.resolvedDate.slice(0, 7)))];
  }, [scope, bulkIds, selectionMonths]);

  const undo = useCallback(async () => {
    if (toast === null || toast.phase !== "idle" || (toast.prior === null && toast.seen === undefined)) return;
    const { id, prior, seen } = toast;
    setToast({ ...toast, phase: "undoing" });
    trackAction("undo_used", { action: toast.action, seconds_after: Math.floor(elapsed(toast.at) / 1000), ...toast.tx });

    if (seen !== undefined) {
      // Cofnij of „Widziane": only the mark that swipe added (`undo_seen_mark`).
      const written = await seen.written;
      // A write that failed has already put the highlight back and the toast says so.
      if (!written.ok) return;
      if (written.token === null) {
        setToast((held) => (held?.id === id ? null : held));
        return;
      }
      let undone: { ok: true } | { ok: false; error: string };
      try {
        undone = await undoSeenOnServer({ transactionId: seen.transactionId, token: written.token });
      } catch {
        undone = { ok: false, error: SAVE_FAILED };
      }
      if (undone.ok) {
        setSeenFor(seen.transactionId, true);
        openedThisLoad.delete(seen.transactionId);
        setToast((held) => (held?.id === id ? null : held));
      } else {
        const failure = undone.error;
        setToast((held) => (held?.id === id ? { ...held, phase: "failed", failure } : held));
      }
      return;
    }
    if (prior === null) return;

    let outcome: UndoOutcome;
    try {
      outcome = await undoPick(prior);
    } catch {
      outcome = { ok: false, error: SAVE_FAILED };
    }

    if (outcome.ok) {
      remember(outcome.patches);
      setToast((held) => (held?.id === id ? null : held));
    } else {
      // No partial undo: a failed one restores none of it, and says so.
      const failure = outcome.error;
      setToast((held) => (held?.id === id ? { ...held, phase: "failed", failure } : held));
    }
  }, [toast, remember, setSeenFor]);

  const isSelected = useCallback((id: string) => selected?.has(id) ?? false, [selected]);
  const selecting = selected !== null;

  // "Edytuj" (§4.3): offered when exactly one row is selected and it is a cash entry. The rows
  // that "Wszystkie bez kategorii" added are in `selected` and not in `cash`, so a selection
  // that holds anything besides the one cash row is not one.
  const cashRow =
    selection !== null && selection.key === query && selected !== null && selected.size === 1
      ? ([...selection.cash.values()][0] ?? null)
      : null;
  const navigate = useNavigate();
  const editCash = useCallback(() => {
    if (cashRow === null) return;
    // The screen it came from goes along in `wroc`, so that „‹ Transakcje" and a save come back.
    const here = `${window.location.pathname}${window.location.search}`;
    // And to this place in the list (#117).
    rememberPlace(here);
    navigate.push(`/transakcje/${cashRow.id}/edytuj?wroc=${encodeURIComponent(here)}`);
    endSelection("other_action");
  }, [cashRow, navigate, endSelection]);

  const value = useMemo<RowDrawer>(
    () => ({
      open,
      openComment,
      rememberComment,
      markOpened,
      markSeen,
      apply,
      selecting,
      isSelected,
      beginSelection,
      toggle,
      requestUnlock,
    }),
    [open, openComment, rememberComment, markOpened, markSeen, apply, selecting, isSelected, beginSelection, toggle, requestUnlock],
  );

  // The bottom bar is taller than the tab bar it stands in for; the room it takes is left at the end
  // of the page (`--selection-room`, read by `app-shell.tsx`), so the last row can be scrolled clear of
  // it. Not a box after `children`: Home mounts one provider per day, and a box there opened a gap
  // under the selected row's day instead (owner, 2026-10-29).
  const room = !selecting ? null : cashRow === null ? "56px" : "108px";
  useEffect(() => {
    if (room === null) return;
    const root = document.documentElement;
    root.style.setProperty("--selection-room", room);
    return () => {
      root.style.removeProperty("--selection-room");
    };
  }, [room]);

  return (
    <Context.Provider value={value}>
      <SyncContext.Provider value={sync}>
      {children}
      {/* All of these are portalled to the body: the rows' own `main li` must stay the list's rows. */}
      {selected !== null &&
        createPortal(
          <>
            <SelectionTopBar
              count={selected.size}
              busy={barBusy !== null}
              error={barError}
              narrowed={narrowed}
              onCancel={cancelSelection}
              onSelectAll={() => void selectAllUncategorised()}
            />
            <SelectionBottomBar
              count={selected.size}
              busy={barBusy !== null}
              onAssign={openBulk}
              onOwnTransfer={() => void markOwn()}
              onClear={clearSelection}
              onEdit={cashRow === null ? undefined : editCash}
            />
          </>,
          document.body,
        )}
      {target !== null &&
        createPortal(
          <CategoryDrawer row={target} choices={choices} onPick={pick} onClose={close} />,
          document.body,
        )}
      {commentTarget !== null &&
        createPortal(
          <CommentDrawer
            // Keyed by row: a comment opened for another row during the previous one's exit gets a fresh drawer, not
            // the closing one with its exit timer (verifier, standard wave B).
            key={commentTarget.id}
            row={apply(commentTarget)}
            onChanged={(comment) => rememberComment(commentTarget.id, comment)}
            onSaved={(comment) => rememberComment(commentTarget.id, comment)}
            onClose={closeComment}
          />,
          document.body,
        )}
      {bulkIds !== null &&
        createPortal(
          <BulkDrawer
            ids={bulkIds}
            query={query}
            months={bulkMonths}
            choices={choices}
            onPick={pickMany}
            onPin={pinMany}
            onFlag={flagMany}
            onGone={dropGone}
            onClose={closeBulk}
          />,
          document.body,
        )}
      {unlockTarget !== undefined &&
        createPortal(
          <UnlockSheet
            key={unlockTarget.month}
            month={unlockTarget.month}
            name={unlockTarget.name}
            from={unlockSource}
            onClose={closeUnlock}
          />,
          document.body,
        )}
      <Toast
        inBody
        toast={
          toast === null
            ? null
            : {
                id: toast.id,
                message: toast.phase === "failed" ? toast.failure : toast.message,
                phase: toast.phase,
                icon:
                  toast.icon ?? (toast.prior !== null || toast.seen !== undefined ? "check" : null),
                onUndo: toast.prior !== null || toast.seen !== undefined ? () => void undo() : undefined,
              }
        }
        onDone={(id) => setToast((held) => (held?.id === id ? null : held))}
      />
      </SyncContext.Provider>
    </Context.Provider>
  );
}

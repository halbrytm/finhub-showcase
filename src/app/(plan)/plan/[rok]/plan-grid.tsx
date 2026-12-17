"use client";

import {
  useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent, type ReactNode,
} from "react";
import {
  deleteItem, keepSuggestion, moveDrobne, saveItem, saveLineAmount, saveLineRefund, setCategorySide, setLineRefunded,
  setLineRefundSettings, switchLineMode,
} from "@/app/(app)/budzet/actions";
import { useReorderSlide } from "@/app/(app)/oszczednosci/motion";
import { DeleteConfirm, type ItemSaveInput } from "@/components/budget-item/item-form";
import { dotClass } from "@/components/category-drawer/colours";
import { Button } from "@/components/standard/button";
import { Card } from "@/components/standard/card";
import { Toast as ToastHost } from "@/components/standard/toast";
import Link from "@/components/nav-link";
import { useNavigate } from "@/components/navigation-provider";
import { BUDGET_PATH, planGridHref } from "@/lib/budget/entry";
import {
  MONTH_LABELS, cardAmount, filledToast, gridAmount, gridView,
  type GridState, type ItemOrder, type ItemRowView, type LineRowView,
} from "@/lib/budget/grid-screen";
import type { ItemOutcome } from "@/lib/budget/items";
import type { GridItemRecord, GridLineRecord, PlanGridData } from "@/lib/budget/plan-grid";
import {
  approveLabel, changedLine, discardedLine, overwriteWarning, overwritesOf, refillCopy, type RefillReason,
} from "@/lib/budget/plan-settings";
import { actionContext, notePointerAction, trackAction } from "@/lib/usage/actions";
import { exactSum } from "@shared/budget/pieces.ts";
import { countBucket } from "@shared/usage/buckets.ts";
import { parseAmountMinor } from "@shared/cash/entry.ts";
import { polishPlural } from "@shared/plural.ts";
import type { LineMode, LineRefund, Side } from "@shared/budget/types.ts";
import { approvePlan, saveLineMonths } from "./actions";
import { Icon } from "./icons";
import { ItemPanel, type ItemPanelTarget } from "./item-panel";
import { LinePanel, drobneKey, lineKey, sideKey } from "./line-panel";
import { DialogText, PlanDialog } from "./plan-dialog";

// Plan roku, the grid (spec §4.9 amended 2026-10-27, §4.10; task E4; frames W1 `s4IVF`, W1c `Ji1bV`
// and the notes beside them). Every figure is `gridView`'s (`src/lib/budget/grid-screen.ts`), which is
// `planGrid` and `itemGridRows` over the stored rows with whatever the member has just typed laid over
// them, so a typed amount moves every sum at once and its row re-sorts when the edit ends (AC57a).
//
// Editing (W1 note): a click selects a cell, typing or Enter edits it in place, Enter / Tab / a click
// elsewhere ends the edit, Escape drops it; on a touch screen a tap edits at once. A selected line,
// refund or single-payment item cell has a handle: dragging it along the row copies its amount into
// every month it covers, hand-edited (AC57b). Every edit and every drag is one undo step: Cmd/Ctrl+Z
// and Cmd/Ctrl+Shift+Z while the screen is open, and after a drag the toast's „Cofnij” for 4 s (the
// app's `Toast`).
//
// Rows (W1, W1d): Wydatki lines, Wydatki items, Przychody lines, Przychody items (with any), then the
// collapsed „Poza planem” group of names, then „Netto miesiąca” and „Narastająco” pinned at the bottom.
//
// Writes: a typed line amount or refund is the budget's built `saveLineAmount` / `saveLineRefund`; an
// item cell is `saveItem` with the item's payments as they now stand; a drag, an undo and a redo of a
// line are `saveLineMonths`, one transaction for every month of the step, hand-edit flags included.
// Writes to one line or one item go one after another, in the order made. A failed write keeps what
// was typed, underlined red, and the toast offers „Ponów”; without a network a write waits and is sent
// when the browser is back online (§4.10). A failed or waiting write that a later write has replaced
// (same target, `targetsOf`) is dropped, never sent again (#197).
//
// Task E5 (frames W2 `m9TQJe`, W5 `WRJHd`, W3 `mMSFA`, W3b `l2O6A3`, W4 `xlHtZ`): the line panel (W2,
// `line-panel.tsx`), opened by the slider icon on a line, a Drobne member and a „Poza planem”
// category; the item panel (W5, `item-panel.tsx`: E2's form), opened by „+ Pozycja”, an item's name
// and a month with a payment and a refund or two payments (AC57e); a suggestion's Zachowaj / Odrzuć;
// and „Zatwierdź plan…” on a draft (W3; W3b when the suggestions changed meanwhile; never on an
// approved plan, AC6). The panel's changes — side, mode, refund on/off, p and n, Drobne moves — and
// Zachowaj / Odrzuć join the same queue as the cells' writes (in order per line, a failure kept with
// „Ponów”, sent once on reconnect); a change the database refuses for good is dropped and its reason
// said in the panel. A mode switch or turning the refund on asks W4 first when it would overwrite
// hand-edited months, and again if their number changed before it was sent. The item form saves by
// itself (E2's own failure, „Ponów” and reconnect handling).

// ---- Writes and the local layer over the stored rows ----

/** A cell edit on an item (task E5 round 3): in `months` the item's payments are exactly `payments`
 * (none: the months are emptied). It names the months it touches and nothing else — the item's name,
 * category, refunds and other months are read when the write is sent, not as they were when the cell
 * was typed, so a W5 save in between is not put back. */
type ItemMonths = { itemId: string; months: number[]; payments: { month: number; amountMinor: number }[] };

type AmountPatch = { month: number; amountMinor: number; edited: boolean };
type RefundPatch = { month: number; refundMinor: number; refundEdited: boolean };

/** What one write changes, laid over the stored rows until the server's rows carry it. A change
 * whose result only the server can compute (a re-prefill, a Drobne move) lays nothing over them. */
type Patch =
  | { kind: "line"; lineId: string; amounts: AmountPatch[]; refunds: RefundPatch[] }
  | { kind: "item"; item: GridItemRecord }
  | ({ kind: "item-months" } & ItemMonths)
  /** Task E5: a line's mode, or its refund settings (`null`: off, its refunds zeroed as the write does). */
  | { kind: "line-settings"; lineId: string; mode?: LineMode; refund?: LineRefund | null }
  | { kind: "side"; categoryId: string; side: Side }
  | { kind: "remove-item"; itemId: string }
  | { kind: "none" };

/** What one write sends. */
type Write =
  | { kind: "amount"; lineId: string; month: number; amountMinor: number }
  | { kind: "refund"; lineId: string; month: number; refundMinor: number }
  | { kind: "months"; lineId: string; amounts: AmountPatch[]; refunds: RefundPatch[] }
  | ({ kind: "item-months" } & ItemMonths)
  // Task E5: the panel's and the suggestions' writes, each a built action of `budzet/actions.ts`.
  | { kind: "side"; planId: string; categoryId: string; side: Side }
  /** `confirmedMonths`: the months W4 named and the member confirmed overwriting (none when W4 was not shown). */
  | { kind: "mode"; lineId: string; mode: LineMode; confirmedOverwrites: number; confirmedMonths: number[] }
  | { kind: "refunded-on"; lineId: string; percent: number; delay: number; confirmedOverwrites: number; confirmedMonths: number[] }
  | { kind: "refunded-off"; lineId: string }
  | { kind: "refund-settings"; lineId: string; percent: number; delay: number }
  | { kind: "drobne"; planId: string; categoryId: string; direction: "in" | "out" }
  | { kind: "keep"; itemId: string }
  | { kind: "delete"; itemId: string };

/** A refusal that trying again cannot change (task E5): its reason, and for a re-prefill the
 * number of hand-edited months the database counts now and, once it is "overwrites-changed", which
 * months they are (read again by the action, `budzet/actions.ts`). */
type Refusal = { reason: string; overwrites?: number; months?: number[] };

interface Change {
  patch: Patch;
  write: Write;
  /** The cells it touches, `cellId`'s keys, for the failed-save mark. */
  cells: string[];
  /** Task E5: what the panel asks about while the change is on its way (`line-panel.tsx` keys). */
  key?: string;
  /** Task E5: what to do when the database refuses the change for good. */
  onRefused?: (refusal: Refusal) => void;
}

/** One undo step (W1 note: a typed cell or a whole drag). */
interface Step {
  id: number;
  forward: Change;
  backward: Change;
}

type OpStatus = "pending" | "waiting" | "failed" | "done" | "refused";

interface Op {
  id: number;
  change: Change;
  status: OpStatus;
}

const cellId = (rowKey: string, month: number) => `${rowKey}#${month}`;

/** `item` with its payments in `change.months` replaced by `change.payments`; the rest as it is. */
function withMonths(item: GridItemRecord, change: Pick<ItemMonths, "months" | "payments">): GridItemRecord {
  const touched = new Set(change.months);
  return {
    ...item,
    payments: [...item.payments.filter((payment) => !touched.has(payment.month)), ...change.payments]
      .sort((a, b) => a.month - b.month),
  };
}

function applyPatch(state: GridState, patch: Patch): GridState {
  if (patch.kind === "item") {
    return { ...state, items: state.items.map((item) => (item.id === patch.item.id ? patch.item : item)) };
  }
  if (patch.kind === "item-months") {
    return { ...state, items: state.items.map((item) => (item.id === patch.itemId ? withMonths(item, patch) : item)) };
  }
  if (patch.kind === "remove-item") {
    return { ...state, items: state.items.filter((item) => item.id !== patch.itemId) };
  }
  if (patch.kind === "line-settings") {
    return {
      ...state,
      lines: state.lines.map((line) => {
        if (line.id !== patch.lineId) return line;
        const next = { ...line };
        if (patch.mode !== undefined) next.mode = patch.mode;
        if (patch.refund !== undefined) {
          next.refund = patch.refund;
          // Off: the write zeroes every refund and keeps every flag (`performSetLineRefunded`).
          if (patch.refund === null) next.months = line.months.map((month) => ({ ...month, refundMinor: 0 }));
        }
        return next;
      }),
    };
  }
  if (patch.kind === "side" || patch.kind === "none") return state;
  return {
    ...state,
    lines: state.lines.map((line) => {
      if (line.id !== patch.lineId) return line;
      const months = line.months.map((month) => ({ ...month }));
      for (const { month, amountMinor, edited } of patch.amounts) {
        months[month - 1] = { ...months[month - 1]!, amountMinor, edited };
      }
      for (const { month, refundMinor, refundEdited } of patch.refunds) {
        months[month - 1] = { ...months[month - 1]!, refundMinor, refundEdited };
      }
      return { ...line, months };
    }),
  };
}

type SendResult = { ok: true } | { ok: false; refusal: Refusal | null };

/** The cells' writes (task E4): any failure is kept with „Ponów”. */
const kept = (ok: boolean): SendResult => (ok ? { ok: true } : { ok: false, refusal: null });

/** Outcomes that trying again can change: kept with „Ponów” (§4.10). */
const RETRIABLE = new Set(["save-failed", "retry", "forbidden"]);

/** The panel's writes (task E5): a refusal for good is dropped and said; the rest kept with „Ponów”. */
function settled(
  outcome: { ok: true } | { ok: false; reason: string; overwrites?: number; months?: number[] },
): SendResult {
  if (outcome.ok) return { ok: true };
  if (RETRIABLE.has(outcome.reason)) return { ok: false, refusal: null };
  // A "mixed-currencies" refusal has `months` too, of another meaning: only W4's are kept.
  const months = outcome.reason === "overwrites-changed" ? outcome.months : undefined;
  return { ok: false, refusal: { reason: outcome.reason, overwrites: outcome.overwrites, months } };
}

/** What an item write needs from the screen when it is sent (task E5 round 3). */
interface ItemContext {
  /** The item as the screen last knew it stored: what the writes that went before it saved, else the rows. */
  baseOf: (itemId: string) => GridItemRecord | undefined;
  /** The item as a write just saved it. */
  wrote: (item: GridItemRecord) => void;
}

async function send(write: Write, items: ItemContext): Promise<SendResult> {
  switch (write.kind) {
    case "amount":
      return kept((await saveLineAmount({ lineId: write.lineId, month: write.month, amountMinor: write.amountMinor })).ok);
    case "refund": {
      const outcome = await saveLineRefund({ lineId: write.lineId, month: write.month, refundMinor: write.refundMinor });
      // The line has no refund (turned off meanwhile): no retry can change that, so it is not kept (#197 R1).
      if (!outcome.ok && outcome.reason === "not-refunded") return { ok: false, refusal: { reason: outcome.reason } };
      return kept(outcome.ok);
    }
    case "months":
      return kept((await saveLineMonths({ lineId: write.lineId, amounts: write.amounts, refunds: write.refunds })).ok);
    case "item-months": {
      // The whole item goes (the item path replaces it), built now from the latest known record with
      // this write's months laid on it — not the snapshot taken when the cell was typed. A kept item of
      // this plan only: suggestions are not edited in their cells (AC8).
      const base = items.baseOf(write.itemId);
      if (base === undefined) return kept(false);
      const item = withMonths(base, write);
      const outcome = await saveItem({
        id: item.id, name: item.name, kind: item.kind, categoryId: item.categoryId,
        payments: item.payments, refunds: item.refunds,
      });
      if (outcome.ok) items.wrote(item);
      return kept(outcome.ok);
    }
    case "side":
      return settled(await setCategorySide({ planId: write.planId, categoryId: write.categoryId, side: write.side }));
    case "mode":
      return settled(await switchLineMode({
        lineId: write.lineId, mode: write.mode, confirmedOverwrites: write.confirmedOverwrites,
      }));
    case "refunded-on":
      return settled(await setLineRefunded({
        lineId: write.lineId, refunded: true, percent: write.percent, delay: write.delay,
        confirmedOverwrites: write.confirmedOverwrites,
      }));
    case "refunded-off":
      return settled(await setLineRefunded({ lineId: write.lineId, refunded: false }));
    case "refund-settings":
      return settled(await setLineRefundSettings({ lineId: write.lineId, percent: write.percent, delay: write.delay }));
    case "drobne":
      return settled(await moveDrobne({ planId: write.planId, categoryId: write.categoryId, direction: write.direction }));
    case "keep":
      return settled(await keepSuggestion({ itemId: write.itemId }));
    case "delete": {
      const outcome = await deleteItem({ itemId: write.itemId });
      // Already gone (the other member): what was asked for is done, as the item form treats it.
      return outcome.ok || outcome.reason === "not-found" ? { ok: true } : settled(outcome);
    }
  }
}

/** Writes to one entity go one after another, in the order made. Every Drobne move of the plan is
 * one entity: each is computed from the Drobne line the one before left. */
function entityOf(write: Write): string {
  switch (write.kind) {
    case "item-months":
      return `item:${write.itemId}`;
    case "keep":
    case "delete":
      return `item:${write.itemId}`;
    case "side":
      return `side:${write.categoryId}`;
    case "drobne":
      return `drobne:${write.planId}`;
    default:
      return `line:${write.lineId}`;
  }
}

// ---- Superseding (Codex A4-2, #197) ----
//
// A write that failed stays in the queue to be sent again („Ponów”, reconnect). If a later write sets
// the same thing, sending the failed one again would put its older value over the newer. So a write
// is superseded by a later one that writes the same *target*, and a superseded write is never sent.
//
// A target is `<entity>|<field>`: the entity is `entityOf` (the one-after-another queue's key), the
// field is the single value the write sets:
//  - `amount`, `refund`: the cell, `amount:<month>` / `refund:<month>` of the line;
//  - `months`: one `amount:<m>` / `refund:<m>` per month it carries — so it is the same targets as the
//    cell writes, and a drag, an undo and a typed cell supersede each other month by month;
//  - `item-months`: one `month:<m>` per month it sets on the item;
//  - `mode`, `side`: the one value (`mode`, `side`) — a later switch replaces the earlier;
//  - `refunded-on`: `refunded` and `refund-params` (it sets both); `refunded-off`: `refunded`;
//    `refund-settings`: `refund-params`;
//  - `drobne`: `drobne:<category>` — a category's membership in Drobne, a different one per category;
//  - `keep`: `suggestion`; `delete`: `*`, the whole item, so it supersedes every write to that item.
// A cell write names only its cell, so it does not supersede a mode switch or a refund switch whose
// re-prefill also writes months (the database computes those; the screen cannot tell which months).
// Three writes do name months beyond their own field, because the screen knows them for certain (R1–R3):
//  - `refunded-off` also sets `refund:<1..12>`: it writes every refund month to zero (the client's own patch
//    says so), so it is a later write of every refund cell of the line; a failed refund cell of that line is
//    dropped, not sent to a line that no longer has a refund;
//  - W5's item save (`savePanelItem`) is `itemSaveTargets`: `month:<1..12>` of the item. It sends the item
//    whole — a month missing from its payments is emptied — so it is a later write of every month, exactly
//    as a grid write of that month would be, and it goes through the same item queue;
//  - a `mode` / `refunded-on` write sent after W4 sets `amount:<m>` and `refund:<m>` for each of
//    `confirmedMonths`, the months W4 showed and the member confirmed overwriting (either hand-edit flag
//    makes W4 name a month). A failed cell edit of one of those months is what the member agreed to lose.
//    The other direction stays: a cell edit made after a mode switch does not supersede it.

const WHOLE = "*";
const MONTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const confirmedFields = (months: number[]) => months.flatMap((month) => [`amount:${month}`, `refund:${month}`]);

/** The targets a write sets, and the ones a later write must cover to make it pointless. They differ for
 * `refunded-on` only: a later `refund-settings` sets its `refund-params` but not that it is on. */
function targetsOf(write: Write): { sets: string[]; decides: string[] } {
  const entity = entityOf(write);
  const named = (fields: string[]) => fields.map((field) => `${entity}|${field}`);
  switch (write.kind) {
    case "amount":
      return { sets: named([`amount:${write.month}`]), decides: named([`amount:${write.month}`]) };
    case "refund":
      return { sets: named([`refund:${write.month}`]), decides: named([`refund:${write.month}`]) };
    case "months": {
      const fields = [
        ...write.amounts.map(({ month }) => `amount:${month}`),
        ...write.refunds.map(({ month }) => `refund:${month}`),
      ];
      return { sets: named(fields), decides: named(fields) };
    }
    case "item-months": {
      const fields = write.months.map((month) => `month:${month}`);
      return { sets: named(fields), decides: named(fields) };
    }
    case "refunded-on":
      return { sets: named(["refunded", "refund-params", ...confirmedFields(write.confirmedMonths)]), decides: named(["refunded"]) };
    case "refunded-off":
      return {
        sets: named(["refunded", ...MONTHS.map((month) => `refund:${month}`)]),
        decides: named(["refunded"]),
      };
    case "refund-settings":
      return { sets: named(["refund-params"]), decides: named(["refund-params"]) };
    case "drobne":
      return { sets: named([`drobne:${write.categoryId}`]), decides: named([`drobne:${write.categoryId}`]) };
    case "keep":
      return { sets: named(["suggestion"]), decides: named(["suggestion"]) };
    case "delete":
      return { sets: named([WHOLE]), decides: named([WHOLE]) };
    case "side":
      return { sets: named(["side"]), decides: named(["side"]) };
    case "mode":
      return { sets: named(["mode", ...confirmedFields(write.confirmedMonths)]), decides: named(["mode"]) };
  }
}

/** The targets W5's item save writes: every payment month of the item (see above). */
const itemSaveTargets = (itemId: string): string[] => MONTHS.map((month) => `item:${itemId}|month:${month}`);

/** `change` without what `covered` (the targets of the writes made after it) already sets again: `null`
 * when nothing is left to send. A write of several months keeps its other months (the cell a later edit
 * took is not put back, the rest is); every other write is whole or gone. A change that failed shows its
 * cells marked: the marks of trimmed months go with them (a cell id ends in `#<month>`). */
function trimChange(change: Change, covered: ReadonlySet<string>): Change | null {
  if (covered.size === 0) return change;
  const { write, patch } = change;
  const entity = entityOf(write);
  const isCovered = (field: string) => covered.has(`${entity}|${field}`) || covered.has(`${entity}|${WHOLE}`);
  if (write.kind === "months") {
    const amounts = write.amounts.filter(({ month }) => !isCovered(`amount:${month}`));
    const refunds = write.refunds.filter(({ month }) => !isCovered(`refund:${month}`));
    if (amounts.length === 0 && refunds.length === 0) return null;
    if (amounts.length === write.amounts.length && refunds.length === write.refunds.length) return change;
    const left = new Set([...amounts, ...refunds].map(({ month }) => month));
    return {
      ...change,
      write: { ...write, amounts, refunds },
      patch: patch.kind === "line"
        ? {
            ...patch,
            amounts: patch.amounts.filter(({ month }) => !isCovered(`amount:${month}`)),
            refunds: patch.refunds.filter(({ month }) => !isCovered(`refund:${month}`)),
          }
        : patch,
      cells: change.cells.filter((cell) => left.has(Number(cell.slice(cell.lastIndexOf("#") + 1)))),
    };
  }
  if (write.kind === "item-months") {
    const months = write.months.filter((month) => !isCovered(`month:${month}`));
    if (months.length === 0) return null;
    if (months.length === write.months.length) return change;
    const left = new Set(months);
    const keep = (payments: ItemMonths["payments"]) => payments.filter(({ month }) => left.has(month));
    return {
      ...change,
      write: { ...write, months, payments: keep(write.payments) },
      patch: patch.kind === "item-months" ? { ...patch, months, payments: keep(patch.payments) } : patch,
      cells: change.cells.filter((cell) => left.has(Number(cell.slice(cell.lastIndexOf("#") + 1)))),
    };
  }
  return targetsOf(write).decides.every((target) => covered.has(target) || covered.has(`${entity}|${WHOLE}`))
    ? null
    : change;
}

/** A refusal in the member's words (task E5). The frames' own: „Najpierw wyjmij z Drobnych wydatków”,
 * „Najpierw wyłącz zwrot” (W2 note); the prefill's two follow the plan creation's (`create-plan.tsx`). */
function refusalMessage(reason: string, year: number): string {
  switch (reason) {
    case "in-drobne":
      return "Najpierw wyjmij z Drobnych wydatków";
    case "refunded":
      return "Najpierw wyłącz zwrot";
    case "no-complete-months":
      return `Linia wypełnia się z pełnych miesięcy ${year - 1}, a żaden się jeszcze nie skończył.`;
    case "mixed-currencies":
      return `Nie da się wypełnić linii: w ${year - 1} są transakcje w różnych walutach.`;
    case "not-wydatki":
    case "drobne-not-refunded":
      return "Zwrot i Drobne wydatki są tylko dla linii wydatków.";
    default:
      return "Nie zapisano — plan zmienił się w międzyczasie.";
  }
}

// ---- Cells ----

/** Which way a row's figures point on screen: `out` is drawn with a minus, `in` with a plus. */
type Direction = "out" | "in";

/** An editable row: lines, refund rows and this plan's kept items. */
interface EditRow {
  rowKey: string;
  kind: "amount" | "refund" | "item";
  direction: Direction;
  /** Each month's value in the row's own orientation. */
  values: number[];
  editable: boolean[];
  draggable: boolean[];
  line: { lineId: string; edited: boolean[] } | null;
  item: GridItemRecord | null;
}

const lineRowKey = (line: LineRowView) => `line:${line.key}`;
const refundRowKey = (line: LineRowView) => `refund:${line.key}`;
const itemRowKey = (item: ItemRowView) => `item:${item.key}`;

/** What a member typed into a cell, in the row's orientation (grosze), or `null` if it is not an
 * amount. The sign the row shows may be typed or left out; the other sign is refused: an amount is
 * unsigned, the row gives its direction (AGENTS.md, Conventions). An item's payment is above zero
 * (AC30); a line's month may be zero. */
function parseTyped(text: string, direction: Direction, allowZero: boolean): number | null {
  const compact = text.replace(/[\s  ]/g, "");
  const sign = /^[-−–+]/.exec(compact)?.[0] ?? null;
  if (sign !== null && (sign === "+") !== (direction === "in")) return null;
  const parsed = parseAmountMinor(sign === null ? compact : compact.slice(1), allowZero);
  return parsed.ok ? parsed.minor : null;
}

/** A value as the editor starts with it: its magnitude, whole złoty without decimals. */
function editText(minor: number): string {
  const magnitude = Math.abs(minor);
  const whole = Math.floor(magnitude / 100);
  return magnitude % 100 === 0 ? String(whole) : `${whole},${String(magnitude % 100).padStart(2, "0")}`;
}

const signed = (minor: number, direction: Direction) => (direction === "out" ? 0 - minor : minor);

// ---- The Drobne expansion, remembered on the device (W1c note) ----

// In `localStorage` under `DROBNE_KEY` ("1" open, "0" closed), so it outlives a reload and every
// navigation; the other groups are component state and start as drawn. Where storage refuses (a
// private window, storage blocked), the choice lives in `drobneFallback` for as long as the page
// does, and the chevron still opens and closes the row.
const DROBNE_KEY = "finhub-plan-drobne-rozwiniete";
const DROBNE_EVENT = "finhub-plan-drobne";
let drobneFallback: boolean | null = null;

function subscribeDrobne(onChange: () => void): () => void {
  window.addEventListener("storage", onChange);
  window.addEventListener(DROBNE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(DROBNE_EVENT, onChange);
  };
}

function readDrobne(): boolean {
  if (drobneFallback !== null) return drobneFallback;
  try {
    return window.localStorage.getItem(DROBNE_KEY) === "1";
  } catch {
    return false;
  }
}

function writeDrobne(open: boolean): void {
  try {
    window.localStorage.setItem(DROBNE_KEY, open ? "1" : "0");
  } catch {
    // Storage refused: remembered for this page only.
    drobneFallback = open;
  }
  window.dispatchEvent(new Event(DROBNE_EVENT));
}

// ---- The screen ----

type Toast =
  | { kind: "filled"; text: string; stepId: number }
  | null;

/** An edit in progress; `id` tells a commit from a second one of the same edit (Enter, then the blur
 * that follows when the editor goes). */
type Editing = { id: number; rowKey: string; month: number; text: string; dirty: boolean; invalid: boolean };
type Drag = { rowKey: string; from: number; to: number };

const SUGGESTION_FORMS = { one: "propozycja", few: "propozycje", many: "propozycji" };
const CATEGORY_FORMS = { one: "kategoria", few: "kategorie", many: "kategorii" };
/** The verb after that count (W1d `eSQOl`): singular after 1 and after a genitive plural. */
const COUNTS_FORMS = { one: "nie liczy się", few: "nie liczą się", many: "nie liczy się" };
/** The „Poza planem” group's key in `collapsed`. */
const OUTSIDE_GROUP = "outside-plan";

/** Task E5: the open side panel. `categoryId: null` is „Drobne wydatki”. */
type PanelState = { kind: "line"; categoryId: string | null } | { kind: "item"; target: ItemPanelTarget };

/** Task E5: the open confirmation window. */
type Dialog =
  /** W4: a re-prefill that overwrites hand-edited months. `count` is what the write is sent with. */
  | {
      kind: "refill"; reason: RefillReason; lineId: string; lineName: string; count: number; months: number[];
      refund: LineRefund | null;
      /** Reopened by a refused write (`askAgain`): its `budget_line_setting` was already sent (#229 F3). */
      counted?: boolean;
    }
  /** W3, and W3b once `changed` says what changed meanwhile. */
  | {
      kind: "approve"; suggestions: { id: string; name: string }[];
      changed: { kept: string[]; deleted: string[] } | null; busy: boolean; error: string | null;
    }
  /** „Odrzuć” on a suggestion: deleting it (§4.10), with the delete confirmation. */
  | { kind: "reject"; itemId: string; name: string; pinCount: number };

const panelKey = (panel: PanelState | null) =>
  panel === null ? "" : panel.kind === "line" ? `line:${panel.categoryId ?? "drobne"}` : "item";

/** The row controls task E5 adds, handed down to the rows. */
interface RowActions {
  openLine: (categoryId: string | null) => void;
  openItem: (target: ItemPanelTarget) => void;
  keep: (item: ItemRowView) => void;
  reject: (item: ItemRowView) => void;
}

export function PlanGridScreen({ data }: { data: PlanGridData }) {
  const navigate = useNavigate();
  const [ops, setOps] = useState<Op[]>([]);
  // New rows from the server (a write's revalidation, the other member's edit): the writes they carry
  // no longer need laying over them („storing information from previous renders”).
  const [seen, setSeen] = useState(data);
  if (seen !== data) {
    setSeen(data);
    setOps((current) => current.filter((op) => op.status !== "done"));
  }

  const state = useMemo(
    () => ops.reduce((acc, op) => applyPatch(acc, op.change.patch), { lines: data.lines, items: data.items } as GridState),
    [data, ops],
  );
  // A side changed in the panel is laid over the stored sides until the server's rows carry it.
  const viewData = useMemo(() => {
    const changed = ops.flatMap((op) => (op.change.patch.kind === "side" ? [op.change.patch] : []));
    if (changed.length === 0) return data;
    const sides = new Map(data.sides);
    for (const patch of changed) sides.set(patch.categoryId, patch.side);
    return { ...data, sides: [...sides.entries()] };
  }, [data, ops]);
  // The item sections' order (#214): one choice for both, not remembered — every opening starts at „suma”.
  const [itemOrder, setItemOrder] = useState<ItemOrder>("total");
  const view = useMemo(() => gridView(viewData, state, itemOrder), [viewData, state, itemOrder]);

  const failedCells = useMemo(() => new Set(ops.filter((op) => op.status === "failed").flatMap((op) => op.change.cells)), [ops]);
  // A panel's change has no cell: any failed operation shows the toast.
  const anyFailed = ops.some((op) => op.status === "failed");

  // ---- Sending ----
  const chains = useRef(new Map<string, Promise<void>>());
  // The operations already handed to `send` and not refused: claimed synchronously, before any
  // render, so two `online` events (or a reconnect and a „Ponów”) that read the same `ops` closure
  // cannot send one operation twice. A failed send releases its claim; a successful one keeps it,
  // because a stale closure may still list the operation as waiting.
  const claimed = useRef(new Set<number>());
  const nextId = useRef(1);
  // Items (task E5 round 3): an item write is built when it is sent, from `baseOf`. `written` holds an
  // item as the writes sent through the queue left it, until the rows carry them; `queued` counts the
  // item's writes (the grid's and W5's) not yet through the queue; `rows` is the latest `data`.
  const written = useRef(new Map<string, GridItemRecord>());
  const queued = useRef(new Map<string, number>());
  const rows = useRef(data);
  useEffect(() => {
    rows.current = data;
    for (const id of [...written.current.keys()]) if ((queued.current.get(id) ?? 0) === 0) written.current.delete(id);
  }, [data]);
  const itemContext = useMemo<ItemContext>(() => ({
    baseOf: (itemId) => written.current.get(itemId) ?? rows.current.items.find((item) => item.id === itemId),
    wrote: (item) => {
      written.current.set(item.id, item);
    },
  }), []);
  const queueItem = useCallback(<T,>(itemId: string, run: () => Promise<T>): Promise<T> => {
    queued.current.set(itemId, (queued.current.get(itemId) ?? 0) + 1);
    const key = `item:${itemId}`;
    const before = chains.current.get(key) ?? Promise.resolve();
    const result = before.then(run).finally(() => {
      queued.current.set(itemId, (queued.current.get(itemId) ?? 1) - 1);
    });
    chains.current.set(key, result.then(() => undefined, () => undefined));
    return result;
  }, []);
  const setStatus = useCallback((id: number, status: OpStatus) => {
    setOps((current) => current.map((op) => (op.id === id ? { ...op, status } : op)));
  }, []);
  // Every operation made, with the targets it writes (`targetsOf`), in the order made. Never pruned
  // when an operation is done or refused: a write that failed must still find the later write that
  // replaced it after the later one is through and gone from `ops` (#197).
  const made = useRef<{ id: number; sets: string[] }[]>([]);
  /** The targets written by the operations made after `id`. */
  const coveredAfter = useCallback((id: number): Set<string> => {
    const covered = new Set<string>();
    for (const entry of made.current) if (entry.id > id) for (const target of entry.sets) covered.add(target);
    return covered;
  }, []);
  const dispatch = useCallback((given: Op) => {
    if (claimed.current.has(given.id)) return;
    // Only what no later operation writes again is sent (#197): a superseded one is dropped here, a
    // partly superseded one goes with the months that are left.
    const change = trimChange(given.change, coveredAfter(given.id));
    if (change === null) {
      setOps((current) => current.filter((entry) => entry.id !== given.id));
      return;
    }
    const op = change === given.change ? given : { ...given, change };
    const mark = (status: OpStatus) => {
      setOps((current) => current.map((entry) => (entry.id === op.id ? { ...entry, change: op.change, status } : entry)));
    };
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      mark("waiting");
      return;
    }
    claimed.current.add(op.id);
    mark("pending");
    const key = entityOf(op.change.write);
    const before = chains.current.get(key) ?? Promise.resolve();
    const itemId = op.change.write.kind === "item-months" ? op.change.write.itemId : null;
    if (itemId !== null) queued.current.set(itemId, (queued.current.get(itemId) ?? 0) + 1);
    const after = before.then(async () => {
      let result: SendResult;
      try {
        result = await send(op.change.write, itemContext);
      } catch {
        result = { ok: false, refusal: null };
      } finally {
        if (itemId !== null) queued.current.set(itemId, (queued.current.get(itemId) ?? 1) - 1);
      }
      if (result.ok) {
        setStatus(op.id, "done");
        return;
      }
      if (result.refusal !== null) {
        // Refused for good (task E5): nothing to send again; its overlay goes, its reason is said.
        setOps((current) => current.filter((entry) => entry.id !== op.id));
        op.change.onRefused?.(result.refusal);
        return;
      }
      claimed.current.delete(op.id);
      // A later operation on the same target was made while this one was on its way: it is not kept
      // to be sent again (#197), only what that one does not write.
      const left = trimChange(op.change, coveredAfter(op.id));
      if (left === null) {
        setOps((current) => current.filter((entry) => entry.id !== op.id));
        return;
      }
      setOps((current) => current.map((entry) => (entry.id === op.id ? { ...entry, change: left, status: "failed" } : entry)));
    });
    chains.current.set(key, after);
  }, [setStatus, itemContext, coveredAfter]);
  /** Logs a write made now (`id`, in the order made) with the targets it sets; a failed or waiting operation
   * it replaces leaves the queue at once, with its overlay and its failed mark (#197): only the months it
   * still owns stay. `add` is the operation itself, appended in the same update. */
  const supersede = useCallback((id: number, sets: string[], add?: Op) => {
    made.current.push({ id, sets });
    const covered = new Set(sets);
    setOps((current) => [
      ...current.flatMap((entry) => {
        if (entry.status !== "failed" && entry.status !== "waiting") return [entry];
        const left = trimChange(entry.change, covered);
        if (left === null) return [];
        return [left === entry.change ? entry : { ...entry, change: left }];
      }),
      ...(add === undefined ? [] : [add]),
    ]);
  }, []);
  const perform = useCallback((change: Change) => {
    const op: Op = { id: nextId.current++, change, status: "pending" };
    supersede(op.id, targetsOf(change.write).sets, op);
    dispatch(op);
  }, [dispatch, supersede]);
  /** W5's save, in the queue of the item's own writes: it goes before a grid write made after it and
   * after one made before it, and the grid write that follows is built on what it saved. */
  const savePanelItem = useCallback((input: ItemSaveInput): Promise<ItemOutcome> => {
    const itemId = input.id;
    if (typeof itemId !== "string") return saveItem(input);
    // Made now, in the order made: a failed grid write of this item made before it is replaced (#197 R2).
    supersede(nextId.current++, itemSaveTargets(itemId));
    return queueItem(itemId, async () => {
      const outcome = await saveItem(input);
      if (outcome.ok) {
        itemContext.wrote({
          id: itemId, name: input.name, kind: input.kind, categoryId: input.categoryId,
          suggestion: input.suggestion ?? false,
          payments: input.payments, refunds: input.refunds ?? [],
        });
      }
      return outcome;
    });
  }, [queueItem, itemContext, supersede]);

  const retry = useCallback(() => {
    for (const op of ops) if (op.status === "failed" || op.status === "waiting") dispatch(op);
  }, [ops, dispatch]);
  useEffect(() => {
    const online = () => retry();
    window.addEventListener("online", online);
    return () => window.removeEventListener("online", online);
  }, [retry]);

  // ---- Undo ----
  const [undoStack, setUndoStack] = useState<Step[]>([]);
  const [redoStack, setRedoStack] = useState<Step[]>([]);
  const [toast, setToast] = useState<Toast>(null);
  // The failed toast takes the host and the drag's toast is dropped with it: once the failure clears,
  // nothing old is offered („Cofnij" for a drag from before the outage).
  if (anyFailed && toast !== null) setToast(null);
  const record = useCallback((forward: Change, backward: Change): Step => {
    const step = { id: nextId.current++, forward, backward };
    perform(forward);
    setUndoStack((current) => [...current, step]);
    setRedoStack([]);
    return step;
  }, [perform]);
  const undo = useCallback((stepId?: number) => {
    const step = stepId === undefined ? undoStack[undoStack.length - 1] : undoStack.find((entry) => entry.id === stepId);
    if (step === undefined) return;
    perform(step.backward);
    setUndoStack((current) => current.filter((entry) => entry.id !== step.id));
    setRedoStack((current) => [...current, step]);
    setToast((current) => (current?.stepId === step.id ? null : current));
  }, [undoStack, perform]);
  const redo = useCallback(() => {
    const step = redoStack[redoStack.length - 1];
    if (step === undefined) return;
    perform(step.forward);
    setRedoStack((current) => current.slice(0, -1));
    setUndoStack((current) => [...current, step]);
  }, [redoStack, perform]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "z") return;
      const target = event.target as HTMLElement | null;
      // Inside the cell editor the browser's own undo of the text is the one wanted.
      if (target !== null && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo]);

  // ---- Rows the member can edit, in the order drawn ----
  // „Poza planem” starts collapsed (W1d note); every other group starts open.
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set([OUTSIDE_GROUP]));
  const drobneOpen = useSyncExternalStore(subscribeDrobne, readDrobne, () => false);
  const toggleGroup = (group: string) => setCollapsed((current) => {
    const next = new Set(current);
    if (next.has(group)) next.delete(group);
    else next.add(group);
    return next;
  });

  const editRows = useMemo(() => {
    const rows = new Map<string, EditRow>();
    const order: string[] = [];
    const addLines = (lines: LineRowView[], group: string) => {
      if (collapsed.has(group)) return;
      for (const line of lines) {
        rows.set(lineRowKey(line), {
          rowKey: lineRowKey(line), kind: "amount", direction: line.side === "wydatki" ? "out" : "in",
          values: line.amount, editable: line.amount.map(() => true), draggable: line.amount.map(() => true),
          line: { lineId: line.lineId, edited: line.amountEdited }, item: null,
        });
        order.push(lineRowKey(line));
        if (line.refund !== null) {
          rows.set(refundRowKey(line), {
            rowKey: refundRowKey(line), kind: "refund", direction: "in",
            values: line.refund.values, editable: line.refund.values.map(() => true),
            draggable: line.refund.values.map(() => true),
            line: { lineId: line.lineId, edited: line.refund.edited }, item: null,
          });
          order.push(refundRowKey(line));
        }
      }
    };
    const addItems = (items: ItemRowView[], group: string) => {
      if (collapsed.has(group)) return;
      for (const item of items) {
        if (item.record === null || item.suggestion) continue;
        rows.set(itemRowKey(item), {
          rowKey: itemRowKey(item), kind: "item", direction: item.kind === "wydatek" ? "out" : "in",
          values: item.months.map((month) => month.balanceMinor),
          editable: item.months.map((month) => month.shape === "empty" || month.shape === "payment"),
          draggable: item.months.map((month) => month.shape === "payment"),
          line: null, item: item.record,
        });
        order.push(itemRowKey(item));
      }
    };
    addLines(view.expenseLines, "expense-lines");
    addItems(view.expenseItems, "expense-items");
    addLines(view.inflowLines, "inflow-lines");
    addItems(view.inflowItems, "inflow-items");
    return { rows, order };
  }, [view, collapsed]);

  // ---- Selection, editing, dragging ----
  const [selected, setSelected] = useState<{ rowKey: string; month: number } | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const activeEdit = useRef<number | null>(null);

  /** The writes of a change to `months` of `row`, each to `valueOf(month)`, as typed or copied. */
  const changeOf = useCallback((row: EditRow, months: number[], valueOf: (month: number) => number, typed: boolean): { forward: Change; backward: Change } | null => {
    const cells = months.map((month) => cellId(row.rowKey, month));
    if (row.line !== null) {
      const { lineId, edited } = row.line;
      const before = months.map((month) => ({ month, value: row.values[month - 1] as number, edited: edited[month - 1] as boolean }));
      if (row.kind === "amount") {
        const forward: AmountPatch[] = months.map((month) => ({ month, amountMinor: valueOf(month), edited: true }));
        const backward: AmountPatch[] = before.map(({ month, value, edited: was }) => ({ month, amountMinor: value, edited: was }));
        const single = typed && months.length === 1;
        return {
          forward: {
            patch: { kind: "line", lineId, amounts: forward, refunds: [] },
            write: single
              ? { kind: "amount", lineId, month: months[0] as number, amountMinor: forward[0]!.amountMinor }
              : { kind: "months", lineId, amounts: forward, refunds: [] },
            cells,
          },
          backward: { patch: { kind: "line", lineId, amounts: backward, refunds: [] }, write: { kind: "months", lineId, amounts: backward, refunds: [] }, cells },
        };
      }
      const forward: RefundPatch[] = months.map((month) => ({ month, refundMinor: valueOf(month), refundEdited: true }));
      const backward: RefundPatch[] = before.map(({ month, value, edited: was }) => ({ month, refundMinor: value, refundEdited: was }));
      const single = typed && months.length === 1;
      return {
        forward: {
          patch: { kind: "line", lineId, amounts: [], refunds: forward },
          write: single
            ? { kind: "refund", lineId, month: months[0] as number, refundMinor: forward[0]!.refundMinor }
            : { kind: "months", lineId, amounts: [], refunds: forward },
          cells,
        },
        backward: { patch: { kind: "line", lineId, amounts: [], refunds: backward }, write: { kind: "months", lineId, amounts: [], refunds: backward }, cells },
      };
    }
    const item = row.item;
    if (item === null) return null;
    // Each covered month gets one payment of the amount: a month with none gains one, a month with
    // exactly one takes the amount (§4.10: typing into a month without a payment makes one). Undo
    // puts those months back as they were, and only those (round 3).
    const touched = new Set(months);
    const forward: ItemMonths = {
      itemId: item.id, months, payments: months.map((month) => ({ month, amountMinor: valueOf(month) })),
    };
    const backward: ItemMonths = {
      itemId: item.id, months, payments: item.payments.filter((payment) => touched.has(payment.month)),
    };
    return {
      forward: { patch: { kind: "item-months", ...forward }, write: { kind: "item-months", ...forward }, cells },
      backward: { patch: { kind: "item-months", ...backward }, write: { kind: "item-months", ...backward }, cells },
    };
  }, []);

  const startEdit = (rowKey: string, month: number, text?: string) => {
    const row = editRows.rows.get(rowKey);
    if (row === undefined || !row.editable[month - 1]) return;
    setSelected({ rowKey, month });
    const value = row.values[month - 1] as number;
    const empty = row.kind === "item" && row.item !== null && !row.item.payments.some((payment) => payment.month === month);
    const id = nextId.current++;
    activeEdit.current = id;
    setEditing({ id, rowKey, month, text: text ?? (empty ? "" : editText(value)), dirty: text !== undefined, invalid: false });
  };

  /** Ends the edit. `false` when what was typed is not an amount (the editor stays, marked). */
  const commit = (current: Editing): boolean => {
    if (activeEdit.current !== current.id) return true;
    const row = editRows.rows.get(current.rowKey);
    activeEdit.current = null;
    setEditing(null);
    if (row === undefined || !current.dirty || current.text.trim() === "") return true;
    const minor = parseTyped(current.text, row.direction, row.kind !== "item");
    if (minor === null) {
      activeEdit.current = current.id;
      setEditing({ ...current, invalid: true });
      return false;
    }
    const was = row.values[current.month - 1] as number;
    const hadPayment = row.item === null || row.item.payments.some((payment) => payment.month === current.month);
    if (minor === was && hadPayment) return true;
    const change = changeOf(row, [current.month], () => minor, true);
    if (change !== null) {
      record(change.forward, change.backward);
      // #229: one typed cell committed (a drag fill is `budget_grid_filled`).
      trackAction("budget_cell_typed", { row: row.kind === "amount" ? "line" : row.kind });
    }
    return true;
  };

  const move = (rowKey: string, month: number, delta: number, vertical: boolean) => {
    if (vertical) {
      const index = editRows.order.indexOf(rowKey);
      for (let at = index + delta; at >= 0 && at < editRows.order.length; at += delta) {
        const candidate = editRows.order[at] as string;
        if (editRows.rows.get(candidate)?.editable[month - 1]) {
          setSelected({ rowKey: candidate, month });
          return;
        }
      }
      return;
    }
    const row = editRows.rows.get(rowKey);
    if (row === undefined) return;
    for (let at = month + delta; at >= 1 && at <= 12; at += delta) {
      if (row.editable[at - 1]) {
        setSelected({ rowKey, month: at });
        return;
      }
    }
  };

  /** The next editable month of the row after `month` (before it, `backwards`): Tab's step. */
  const nextEditable = (rowKey: string, month: number, backwards: boolean): number | undefined => {
    const row = editRows.rows.get(rowKey);
    if (row === undefined) return undefined;
    const months = row.editable.flatMap((ok, index) => (ok ? [index + 1] : []));
    return backwards ? months.filter((m) => m < month).pop() : months.find((m) => m > month);
  };

  const onGridKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (editing !== null || selected === null) return;
    const { rowKey, month } = selected;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "Enter" || event.key === "F2") {
      event.preventDefault();
      startEdit(rowKey, month);
    } else if (/^[0-9,.\-−+]$/.test(event.key)) {
      event.preventDefault();
      startEdit(rowKey, month, event.key);
    } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      move(rowKey, month, event.key === "ArrowLeft" ? -1 : 1, false);
    } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      move(rowKey, month, event.key === "ArrowUp" ? -1 : 1, true);
    } else if (event.key === "Tab") {
      const next = nextEditable(rowKey, month, event.shiftKey);
      if (next !== undefined) {
        event.preventDefault();
        setSelected({ rowKey, month: next });
      }
    } else if (event.key === "Escape") {
      setSelected(null);
    }
  };

  const onEditorKey = (event: ReactKeyboardEvent<HTMLInputElement>, current: Editing) => {
    // Keys pressed while an IME composes (Android keyboards compose Latin text too) belong to the composition.
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      activeEdit.current = null;
      setEditing(null);
      gridRef.current?.focus({ preventScroll: true });
    } else if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      if (!commit(current)) return;
      gridRef.current?.focus({ preventScroll: true });
      if (event.key === "Tab") {
        const next = nextEditable(current.rowKey, current.month, event.shiftKey);
        if (next !== undefined) setSelected({ rowKey: current.rowKey, month: next });
      }
    }
  };

  const onCellPointerDown = (event: ReactPointerEvent<HTMLDivElement>, rowKey: string, month: number) => {
    const row = editRows.rows.get(rowKey);
    if (row === undefined || !row.editable[month - 1]) return;
    if (editing !== null && editing.rowKey === rowKey && editing.month === month) return;
    // An edit in another cell ends with its editor's blur, which this tap causes.
    // The phone (W1 note): a tap edits at once, with the numeric keyboard; no hover, no drag.
    if (event.pointerType === "touch") startEdit(rowKey, month);
    else setSelected({ rowKey, month });
  };

  // The handle (W1 `J8crt`): pointer capture on it, the covered month read from the cell under the
  // pointer, the copy made when the pointer is let go.
  const onHandleDown = (event: ReactPointerEvent<HTMLSpanElement>, rowKey: string, month: number) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag({ rowKey, from: month, to: month });
  };
  const onHandleMove = (event: ReactPointerEvent<HTMLSpanElement>) => {
    if (drag === null) return;
    const under = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-cell]");
    if (under === null || under === undefined || under.dataset.row !== drag.rowKey) return;
    const month = Number(under.dataset.month);
    if (Number.isInteger(month) && month !== drag.to) setDrag({ ...drag, to: month });
  };
  const onHandleCancel = () => setDrag(null);
  const onHandleUp = (event: ReactPointerEvent<HTMLSpanElement>) => {
    if (drag === null) return;
    const current = drag;
    setDrag(null);
    const row = editRows.rows.get(current.rowKey);
    if (row === undefined) return;
    const low = Math.min(current.from, current.to);
    const high = Math.max(current.from, current.to);
    const months: number[] = [];
    for (let month = low; month <= high; month++) {
      // An item's month with a refund or several payments is the item form's (AC57e): not copied into.
      if (month !== current.from && row.editable[month - 1]) months.push(month);
    }
    if (months.length === 0) return;
    const value = row.values[current.from - 1] as number;
    const change = changeOf(row, months, () => value, false);
    if (change === null) return;
    notePointerAction(event);
    const step = record(change.forward, change.backward);
    trackAction("budget_grid_filled", { months: countBucket(months.length) });
    setToast({ kind: "filled", text: filledToast(signed(value, row.direction), months), stepId: step.id });
  };

  const covered = (rowKey: string, month: number) => drag !== null && drag.rowKey === rowKey && month !== drag.from
    && month >= Math.min(drag.from, drag.to) && month <= Math.max(drag.from, drag.to)
    && (editRows.rows.get(rowKey)?.editable[month - 1] ?? false);

  // Hover (W1 note): the column is set on the grid as an attribute, without a render (`globals.css`).
  const onGridOver = (event: ReactMouseEvent<HTMLDivElement>) => {
    const col = (event.target as Element).closest<HTMLElement>("[data-col]")?.dataset.col ?? "";
    const grid = gridRef.current;
    if (grid !== null && grid.dataset.hc !== col) grid.dataset.hc = col;
  };
  const onGridLeave = () => {
    if (gridRef.current !== null) delete gridRef.current.dataset.hc;
  };

  // The phone scrolls the screen sideways under the pinned name column (W1 note). A figure that has
  // reached the column's edge is hidden whole, not cut to a sliver: on a scroll, the one month column
  // straddling the edge is found from the header row, and each figure in it whose left edge is under
  // the column gets `data-under-label` (`globals.css`, under 768 px only). As the hover, an attribute
  // set without a render.
  useEffect(() => {
    const grid = gridRef.current;
    if (grid === null || typeof window.matchMedia !== "function") return;
    const narrow = window.matchMedia("(width < 48rem)");
    let frame = 0;
    let hidden: HTMLElement[] = [];
    const update = () => {
      frame = 0;
      const under: HTMLElement[] = [];
      const header = grid.querySelector<HTMLElement>('[role="row"]');
      const edge = header?.querySelector("[data-plan-label]")?.getBoundingClientRect().right;
      if (narrow.matches && header !== null && edge !== undefined) {
        for (const column of header.querySelectorAll<HTMLElement>(":scope > [data-col]")) {
          const box = column.getBoundingClientRect();
          if (box.left >= edge || box.right <= edge) continue;
          for (const figure of grid.querySelectorAll<HTMLElement>(`[data-col="${column.dataset.col}"] > span`)) {
            const rect = figure.getBoundingClientRect();
            if (rect.width > 0 && rect.left < edge) under.push(figure);
          }
        }
      }
      for (const figure of hidden) if (!under.includes(figure)) delete figure.dataset.underLabel;
      for (const figure of under) figure.dataset.underLabel = "";
      hidden = under;
    };
    const schedule = () => {
      if (frame === 0) frame = window.requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    narrow.addEventListener("change", schedule);
    return () => {
      if (frame !== 0) window.cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      narrow.removeEventListener("change", schedule);
      for (const figure of hidden) delete figure.dataset.underLabel;
    };
  }, [view, collapsed, drobneOpen, editing]);

  // „Netto miesiąca” and „Narastająco” pinned to the window's bottom, with a shadow while rows
  // remain below them (AC57c): a sentinel after them tells when the grid's end is in view.
  const sentinel = useRef<HTMLDivElement>(null);
  const [pinned, setPinned] = useState(false);
  useEffect(() => {
    const element = sentinel.current;
    if (element === null) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry !== undefined) setPinned(!entry.isIntersecting && entry.boundingClientRect.top > 0);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const firstSuggestion = view.expenseItems.find((item) => item.suggestion) ?? view.inflowItems.find((item) => item.suggestion);

  // ---- Task E5: the panels, the suggestions, approval ----
  const [panel, setPanel] = useState<PanelState | null>(null);
  const [refusal, setRefusal] = useState<{ panel: string; message: string } | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);

  const openLine = (categoryId: string | null) => {
    setPanel({ kind: "line", categoryId });
    setRefusal(null);
  };
  const openItem = (target: ItemPanelTarget) => setPanel({ kind: "item", target });
  const closePanel = () => {
    setPanel(null);
    setRefusal(null);
  };
  const busy = (key: string) => ops.some((op) => op.change.key === key && (op.status === "pending" || op.status === "waiting"));

  /** Queues a panel's change; a refusal for good is said in the panel it came from. */
  const performSetting = (change: Omit<Change, "cells" | "onRefused">, onRefused?: (refusal: Refusal) => boolean) => {
    const here = panelKey(panel);
    setRefusal(null);
    perform({
      ...change,
      cells: [],
      onRefused: (refused) => {
        if (onRefused?.(refused) === true) return;
        setRefusal({ panel: here, message: refusalMessage(refused.reason, data.year) });
      },
    });
  };

  /** W4 again when the number of hand-edited months changed before the write went (BU052); none
   * left to overwrite: sent again at once, as W4 is not shown then (note `ingvZ`). W4 names the
   * months the refusal carries — the database's, read again with its count — not the screen's rows,
   * which the refusal does not refresh (round 2: the other member's hand edit made meanwhile). A
   * refusal without them (the re-read failed) names none, and its button counts the database's
   * number. */
  const askAgain = (
    refused: Refusal,
    lineId: string,
    dialogOf: (count: number, months: number[]) => Dialog,
    resend: (count: number) => void,
  ): boolean => {
    if (refused.reason !== "overwrites-changed" || refused.overwrites === undefined) return false;
    if (refused.overwrites === 0) {
      resend(0);
      return true;
    }
    setDialog(dialogOf(refused.overwrites, refused.months ?? []));
    return true;
  };

  const sendMode = (lineId: string, lineName: string, mode: LineMode, count: number, confirmedMonths: number[] = []) => {
    performSetting(
      {
        patch: { kind: "line-settings", lineId, mode },
        write: { kind: "mode", lineId, mode, confirmedOverwrites: count, confirmedMonths },
        key: lineKey(lineId),
      },
      (refused) => askAgain(refused, lineId, (again, months) => ({
        kind: "refill", reason: { kind: "mode", mode }, lineId, lineName, count: again, months, refund: null, counted: true,
      }), (again) => sendMode(lineId, lineName, mode, again)),
    );
  };
  const sendRefundedOn = (lineId: string, lineName: string, refund: LineRefund, count: number, confirmedMonths: number[] = []) => {
    performSetting(
      {
        // The refunded branch's months are the server's prefill: nothing to lay over them meanwhile.
        patch: { kind: "none" },
        write: {
          kind: "refunded-on", lineId, percent: refund.percent, delay: refund.delay, confirmedOverwrites: count, confirmedMonths,
        },
        key: lineKey(lineId),
      },
      (refused) => askAgain(refused, lineId, (again, months) => ({
        kind: "refill", reason: { kind: "refunded" }, lineId, lineName, count: again, months, refund, counted: true,
      }), (again) => sendRefundedOn(lineId, lineName, refund, again)),
    );
  };

  const onMode = (line: LineRowView, record: GridLineRecord, mode: LineMode) => {
    const { count, months } = overwritesOf(record.months);
    // §2: on the change the member makes — at once, or when the refill dialog is confirmed (`confirmRefill`).
    if (count === 0) { trackAction("budget_line_setting", { setting: "mode" }); sendMode(record.id, line.name, mode, 0); }
    else setDialog({ kind: "refill", reason: { kind: "mode", mode }, lineId: record.id, lineName: line.name, count, months, refund: null });
  };
  const onRefundedOn = (line: LineRowView, record: GridLineRecord, percent: number, delay: number) => {
    const { count, months } = overwritesOf(record.months);
    const refund = { percent, delay };
    if (count === 0) { trackAction("budget_line_setting", { setting: "refund" }); sendRefundedOn(record.id, line.name, refund, 0); }
    else setDialog({ kind: "refill", reason: { kind: "refunded" }, lineId: record.id, lineName: line.name, count, months, refund });
  };
  const onRefundedOff = (line: LineRowView) => {
    trackAction("budget_line_setting", { setting: "refund" });
    performSetting({
      patch: { kind: "line-settings", lineId: line.lineId, refund: null },
      write: { kind: "refunded-off", lineId: line.lineId },
      key: lineKey(line.lineId),
    });
  };
  const onRefundSettings = (line: LineRowView, percent: number, delay: number) => {
    trackAction("budget_line_setting", { setting: "refund" });
    performSetting({
      patch: { kind: "line-settings", lineId: line.lineId, refund: { percent, delay } },
      write: { kind: "refund-settings", lineId: line.lineId, percent, delay },
      key: lineKey(line.lineId),
    });
  };
  const onSide = (categoryId: string, side: Side) => {
    trackAction("budget_line_setting", { setting: "side" });
    performSetting({
      patch: { kind: "side", categoryId, side },
      write: { kind: "side", planId: data.planId, categoryId, side },
      key: sideKey(categoryId),
    });
  };
  const onDrobne = (categoryId: string, direction: "in" | "out") => {
    trackAction("budget_line_setting", { setting: direction === "in" ? "drobne_in" : "drobne_out" });
    return sendDrobne(categoryId, direction);
  };
  const sendDrobne = (categoryId: string, direction: "in" | "out") => performSetting({
    // Drobne's new amounts and the new line are the server's: nothing to lay over them meanwhile.
    patch: { kind: "none" },
    write: { kind: "drobne", planId: data.planId, categoryId, direction },
    key: drobneKey(categoryId),
  });

  const keep = (item: ItemRowView) => {
    if (item.record === null || busy(`keep:${item.itemId}`)) return;
    trackAction("budget_suggestion_decided", { decision: "kept" });
    perform({
      patch: { kind: "item", item: { ...item.record, suggestion: false } },
      write: { kind: "keep", itemId: item.itemId },
      cells: [],
      key: `keep:${item.itemId}`,
    });
  };
  const reject = (item: ItemRowView) => {
    if (item.record === null) return;
    const pins = new Map(data.panel?.pinCounts ?? []);
    setDialog({ kind: "reject", itemId: item.itemId, name: item.record.name, pinCount: pins.get(item.itemId) ?? 0 });
  };
  const confirmReject = (itemId: string) => {
    trackAction("budget_suggestion_decided", { decision: "rejected" });
    setDialog(null);
    perform({ patch: { kind: "remove-item", itemId }, write: { kind: "delete", itemId }, cells: [] });
    // Undo steps of a deleted item would save it again: they go with it.
    const other = (step: Step) => !(step.forward.write.kind === "item-months" && step.forward.write.itemId === itemId);
    setUndoStack((current) => current.filter(other));
    setRedoStack((current) => current.filter(other));
    if (panel?.kind === "item" && panel.target.kind === "edit" && panel.target.itemId === itemId) setPanel(null);
  };

  const openApprove = () => {
    const suggestions = [...view.expenseItems, ...view.inflowItems]
      .filter((item) => item.suggestion && item.record !== null)
      .map((item) => ({ id: item.itemId, name: (item.record as GridItemRecord).name }));
    setDialog({ kind: "approve", suggestions, changed: null, busy: false, error: null });
  };
  const confirmApprove = async (current: Extract<Dialog, { kind: "approve" }>) => {
    if (current.busy) return;
    const context = actionContext();
    setDialog({ ...current, busy: true, error: null });
    // What the member typed goes first: the baseline stores what is saved at approval (§8).
    await Promise.all([...chains.current.values()]);
    let outcome: Awaited<ReturnType<typeof approvePlan>>;
    try {
      outcome = await approvePlan({ planId: data.planId, expectedDiscarded: current.suggestions.length, confirmed: current.suggestions });
    } catch {
      outcome = { ok: false, reason: "save-failed" };
    }
    if (outcome.ok) {
      const device = window.matchMedia("(min-width: 768px)").matches ? "wide" : "phone";
      trackAction("budget_plan_approved", { suggestions_dropped: countBucket(outcome.discarded), device }, context);
      setDialog(null);
      return;
    }
    if (outcome.reason === "changed") {
      setDialog({
        kind: "approve",
        suggestions: outcome.suggestions,
        changed: { kept: outcome.kept.map((entry) => entry.name), deleted: outcome.deleted.map((entry) => entry.name) },
        busy: false,
        error: null,
      });
      return;
    }
    if (outcome.reason === "already-approved") {
      // The other member approved it: the screen's rows say so once they arrive (AC6).
      setDialog(null);
      return;
    }
    const error = outcome.reason === "not-found" ? "Tego planu już nie ma."
      : outcome.reason === "retry" ? "Nie udało się — spróbuj jeszcze raz."
        : "Nie zatwierdzono — sprawdź połączenie";
    setDialog({ ...current, busy: false, error });
  };

  const confirmRefill = (current: Extract<Dialog, { kind: "refill" }>) => {
    setDialog(null);
    // A dialog reopened by a refused write (`askAgain`) is the same change, already counted.
    if (!current.counted) trackAction("budget_line_setting", { setting: current.reason.kind === "mode" ? "mode" : "refund" });
    if (current.reason.kind === "mode") sendMode(current.lineId, current.lineName, current.reason.mode, current.count, current.months);
    else if (current.refund !== null) sendRefundedOn(current.lineId, current.lineName, current.refund, current.count, current.months);
  };

  const rowActions: RowActions = { openLine, openItem, keep, reject };
  const sides = useMemo(() => new Map(viewData.sides), [viewData]);
  const categoryNames = useMemo(() => new Map(data.categories.map((category) => [category.id, category.name])), [data]);

  const cellProps: CellContext = {
    selected, editing, failedCells, covered, editRows: editRows.rows,
    onPointerDown: onCellPointerDown,
    onDoubleClick: (rowKey, month) => startEdit(rowKey, month),
    onEditorChange: (text) => setEditing((current) => (current === null ? current : { ...current, text, dirty: true, invalid: false })),
    onEditorKey,
    // A click elsewhere ends the edit; what is not an amount is dropped then, not kept open.
    onEditorBlur: (current) => {
      if (commit(current)) return;
      activeEdit.current = null;
      setEditing(null);
    },
    onHandleDown, onHandleMove, onHandleUp, onHandleCancel,
  };

  const back = () => {
    if (window.history.length > 1) window.history.back();
    else navigate.push(BUDGET_PATH);
  };

  return (
    // `data-plan-screen`: hidden on the phone while the item form's category screen is open
    // (`globals.css`), as the app shell is on Pozycja's own screen.
    <main data-plan-screen="" className="mx-auto flex w-[1300px] md:w-[1440px] flex-col gap-4 px-10 pb-10">
      {/* Below the app's top band (`components/top-band.tsx`; 0 in a browser tab), which covers the status bar. */}
      <div className="flex items-center justify-between pt-[calc(var(--top-band)+18px)] pb-1.5">
        <div className="flex items-center gap-4">
          <Button variant="text" type="button" onClick={back} data-track="plan-back" className="text-ink! t-field! font-semibold!">
            <Icon name="chevron-left" size={20} />
            FinHub
          </Button>
          <h1 className="t-display font-bold whitespace-nowrap text-ink">Plan {data.year}</h1>
          {data.status === "approved" ? (
            <span className="rounded-sm bg-accent-soft px-2 py-[3px] t-caption font-semibold text-accent">zatwierdzony</span>
          ) : (
            <span className="rounded-sm bg-fill-muted px-2 py-[3px] t-caption font-semibold text-ink-muted">
              wersja robocza · zapisuje się na bieżąco
            </span>
          )}
          {data.years.length > 1 && (
            <nav aria-label="Rok planu" className="flex items-center gap-1">
              {data.years.map((year) => (
                <Link
                  key={year}
                  href={planGridHref(year)}
                  aria-current={year === data.year ? "page" : undefined}
                  data-track="plan-year"
                  className={year === data.year
                    ? "rounded-segment bg-surface px-2.5 py-1 t-small font-bold text-ink outline-1 -outline-offset-[0.5px] outline-card-line"
                    : "press rounded-segment px-2.5 py-1 t-small font-normal text-ink-muted"}
                >
                  {year}
                </Link>
              ))}
            </nav>
          )}
        </div>
        <div className="flex items-center gap-3">
          {view.suggestions > 0 && firstSuggestion !== undefined && (
            <Button variant="text"
              type="button"
              data-track="plan-suggestions"
              onClick={() => {
                trackAction("budget_suggestion_jumped");
                document.getElementById(`plan-row-${firstSuggestion.key}`)?.scrollIntoView({ block: "center" });
              }}
              // W1: the one „decide before approving” signal keeps its ground (/pm-cpo, wave B read).
              className="h-auto! gap-1.5 rounded-control bg-warning-bg px-2.5 py-1.5 t-small font-bold! text-warning-ink!"
            >
              <Icon name="lightbulb" size={16} />
              {view.suggestions} {polishPlural(view.suggestions, SUGGESTION_FORMS)} z {data.year - 1} do decyzji
            </Button>
          )}
          {/* W1 `fEdo8`: only on a draft — an approved plan is not offered approval again (AC6). */}
          {data.status === "draft" && (
            <Button variant="primary"
              type="button"
              data-track="plan-approve"
              onClick={openApprove}
              className="whitespace-nowrap"
            >
              Zatwierdź plan…
            </Button>
          )}
        </div>
      </div>

      <section aria-label="Podsumowanie roku" className="flex gap-3">
        <SummaryCard label="WYDATKI W ROKU" value={cardAmount(0 - view.grid.plannedExpenses.totalMinor)} tone="text-ink" />
        <SummaryCard label="WPŁYWY W ROKU" value={cardAmount(view.grid.plannedInflows.totalMinor)} tone="text-accent" />
        {/* W1: NETTO in ink and NAJSŁABSZY in ink-muted — no sign colours on the cards (/pm-cpo, wave B read). */}
        <SummaryCard label="NETTO W ROKU" value={cardAmount(view.grid.net.totalMinor)} tone="text-ink" />
        <SummaryCard
          label="NAJSŁABSZY MIESIĄC"
          value={`${MONTH_LABELS[view.weakest.month - 1]} · ${cardAmount(view.weakest.netMinor)}`}
          tone="text-ink-muted"
        />
      </section>

      <Card
        ref={gridRef}
        role="grid"
        aria-label={`Plan ${data.year}`}
        tabIndex={0}
        onKeyDown={onGridKey}
        onMouseOver={onGridOver}
        onMouseLeave={onGridLeave}
        className="plan-grid relative flex w-full flex-col overflow-clip focus-ring"
      >
        <HeaderRow />

        <GroupRow label="WYDATKI · LINIE" open={!collapsed.has("expense-lines")} onToggle={() => toggleGroup("expense-lines")} />
        {!collapsed.has("expense-lines") && (
          <LineList lines={view.expenseLines} cell={cellProps} drobneOpen={drobneOpen} previousYear={data.year - 1} actions={rowActions} />
        )}
        <TotalRow label="Linie razem" months={view.linesTotal.months.map((v) => 0 - v)} total={0 - view.linesTotal.total} />

        <GroupRow
          label="WYDATKI · POZYCJE"
          open={!collapsed.has("expense-items")}
          onToggle={() => toggleGroup("expense-items")}
          action={<NewItemButton onClick={() => openItem({ kind: "new", itemKind: "wydatek" })} />}
          sort={<ItemSort label="Sortuj pozycje wydatków" order={itemOrder} onPick={setItemOrder} />}
        />
        {!collapsed.has("expense-items") && <ItemList items={view.expenseItems} cell={cellProps} actions={rowActions} />}
        <TotalRow
          label="Pozycje razem"
          meta="bez propozycji"
          months={view.expenseItemsTotal.months.map((v) => 0 - v)}
          total={0 - view.expenseItemsTotal.total}
        />

        <GroupRow label="WPŁYWY" open={!collapsed.has("inflow-lines")} onToggle={() => toggleGroup("inflow-lines")} />
        {!collapsed.has("inflow-lines") && (
          <LineList lines={view.inflowLines} cell={cellProps} drobneOpen={drobneOpen} previousYear={data.year - 1} actions={rowActions} />
        )}
        {/* W1d note: the *wpływ* items' own block, with „+ Pozycja” (W5 as a *wpływ*) and its total —
            shown with no such item too, since „+ Pozycja” is how the first one is made (§4.10). */}
        <GroupRow
          label="WPŁYWY · POZYCJE"
          open={!collapsed.has("inflow-items")}
          onToggle={() => toggleGroup("inflow-items")}
          action={<NewItemButton onClick={() => openItem({ kind: "new", itemKind: "wplyw" })} />}
          sort={<ItemSort label="Sortuj pozycje wpływów" order={itemOrder} onPick={setItemOrder} />}
        />
        {!collapsed.has("inflow-items") && <ItemList items={view.inflowItems} cell={cellProps} actions={rowActions} />}
        {/* W1d `ykBpY`: this total carries no „bez propozycji” line. */}
        <TotalRow label="Pozycje razem" months={view.inflowItemsTotal.months} total={view.inflowItemsTotal.total} />

        {view.outsidePlan.length > 0 && (
          <>
            <GroupRow
              label={`POZA PLANEM · ${view.outsidePlan.length} ${polishPlural(view.outsidePlan.length, CATEGORY_FORMS)} · ${polishPlural(view.outsidePlan.length, COUNTS_FORMS)} w budżecie`}
              open={!collapsed.has(OUTSIDE_GROUP)}
              onToggle={() => toggleGroup(OUTSIDE_GROUP)}
            />
            {!collapsed.has(OUTSIDE_GROUP) && view.outsidePlan.map((category) => (
              // W1d `EdQZa`…: the name only, the months and the year empty — a *poza planem* category
              // has no line and no figure (AC12). Its slider icon opens W2, where its side moves back.
              <div key={category.categoryId} data-plan-row="" role="row" className="flex h-[30px] w-[1220px] md:w-[1360px] items-center border-b border-fill-muted bg-surface-tint">
                <Label className="bg-surface-tint gap-2" indent={52}>
                  <span className="truncate t-caption font-normal text-ink-muted">{category.name}</span>
                  <SettingsButton name={category.name} size={12} onClick={() => openLine(category.categoryId)} />
                </Label>
                {MONTH_LABELS.map((label, index) => <Figure key={label} month={index + 1} className="" />)}
                <div data-col="rok" className="h-full w-[96px] shrink-0" />
              </div>
            ))}
          </>
        )}

        <div className="sticky bottom-0 z-20 flex flex-col">
          <div
            data-plan-row=""
            className={`flex h-[44px] w-[1220px] md:w-[1360px] items-center border-t-[1.5px] border-accent bg-accent-soft ${pinned ? "shadow-sheet" : ""}`}
          >
            <Label className="bg-accent-soft">
              <span className="t-body font-bold text-ink">Netto miesiąca</span>
            </Label>
            {view.grid.net.months.map((value, index) => (
              <Figure key={index} month={index + 1} className={`t-body font-bold ${netTone(value)}`}>{gridAmount(value)}</Figure>
            ))}
            <YearFigure className={`t-body font-bold ${netTone(view.grid.net.totalMinor)}`}>{gridAmount(view.grid.net.totalMinor)}</YearFigure>
          </div>
          <div data-plan-row="" className="flex h-[38px] w-[1220px] md:w-[1360px] items-center bg-accent-soft">
            <Label className="bg-accent-soft">
              <span className="t-small font-semibold text-ink-muted">Narastająco</span>
            </Label>
            {view.grid.cumulativeNet.map((value, index) => (
              <Figure key={index} month={index + 1} className={`t-small ${netTone(value)}`}>{gridAmount(value)}</Figure>
            ))}
            {/* AC58: the cumulative row has no year total. */}
            <YearFigure className="t-small font-bold text-ink-muted">—</YearFigure>
          </div>
        </div>
        <div ref={sentinel} aria-hidden="true" className="h-px w-full" />
      </Card>

      <ul aria-label="Legenda" className="flex items-center gap-5">
        <li className="flex items-center gap-1.5 t-caption font-normal text-ink-muted">
          <span aria-hidden="true" className="size-1.5 rounded-full bg-new-ink" />
          wpisane ręcznie — zmiana trybu pyta, zanim nadpisze
        </li>
        <li className="flex items-center gap-1.5 t-caption font-normal text-ink-muted">
          <span aria-hidden="true" className="h-2.5 w-3.5 rounded-xs outline-2 -outline-offset-1 outline-accent" />
          edycja komórki: klik, wpisz, Enter / Tab
        </li>
        <li className="flex items-center gap-1.5 t-caption font-normal text-ink-muted">
          <Icon name="sliders-horizontal" size={12} />
          ustawienia linii: strona, tryb, zwrot, Drobne
        </li>
        <li className="flex items-center gap-1.5 t-caption font-normal text-ink-muted">
          <Icon name="lightbulb" size={12} className="text-warning-ink" />
          propozycja — nie liczy się, dopóki jej nie zachowasz
        </li>
      </ul>

      {/* The app's toast (`Toast`, `--color-toast`): a failed save, with „Ponów”, wins over the
          drag's „Skopiowano… · Cofnij”, which goes after four seconds. The failed one has no dwell: it
          stays while a write is failed. */}
      <div data-plan-toast>
        <ToastHost
        toast={
          anyFailed
            ? {
                id: "failed",
                message: "Nie zapisano — sprawdź połączenie",
                phase: "failed",
                retry: { track: "plan-retry", onRetry: retry },
                lasting: true,
              }
            : toast !== null
              ? { id: toast.stepId, message: toast.text, icon: "copy", onUndo: () => undo(toast.stepId) }
              : null
        }
        onDone={(id) => setToast((current) => (current?.stepId === id ? null : current))}
      />
      </div>

      {panel?.kind === "line" && (
        <LinePanel
          key={panelKey(panel)}
          year={data.year}
          categoryId={panel.categoryId}
          lines={[...view.expenseLines, ...view.inflowLines]}
          records={state.lines}
          sides={sides}
          members={data.members}
          nameOf={(categoryId) => categoryNames.get(categoryId) ?? ""}
          busy={busy}
          refusal={refusal !== null && refusal.panel === panelKey(panel) ? refusal.message : null}
          onClose={closePanel}
          onSide={onSide}
          onMode={onMode}
          onRefundedOn={onRefundedOn}
          onRefundedOff={onRefundedOff}
          onRefundSettings={onRefundSettings}
          onDrobne={onDrobne}
        />
      )}
      {panel?.kind === "item" && (
        <ItemPanel data={data} items={state.items} target={panel.target} onClose={closePanel} save={savePanelItem} />
      )}

      {dialog?.kind === "refill" && (
        <RefillDialog dialog={dialog} previousYear={data.year - 1} onClose={() => setDialog(null)} onConfirm={confirmRefill} />
      )}
      {dialog?.kind === "approve" && (
        <PlanDialog
          title={dialog.changed === null ? `Zatwierdzić plan ${data.year}?` : "Plan się zmienił — sprawdź jeszcze raz"}
          warning={dialog.changed === null ? null
            : changedLine(dialog.suggestions.map((entry) => entry.name), dialog.changed.kept, dialog.changed.deleted)}
          cancelLabel={dialog.changed === null ? "Wróć" : "Wróć do planu"}
          confirmLabel={approveLabel(dialog.suggestions.length)}
          busy={dialog.busy}
          error={dialog.error}
          track="plan-approve-confirm"
          onClose={() => setDialog(null)}
          onConfirm={() => void confirmApprove(dialog)}
        >
          {dialog.changed === null ? (
            <>
              <DialogText>
                Zapiszemy plan bazowy: wszystkie kwoty z tej chwili. Później możesz dalej zmieniać plan, a ekran miesiąca pokaże obok siebie plan bazowy i bieżący.
              </DialogText>
              {discardedLine(dialog.suggestions.map((entry) => entry.name)) !== null && (
                <DialogText tone="warning">{discardedLine(dialog.suggestions.map((entry) => entry.name))}</DialogText>
              )}
              <DialogText tone="ink">Zatwierdzenia nie da się cofnąć.</DialogText>
            </>
          ) : (
            <DialogText>Nic jeszcze nie zostało zatwierdzone. Zatwierdzenia nie da się cofnąć.</DialogText>
          )}
        </PlanDialog>
      )}
      {dialog?.kind === "reject" && (
        <DeleteConfirm
          name={dialog.name}
          pinCount={dialog.pinCount}
          busy={false}
          error={null}
          onConfirm={() => confirmReject(dialog.itemId)}
          onClose={() => setDialog(null)}
        />
      )}
    </main>
  );
}

/** W4 `xlHtZ`: before a re-prefill overwrites hand-edited months. The title and the button count the
 * months W4 names; the write carries the database's count (`dialog.count`). */
function RefillDialog({ dialog, previousYear, onClose, onConfirm }: {
  dialog: Extract<Dialog, { kind: "refill" }>;
  previousYear: number;
  onClose: () => void;
  onConfirm: (dialog: Extract<Dialog, { kind: "refill" }>) => void;
}) {
  const copy = refillCopy(dialog.reason, dialog.lineName, previousYear, dialog.months.length || dialog.count);
  return (
    <PlanDialog
      title={copy.title}
      cancelLabel="Anuluj"
      confirmLabel={copy.confirm}
      busy={false}
      error={null}
      track="plan-refill-confirm"
      onClose={onClose}
      onConfirm={() => onConfirm(dialog)}
    >
      <DialogText>{copy.body}</DialogText>
      {dialog.months.length > 0 && <DialogText tone="warning">{overwriteWarning(dialog.months)}</DialogText>}
    </PlanDialog>
  );
}

function SummaryCard({ label, value, tone }: { label: string; value: string; tone: string }) {
  return (
    <Card className="flex min-w-0 flex-1 flex-col gap-1 px-4 py-3">
      <span className="t-label font-bold uppercase whitespace-nowrap text-ink-muted">{label}</span>
      <span className={`t-display whitespace-nowrap ${tone}`}>{value}</span>
    </Card>
  );
}

// ---- Rows ----

/** The name column (W1: 280 px), pinned on a sideways scroll; its background must be opaque. Under
 * 768 px (the phone, which scrolls this screen sideways: W1 note) it is 140 px, so two or three
 * months show beside it, with a hairline on its edge for the months to pass under; a group row's
 * heading runs across its own empty months instead, so it draws none (`edge={false}`). */
function Label({ children, className = "bg-surface", indent = 16, edge = true }: {
  children?: ReactNode;
  className?: string;
  indent?: number;
  edge?: boolean;
}) {
  return (
    <div
      data-plan-label=""
      style={{ paddingLeft: indent }}
      className={`sticky left-0 z-10 flex h-full w-[140px] shrink-0 items-center gap-1.5 pr-2.5 md:w-[280px] ${
        edge ? "max-md:shadow-[inset_-1px_0_0_var(--color-card-line)]" : ""
      } ${className}`}
    >
      {children}
    </div>
  );
}

function Figure({ month, className, children }: { month: number; className: string; children?: ReactNode }) {
  return (
    <div data-col={month} className="flex h-full w-[82px] shrink-0 items-center justify-end gap-1 px-2.5">
      <span className={`whitespace-nowrap ${className}`}>{children}</span>
    </div>
  );
}

/** Net figures: approximately zero is muted, a loss is alarm, a gain is accent (AC63). */
function netTone(signedMinor: number): string {
  if (Math.abs(signedMinor) < 50) return "text-ink-muted";
  return signedMinor < 0 ? "text-alarm" : "text-accent";
}

function YearFigure({ className, children }: { className: string; children?: ReactNode }) {
  return (
    <div data-col="rok" className="flex h-full w-[96px] shrink-0 items-center justify-end bg-surface-tint pr-4 pl-2">
      <span className={`whitespace-nowrap ${className}`}>{children}</span>
    </div>
  );
}

// Pinned directly under the app's top band (`--top-band`; the top of the viewport in a browser tab).
function HeaderRow() {
  return (
    <div role="row" className="sticky top-[var(--top-band)] z-30 flex h-[34px] w-[1220px] md:w-[1360px] items-center border-b border-fill-muted bg-canvas">
      <Label className="bg-canvas" />
      {MONTH_LABELS.map((label, index) => (
        <Figure key={label} month={index + 1} className="t-meta font-bold text-ink-muted">{label}</Figure>
      ))}
      <YearFigure className="t-small font-bold text-ink-muted">Rok</YearFigure>
    </div>
  );
}

// AC65: groups remain independent and persist; ExpandGroup would close siblings and outside taps.
function GroupRow({ label, open, onToggle, action, sort }: {
  label: string;
  open: boolean;
  onToggle: () => void;
  action?: ReactNode;
  /** An item section's „Sortuj: …” (#214): at the right end of the months, beside the year column. */
  sort?: ReactNode;
}) {
  return (
    <div data-plan-row="" className={`${sort === undefined ? "" : "relative "}flex h-[30px] w-[1220px] md:w-[1360px] items-center border-b border-fill-muted bg-surface-tint`}>
      <Label className="bg-surface-tint" edge={false}>
        <Button variant="text" type="button" aria-expanded={open} data-track="plan-group" onClick={onToggle} className="text-ink-muted!">
          <Icon name={open ? "chevron-down" : "chevron-right"} size={16} className="text-ink-muted" />
          <span className="t-label uppercase whitespace-nowrap text-ink-muted">{label}</span>
        </Button>
      </Label>
      {MONTH_LABELS.map((label, index) => <Figure key={label} month={index + 1} className="" />)}
      {sort !== undefined && <div className="absolute top-0 right-[96px] flex h-full items-center pr-2.5">{sort}</div>}
      {action === undefined ? <YearFigure className="" /> : (
        // W1 `clLlh`: „+ Pozycja” sits in the year column of the group's header row.
        <div data-col="rok" className="flex h-full w-[96px] shrink-0 items-center justify-end bg-surface-tint px-1.5">{action}</div>
      )}
    </div>
  );
}

const ITEM_ORDERS: { order: ItemOrder; label: string }[] = [
  { order: "total", label: "suma" },
  { order: "first", label: "pierwsza płatność" },
  { order: "last", label: "ostatnia płatność" },
];

/**
 * „Sortuj: suma ▾” (#214): the item sections' order, in the header text's style (muted, its size),
 * opening a dropdown drawn under it, as the W5 month picker does on a wide screen
 * (`month-dropdown.tsx`). The choice is the screen's, shared by both sections. The cursor starts on
 * the chosen order; arrows, Home and End move it; Enter or a click picks; Escape closes the dropdown
 * and only it, focus back on the button; Tab leaves it for the button; a press outside closes it.
 * Keys it handles do not reach the grid's own key handler (`onGridKey`: arrows and digits move or
 * edit a cell), except the shortcuts with Cmd/Ctrl (undo and redo).
 */
function ItemSort({ label, order, onPick }: { label: string; order: ItemOrder; onPick: (order: ItemOrder) => void }) {
  const [open, setOpen] = useState(false);
  const holder = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const current = ITEM_ORDERS.find((entry) => entry.order === order)?.label ?? "suma";

  useEffect(() => {
    if (!open) return;
    list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
    const onPress = (event: PointerEvent) => {
      if (holder.current !== null && event.target instanceof Node && holder.current.contains(event.target)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", onPress);
    return () => document.removeEventListener("pointerdown", onPress);
  }, [open]);

  function close() {
    setOpen(false);
    button.current?.focus({ preventScroll: true });
  }

  function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    event.stopPropagation();
    if (!open) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        setOpen(true);
      }
      return;
    }
    const options = Array.from(list.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? []);
    const at = options.indexOf(document.activeElement as HTMLElement);
    let next: number | null = null;
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return;
    }
    if (event.key === "Tab") {
      // Leaves the dropdown for the button, as a select does.
      event.preventDefault();
      close();
      return;
    }
    if (event.key === "ArrowDown") next = Math.min(options.length - 1, at + 1);
    else if (event.key === "ArrowUp") next = Math.max(0, at - 1);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = options.length - 1;
    if (next === null) return;
    event.preventDefault();
    options[next]?.focus();
  }

  return (
    <div ref={holder} onKeyDown={onKeyDown} className="relative">
      <Button variant="text"
        ref={button}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        data-track="plan-item-sort"
        onClick={() => setOpen((was) => !was)}
        className="whitespace-nowrap text-ink-muted!"
      >
        <span>Sortuj: {current}</span>
        <Icon name="chevron-down" size={12} />
      </Button>
      {open && (
        <div
          ref={list}
          role="listbox"
          aria-label={label}
          className="absolute top-full right-0 z-30 mt-1 w-max min-w-[180px] overflow-y-auto overscroll-contain rounded-card border border-card-line bg-surface py-1 shadow-pop"
        >
          {ITEM_ORDERS.map((entry) => {
            const on = entry.order === order;
            return (
              <Button variant="text"
                key={entry.order}
                type="button"
                role="option"
                aria-selected={on}
                tabIndex={-1}
                onClick={() => {
                  onPick(entry.order);
                  close();
                }}
                className={`h-9 w-full justify-start! px-3 text-left whitespace-nowrap ${
                  on ? "bg-accent-soft font-bold text-accent" : "press font-normal text-ink"
                }`}
              >
                {entry.label}
              </Button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** „+ Pozycja” (W1 `ZuNFg`): opens W5. AC65: the 36 px Button cannot fit this fixed 30 px header. */
function NewItemButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      data-track="plan-new-item"
      onClick={onClick}
      className="press-accent flex items-center gap-1 rounded-sm bg-accent px-2 py-1 t-caption font-bold whitespace-nowrap text-white focus-ring"
    >
      <Icon name="plus" size={12} />
      Pozycja
    </button>
  );
}

/** The slider icon (W1 `Jr81r` 14 px on a line; W1c `k1RDj`, W1d `FoWKK` 11 px on a member or a
 * „Poza planem” category): opens the line panel (W2). */
function SettingsButton({ name, size, onClick }: { name: string; size: number; onClick: () => void }) {
  return (
    <Button variant="text"
      type="button"
      aria-label={`Ustawienia: ${name}`}
      data-track="plan-line-settings"
      onClick={onClick}
      className="-m-1.5 p-1.5 text-ink-muted!"
    >
      <Icon name="sliders-horizontal" size={size} />
    </Button>
  );
}

function TotalRow({ label, meta, months, total }: { label: string; meta?: string; months: number[]; total: number }) {
  return (
    <div data-plan-row="" className="-my-px flex h-[40px] w-[1220px] md:w-[1360px] items-center border-y border-line bg-fill-muted">
      <Label className="bg-fill-muted">
        <span className="flex flex-col gap-px">
          <span className="t-small font-bold whitespace-nowrap text-ink">{label}</span>
          {meta !== undefined && <span className="t-meta font-normal text-ink-muted">{meta}</span>}
        </span>
      </Label>
      {months.map((value, index) => (
        <Figure key={index} month={index + 1} className={`t-small font-bold ${Math.abs(value) < 50 ? "text-ink-muted" : "text-ink"}`}>
          {gridAmount(value)}
        </Figure>
      ))}
      <YearFigure className="t-small font-bold text-ink">{gridAmount(total)}</YearFigure>
    </div>
  );
}

interface CellContext {
  selected: { rowKey: string; month: number } | null;
  editing: Editing | null;
  failedCells: ReadonlySet<string>;
  covered: (rowKey: string, month: number) => boolean;
  editRows: ReadonlyMap<string, EditRow>;
  onPointerDown: (event: ReactPointerEvent<HTMLDivElement>, rowKey: string, month: number) => void;
  onDoubleClick: (rowKey: string, month: number) => void;
  onEditorChange: (text: string) => void;
  onEditorKey: (event: ReactKeyboardEvent<HTMLInputElement>, current: Editing) => void;
  onEditorBlur: (current: Editing) => void;
  onHandleDown: (event: ReactPointerEvent<HTMLSpanElement>, rowKey: string, month: number) => void;
  onHandleMove: (event: ReactPointerEvent<HTMLSpanElement>) => void;
  onHandleUp: (event: ReactPointerEvent<HTMLSpanElement>) => void;
  onHandleCancel: () => void;
}

/** One month cell of an editable row (W1: `FNrNH` selected, `bvaVS` covered by a drag). */
function Cell({ rowKey, month, cell, className = "", title, onOpen, children }: {
  rowKey: string;
  month: number;
  cell: CellContext;
  className?: string;
  title?: string;
  /** Task E5 (AC57e, §4.10): a month the item form edits — a click opens it (W5). */
  onOpen?: () => void;
  children?: ReactNode;
}) {
  const row = cell.editRows.get(rowKey);
  const editable = row?.editable[month - 1] ?? false;
  const isSelected = cell.selected?.rowKey === rowKey && cell.selected.month === month;
  const editing = cell.editing !== null && cell.editing.rowKey === rowKey && cell.editing.month === month ? cell.editing : null;
  const covered = cell.covered(rowKey, month);
  const failed = cell.failedCells.has(cellId(rowKey, month));
  const handle = isSelected && editing === null && (row?.draggable[month - 1] ?? false);
  return (
    <div
      data-col={month}
      data-cell=""
      data-row={rowKey}
      data-month={month}
      data-selected={isSelected ? "" : undefined}
      data-covered={covered ? "" : undefined}
      role="gridcell"
      aria-selected={isSelected}
      title={title}
      onPointerDown={editable ? (event) => cell.onPointerDown(event, rowKey, month) : undefined}
      onDoubleClick={editable ? () => cell.onDoubleClick(rowKey, month) : undefined}
      onClick={!editable && onOpen !== undefined ? onOpen : undefined}
      data-track={!editable && onOpen !== undefined ? "plan-item-cell" : undefined}
      className={`relative flex h-full w-[82px] shrink-0 items-center justify-end gap-1 px-2.5 ${
        isSelected ? "bg-surface outline-2 -outline-offset-1 outline-accent z-[5]"
          : covered ? "bg-accent-soft outline-1 -outline-offset-[0.5px] outline-accent" : ""
      } ${editable ? "cursor-cell" : onOpen !== undefined ? "cursor-pointer" : ""} ${className}`}
    >
      {editing !== null ? (
        <input
          autoFocus
          inputMode="decimal"
          aria-label={`${MONTH_LABELS[month - 1]}: kwota`}
          aria-invalid={editing.invalid}
          value={editing.text}
          onChange={(event) => cell.onEditorChange(event.target.value)}
          onKeyDown={(event) => cell.onEditorKey(event, editing)}
          onBlur={() => cell.onEditorBlur(editing)}
          // Started by a typed key: the caret after it, so the next key adds to it; else all selected.
          onFocus={(event) => {
            const input = event.currentTarget;
            if (editing.dirty) input.setSelectionRange(input.value.length, input.value.length);
            else input.select();
          }}
          // Field typography applies on every pointer type; the table keeps its in-cell editor (AC65).
          className={`w-full bg-transparent text-right t-field font-normal text-ink outline-none ${editing.invalid ? "underline decoration-warning-ink decoration-2 underline-offset-4" : ""}`}
        />
      ) : children}
      {failed && editing === null && <span aria-hidden="true" className="absolute right-2.5 bottom-1.5 left-2.5 h-0.5 bg-alarm" />}
      {handle && (
        <span
          role="presentation"
          onPointerDown={(event) => cell.onHandleDown(event, rowKey, month)}
          onPointerMove={cell.onHandleMove}
          onPointerUp={cell.onHandleUp}
          onPointerCancel={cell.onHandleCancel}
          className="absolute top-[32px] left-[76px] z-[6] size-[7px] cursor-crosshair touch-none bg-accent pointer-coarse:hidden outline-1 -outline-offset-[0.5px] outline-surface"
        />
      )}
    </div>
  );
}

const editedDot = <span aria-hidden="true" className="size-[5px] shrink-0 rounded-full bg-new-ink" />;

function LineList({ lines, cell, drobneOpen, previousYear, actions }: {
  lines: LineRowView[];
  cell: CellContext;
  drobneOpen: boolean;
  previousYear: number;
  actions: RowActions;
}) {
  const list = useRef<HTMLDivElement>(null);
  useReorderSlide(list, lines.map((line) => line.key));
  return (
    <div ref={list} className="flex flex-col">
      {lines.map((line) => (
        <div key={line.key} data-position={line.key} className="savings-move flex flex-col">
          <LineRows line={line} cell={cell} drobneOpen={drobneOpen} previousYear={previousYear} actions={actions} />
        </div>
      ))}
    </div>
  );
}

function LineRows({ line, cell, drobneOpen, previousYear, actions }: {
  line: LineRowView;
  cell: CellContext;
  drobneOpen: boolean;
  previousYear: number;
  actions: RowActions;
}) {
  const out = line.side === "wydatki";
  const rowKey = lineRowKey(line);
  return (
    <>
      <div id={`plan-row-${line.key}`} data-plan-row="" role="row" className="flex h-[38px] w-[1220px] md:w-[1360px] items-center border-b border-fill-muted">
        <Label>
          {line.kind === "drobne" && (
            <Button variant="text"
              type="button"
              aria-expanded={drobneOpen}
              aria-label={drobneOpen ? "Zwiń Drobne wydatki" : "Rozwiń Drobne wydatki"}
              data-track="plan-drobne"
              onClick={() => writeDrobne(!drobneOpen)}
              className="text-ink-muted!"
            >
              <Icon name={drobneOpen ? "chevron-down" : "chevron-right"} size={16} className="text-ink-muted" />
            </Button>
          )}
          <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${dotClass(line.group)}`} />
          <span className="flex min-w-0 flex-1 flex-col gap-px">
            <span className="truncate t-small font-semibold text-ink">{line.name}</span>
            <span className="truncate t-meta font-normal text-ink-muted">{line.meta}</span>
          </span>
          <SettingsButton name={line.name} size={16} onClick={() => actions.openLine(line.kind === "drobne" ? null : line.key)} />
        </Label>
        {line.amount.map((value, index) => (
          <Cell key={index} rowKey={rowKey} month={index + 1} cell={cell}>
            {line.amountEdited[index] && editedDot}
            <span className={`t-small font-normal whitespace-nowrap ${Math.abs(value) < 50 ? "text-ink-muted" : "text-ink"}`}>
              {gridAmount(out ? 0 - value : value)}
            </span>
          </Cell>
        ))}
        <YearFigure className={`t-small font-bold ${out ? "text-ink" : "text-accent"}`}>
          {gridAmount(out ? 0 - line.amountTotal : line.amountTotal)}
        </YearFigure>
      </div>
      {line.refund !== null && (
        <div data-plan-row="" role="row" className="flex h-[38px] w-[1220px] md:w-[1360px] items-center border-b border-fill-muted">
          <Label indent={34}>
            <span className="flex min-w-0 flex-col gap-px">
              <span className="t-caption font-normal text-ink-muted">↳ zwrot</span>
              <span className="truncate t-meta font-normal text-ink-muted">{line.refund.meta}</span>
            </span>
          </Label>
          {line.refund.values.map((value, index) => (
            <Cell key={index} rowKey={refundRowKey(line)} month={index + 1} cell={cell}>
              {line.refund!.edited[index] && editedDot}
              <span className={`t-small font-normal whitespace-nowrap ${Math.abs(value) < 50 ? "text-ink-muted" : "text-accent"}`}>
                {gridAmount(value)}
              </span>
            </Cell>
          ))}
          <YearFigure className="t-small font-bold text-accent">{gridAmount(line.refund.total)}</YearFigure>
        </div>
      )}
      {line.members !== null && drobneOpen && line.members.map((member) => (
        // W1c `m0of26`: names only, the months empty, the year before's total greyed (in no sum). The
        // slider icon opens the member's W2 panel, with „Wyjmij z Drobnych wydatków”.
        <div key={member.categoryId} data-plan-row="" role="row" className="flex h-[30px] w-[1220px] md:w-[1360px] items-center border-b border-fill-muted bg-surface-tint">
          <Label className="bg-surface-tint gap-2" indent={52}>
            <span className="truncate t-caption font-normal text-ink-muted">{member.name}</span>
            <SettingsButton name={member.name} size={12} onClick={() => actions.openLine(member.categoryId)} />
          </Label>
          {MONTH_LABELS.map((label, index) => <Figure key={label} month={index + 1} className="" />)}
          <div data-col="rok" className="flex h-full w-[96px] shrink-0 items-center justify-end px-2.5">
            {member.previousTotal !== null && (
              <span className="t-caption font-normal whitespace-nowrap text-ink-faint">
                {previousYear}: {gridAmount(0 - member.previousTotal)}
              </span>
            )}
          </div>
        </div>
      ))}
    </>
  );
}

function ItemList({ items, cell, actions }: { items: ItemRowView[]; cell: CellContext; actions: RowActions }) {
  const list = useRef<HTMLDivElement>(null);
  useReorderSlide(list, items.map((item) => item.key));
  return (
    <div ref={list} className="flex flex-col">
      {items.map((item) => (
        <div key={item.key} data-position={item.key} className="savings-move flex flex-col">
          <ItemRow item={item} cell={cell} actions={actions} />
        </div>
      ))}
    </div>
  );
}

function ItemRow({ item, cell, actions }: { item: ItemRowView; cell: CellContext; actions: RowActions }) {
  const out = item.kind === "wydatek";
  const rowKey = itemRowKey(item);
  const grey = item.suggestion;
  // A suggestion with its „Zachowaj · Odrzuć”: on a phone its label has three lines (the name, „propozycja z …”, the
  // two decisions), so the row is 52 px there instead of 38.
  const decides = grey && item.record !== null;
  // This plan's items open W5 by their name; a previous year's item (AC57d) belongs to that year's
  // plan and is not edited here.
  const open = item.record === null ? null : () => actions.openItem({ kind: "edit", itemId: item.itemId });
  return (
    <div id={`plan-row-${item.key}`} data-plan-row="" role="row" className={`flex h-[38px] ${decides ? "max-md:h-auto max-md:min-h-[52px] max-md:py-1" : ""} w-[1220px] md:w-[1360px] items-center border-b border-fill-muted`}>
      <Label>
        {grey ? (
          <Icon name="lightbulb" size={16} className="text-warning-ink" />
        ) : (
          // W1 `svdKJ`: a *wydatek* points out; W1d `eSQOl`: a *wpływ* points in (↙), as in B1.
          <Icon name={out ? "arrow-up-right" : "arrow-down-left"} size={16} className="text-ink-muted" />
        )}
        <span className="flex min-w-0 flex-1 flex-col gap-px">
          {open === null ? (
            <span className={`truncate t-small font-semibold ${grey ? "text-ink-muted" : "text-ink"}`}>{item.name}</span>
          ) : (
            <Button variant="text"
              type="button"
              data-track="plan-item-name"
              onClick={open}
              className="block! max-w-full truncate text-left text-ink! font-semibold!"
            >
              {item.name}
            </Button>
          )}
          {decides ? (
            // W1 `qjVIJ`: „propozycja z 2026 · Zachowaj · Odrzuć”. On a phone the label is too narrow for one line: the
            // decisions wrap together onto the second line, and a „·” shows only between items that share a line. The
            // dot is the left padding of the item it precedes; the inner row is pulled 12 px left of the clip, so an
            // item that starts a line has its dot outside the clip. Clipping is sideways only, so focus rings keep
            // their room above and below (and 4 px to the left, the outer padding).
            <span className="-ml-1 block min-w-0 overflow-x-clip pl-1 t-meta font-normal text-warning-ink">
              <span className="-ml-3 flex flex-wrap items-center">
                <span className="max-w-full truncate pl-3">{item.meta}</span>
                {/* The line's own size (t-meta 700 in warning-ink). Each decision is a whole item of its own, so a narrow
                    label wraps a decision onto the next line instead of cutting it (/pm-cpo, S.1 read: „Odrzu”). */}
                <span className="relative pl-3 whitespace-nowrap before:absolute before:left-[4.5px] before:content-['·']">
                  <button
                    type="button"
                    data-track="plan-suggestion-keep"
                    onClick={() => actions.keep(item)}
                    aria-label={`Zachowaj: ${item.name}`}
                    className="press-text t-meta font-bold text-warning-ink underline-offset-2 hover:underline focus-ring"
                  >
                    Zachowaj
                  </button>
                </span>
                <span className="relative pl-3 whitespace-nowrap before:absolute before:left-[4.5px] before:content-['·']">
                  <button
                    type="button"
                    data-track="plan-suggestion-reject"
                    onClick={() => actions.reject(item)}
                    aria-label={`Odrzuć: ${item.name}`}
                    className="press-text t-meta font-bold text-warning-ink underline-offset-2 hover:underline focus-ring"
                  >
                    Odrzuć
                  </button>
                </span>
              </span>
            </span>
          ) : (
            <span className={`truncate t-meta font-normal ${grey ? "text-warning-ink" : "text-ink-muted"}`}>{item.meta}</span>
          )}
        </span>
      </Label>
      {item.months.map((month, index) => {
        const value = out ? 0 - month.balanceMinor : month.balanceMinor;
        const refundOnly = month.shape === "refund";
        // A *wpływ*'s payment in accent (W1d `yj2od`), a *wydatek*'s in ink (W1 `kPRNG`).
        // A refund-only month: the pale green on a suggestion row only; a kept item is counted, so its refund
        // reads like a line's „↳ zwrot” cell (accent).
        const tone = refundOnly ? (grey ? "text-accent-faint" : "text-accent") : grey ? "text-ink-faint" : out ? "text-ink" : "text-accent";
        const title = month.shape === "mixed"
          ? `płatność ${gridAmount(signed(exactSum(month.paymentsMinor), out ? "out" : "in"))} · zwrot ${gridAmount(exactSum(month.refundsMinor))}`
          : undefined;
        return (
          <Cell
            key={index}
            rowKey={rowKey}
            month={index + 1}
            cell={cell}
            title={title}
            className={grey ? "bg-plan-suggestion" : ""}
            // AC57e, §4.10: a payment with a refund, or two payments, is the item form's.
            onOpen={open !== null && (month.shape === "mixed" || month.shape === "several") ? open : undefined}
          >
            {month.shape === "mixed" && <span aria-hidden="true" className="size-[5px] shrink-0 rounded-full bg-accent-faint" />}
            {month.shape !== "empty" && (
              <span className={`t-small font-normal whitespace-nowrap ${tone}`}>{gridAmount(value)}</span>
            )}
          </Cell>
        );
      })}
      <YearFigure className={`t-small font-bold ${grey ? "text-ink-faint" : out ? "text-ink" : "text-accent"}`}>
        {gridAmount(out ? 0 - item.totalMinor : item.totalMinor)}
      </YearFigure>
    </div>
  );
}

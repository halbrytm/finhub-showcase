"use client";

import { currentScreen, trackAction } from "@/lib/usage/actions";
import { rowContext } from "@/lib/usage/transaction";
import { useEffect, useState } from "react";
import { shortDateLabel } from "@shared/calendar.ts";
import { SUBLINE_MIXED_MERCHANT } from "@shared/categorise/toggle.ts";
import type { PickerChoices } from "@/lib/transakcje/category-choices";
import type { DrawerData } from "@/lib/transakcje/drawer";
import type { RowView } from "@/lib/transakcje/view";
import { screenIsQuiet } from "./room";
import { CategorySheet, SheetSummary, type SheetLoad, type SheetToggleRoom } from "./sheet";

// The category drawer of one transaction (spec §4.4, frames 04 and 05): the sheet (`sheet.tsx`)
// with the transaction's summary card and the "Zapamiętaj sprzedawcę" toggle.
//
// It opens at once with everything but the toggle (#119): the categories and the eight come with the
// screen (`choices`, read with its render), and the tick and the title come from the row it opens on —
// never from a request, so a tile is never ticked late. Only the toggle's state depends on what the
// row does not carry (its merchant's pairs and settings), and it is fetched from
// `GET /transakcje/kategorie`; until it arrives the sheet holds its room and holds a pick
// (`sheet.tsx`). A cash entry never has the toggle (§4.6, AC23: `drawerToggle` hides it for
// `origin = 'manual'`, which is exactly a row with no account, `transactions_origin_shape`), so its
// drawer asks for nothing. It decides nothing about what a pick writes: it says which category and
// whether the toggle is on, and the server's rules do the rest (`src/lib/transakcje/pick.ts`).

/** `quiet`: no finger was on the screen as the toggle arrived, nor in the 300 ms before — a hidden
 * toggle's room may then be given back (`room.tsx`). */
type Load = { kind: "loading" } | { kind: "ready"; data: DrawerData; quiet: boolean } | { kind: "failed" };

/** The toggle's room: its label, and one line of subline — the subline is never wrapped here
 * (/pm-cpo 2026-10-15), so the room never grows once the toggle has arrived. */
const TOGGLE_ROOM: SheetToggleRoom = {
  label: "Zapamiętaj sprzedawcę",
  subline: SUBLINE_MIXED_MERCHANT,
  oneLine: true,
};

/**
 * The category the row has now, ticked on the first paint: a cash entry carries its id (the
 * transaction's own, the remainder of a split one); any other row its category's name, which is
 * unique among categories (`categories_name_folded_key`). A retired category has no tile, so nothing is
 * ticked, as before.
 */
function currentCategoryOf(row: RowView, choices: PickerChoices): string | null {
  if (row.cash !== null) return row.cash.categoryId;
  if (row.categoryName === null) return null;
  return choices.categories.find((category) => category.name === row.categoryName)?.id ?? null;
}

export function CategoryDrawer({
  row,
  choices,
  onPick,
  onClose,
}: {
  row: RowView;
  /** The categories and the eight, as the screen's render read them. */
  choices: PickerChoices;
  /** Saves the pick: `null` when it was saved, the words to show when it was not. */
  onPick: (
    row: RowView,
    category: { id: string; name: string },
    remember: boolean,
  ) => Promise<string | null>;
  onClose: () => void;
}) {
  const cash = row.cash !== null;
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (cash) return;
    const controller = new AbortController();
    fetch(`/transakcje/kategorie?transakcja=${encodeURIComponent(row.id)}`, {
      signal: controller.signal,
    })
      .then((response) => {
        if (!response.ok) throw new Error(`drawer request answered ${response.status}`);
        return response.json() as Promise<DrawerData>;
      })
      .then((data) => setLoad({ kind: "ready", data, quiet: screenIsQuiet() }))
      .catch(() => {
        if (!controller.signal.aborted) setLoad({ kind: "failed" });
      });
    return () => controller.abort();
  }, [cash, row.id, attempt]);

  function retry() {
    setLoad({ kind: "loading" });
    setAttempt((held) => held + 1);
  }

  const sheetChoices = { ...choices, currentCategoryId: currentCategoryOf(row, choices) };
  let sheetLoad: SheetLoad;
  if (cash) {
    sheetLoad = { kind: "ready", choices: sheetChoices, toggle: null };
  } else if (load.kind === "ready") {
    const toggle = load.data.toggle;
    sheetLoad = {
      kind: "ready",
      choices: sheetChoices,
      toggle: toggle.visible
        ? { label: "Zapamiętaj sprzedawcę", subline: toggle.subline, defaultOn: toggle.defaultOn, oneLine: true }
        : null,
    };
  } else if (load.kind === "failed") {
    sheetLoad = { kind: "failed" };
  } else {
    sheetLoad = { kind: "partial", choices: sheetChoices };
  }

  return (
    <CategorySheet
      usageSheet="single"
      // #229: how it was opened (the details screen's „Zmień", or a badge on a list), and the row's context.
      usageExtra={{ opened_by: currentScreen() === "/transakcje/[id]" ? "details" : "badge", ...rowContext(row) }}
      title={row.categoryName === null ? "Kategoria transakcji" : "Zmiana kategorii"}
      summary={
        <SheetSummary
          title={row.title}
          amount={row.amount}
          meta={[shortDateLabel(row.resolvedDate), row.accountName, row.description]
            .filter((part) => part !== null && part !== "")
            .join(" · ")}
        />
      }
      load={sheetLoad}
      toggleRoom={cash ? null : TOGGLE_ROOM}
      roomCollapses={load.kind === "ready" && load.quiet}
      onRetry={retry}
      onChoose={async (category, remember, context) => {
        const source = cash ? "manual" : load.kind === "ready" ? load.data.currentCategorySource : null;
        const previous = cash ? row.cash?.categoryId : load.kind === "ready" ? load.data.currentCategoryId : null;
        const via = currentScreen() === "/transakcje/[id]" ? "details" : "single";
        const failure = await onPick(row, { id: category.id, name: category.name }, remember);
        if (failure === null && previous != null && previous !== category.id && source != null) {
          trackAction("category_changed", { previous_source: source, via, ...rowContext(row) }, context);
        }
        return failure;
      }}
      onClose={onClose}
    />
  );
}

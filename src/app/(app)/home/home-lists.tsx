"use client";

import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { CategoryDrawerProvider } from "@/components/category-drawer/provider";
import { ExpandChevron, ExpandGroup, ExpandItem } from "@/components/standard/expand";
import { trackAction } from "@/lib/usage/actions";
import type { PickerChoices } from "@/lib/transakcje/category-choices";
import { isHomeAddress, keepPlaceData, restorePlace, returningPlace, takeReturn } from "@/lib/place-memory";
import type { DaySectionView, HomeListsView } from "@/lib/home/view";
import { TransactionRow } from "../transakcje/transaction-row";

// Dziś and Wczoraj, each with its day net, then the five earlier days of the last seven that hold a
// row, each with its own net (smooth-small-fixes spec §4.5), then "Pokaż N nowe z wcześniejszych
// dni" (spec §4.1, AC7, AC8, AC13). The rows are job 1's `TransactionRow`, so the highlight, the hourglass of a
// pending hold and the badge that opens the category drawer are the same as on Transakcje.
//
// One provider for the whole of Home: one selection across every day list, one set of selection bars, one
// toast and undo (audit F3, #185). Its `scope` is the rows Home shows now — the earlier days only while the
// button has them expanded — so „Wszystkie bez kategorii" reaches exactly those, and the bulk drawer reads
// the months they are in.
//
// The button expands, in place, exactly the rows dated before those seven days that are new to this member, each under
// its own day header, and collapses them again. Which rows those are was decided on the server by
// the one "new" rule; nothing here knows the rule.
//
// Back to the same place (#117, `place-memory.ts`): a row's tap notes where Home is, with whether the
// earlier rows were expanded. Home coming back from the details („‹", the browser's Back) expands them
// again if they were, and puts the window where it was before the first paint. The page is rendered as
// it always is (each render is an opening, spec §6.2): only the window and the expanded state come back.

/** What Home keeps with its place. */
interface HomePlace {
  kind: "home";
  expanded: boolean;
}

function isHomePlace(data: unknown): data is HomePlace {
  return typeof data === "object" && data !== null && (data as { kind?: unknown }).kind === "home";
}

export function HomeLists({ lists, choices }: { lists: HomeListsView; choices: PickerChoices }) {
  // Coming back to where Home was left: decided once, as Home mounts.
  const [restored] = useState(() =>
    returningPlace((place) => isHomeAddress(place.href) && isHomePlace(place.data)),
  );
  const [expanded, setExpanded] = useState(() => {
    const data = restored?.data;
    return isHomePlace(data) && data.expanded;
  });
  const expandedNow = useRef(expanded);

  useLayoutEffect(() => {
    expandedNow.current = expanded;
  }, [expanded]);

  useLayoutEffect(() => keepPlaceData((): HomePlace => ({ kind: "home", expanded: expandedNow.current })), []);

  // Once, as Home mounts: every row is in the document by now.
  const placed = useRef(false);
  useLayoutEffect(() => {
    if (placed.current) return;
    placed.current = true;
    takeReturn();
    if (restored !== null) restorePlace(restored);
  }, [restored]);

  // Every row Home draws now, across its days.
  const scope = useMemo(
    () =>
      [lists.today, lists.yesterday, ...lists.week, ...(expanded ? lists.earlier : [])].flatMap((day) => day.rows),
    [lists, expanded],
  );

  return (
    <CategoryDrawerProvider query="home" choices={choices} render={lists} scope={scope}>
      <div data-sections className="flex flex-col gap-(--space-20)">
        <DaySection day={lists.today} />
        <DaySection day={lists.yesterday} />
        {lists.week.map((day) => (
          <DaySection key={day.date} day={day} />
        ))}
        {lists.earlierButton !== null && (
          // The Expand primitive, controlled: the place memory, the selection `scope` and the usage event read
          // `expanded`. It stays open until its own trigger (`closeOnOutside={false}`), and its rows are absent
          // from the document while it is closed.
          <ExpandGroup closeOnOutside={false}>
            <ExpandItem
              id="home-earlier"
              open={expanded}
              onOpenChange={(open) => {
                trackAction("home_earlier_toggled", { open });
                setExpanded(open);
              }}
              indent={false}
              keepMounted={false}
              head={({ triggerProps }) => (
                <button
                  {...triggerProps}
                  className="press focus-ring flex w-full items-center justify-between gap-2 rounded-card border border-new-ink bg-new-bg px-4 py-3 t-body font-semibold text-new-ink"
                >
                  <span className="flex items-center gap-2.5">
                    <span aria-hidden="true" className="size-[7px] rounded-full bg-new-ink" />
                    {lists.earlierButton}
                  </span>
                  <ExpandChevron />
                </button>
              )}
            >
              <div className="flex flex-col gap-(--space-20) pt-(--space-20)">
                {lists.earlier.map((day) => (
                  <DaySection key={day.date} day={day} />
                ))}
              </div>
            </ExpandItem>
          </ExpandGroup>
        )}
      </div>
    </CategoryDrawerProvider>
  );
}

function DaySection({ day }: { day: DaySectionView }) {
  return (
    <section aria-label={day.label} data-day={day.date} className="flex flex-col gap-2">
      <div className="flex items-end justify-between border-b border-line pb-2">
        <h2 className="t-meta font-bold tracking-[0.8px] whitespace-nowrap text-ink-muted uppercase">
          {day.label}
        </h2>
        {day.net !== null && (
          <span className="t-caption font-semibold whitespace-nowrap text-ink-muted">{day.net.text}</span>
        )}
      </div>
      {day.empty !== null ? (
        <p className="t-small py-1 text-ink-muted">{day.empty}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {day.rows.map((row) => (
            <TransactionRow key={row.id} row={row} />
          ))}
        </ul>
      )}
    </section>
  );
}

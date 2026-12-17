"use client";

import { IconGeometry } from "@/components/icons";

import Link from "@/components/nav-link";
import { useNavigate } from "@/components/navigation-provider";
import { useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { shortDateLabel } from "@shared/calendar.ts";
import { restorePlace, returningPlace, rememberPlace, takeReturn } from "@/lib/place-memory";
import { ACCOUNT_STRIP } from "@/components/account-strip";
import { tintClasses } from "@/components/category-drawer/colours";
import { useCategoryDrawer } from "@/components/category-drawer/provider";
import { PairedWithLine } from "@/components/paired-with";
import { RowAmount } from "@/components/row-amount";
import type { RowView } from "@/lib/transakcje/view";

// "Bez kategorii w tym miesiącu" (spec §4.7, frame 13): the first few rows of a past month that
// still lack a category, each with the badge that opens the same category drawer as on Transakcje,
// so the month can be put right without leaving the screen. A pick re-renders the page (the
// server action refreshes it), so the row leaves the list and the checklist above ticks itself; the
// drawer's toast is the confirmation.
//
// Rows are drawn through the drawer's provider (`apply`), as on Transakcje, so that a row whose
// category has just been picked shows it until the server's own copy arrives. Selection mode
// (a long press) belongs to the Transakcje list; here a row is only a row and a badge.
//
// A client component for the drawer's sake. Everything it draws arrives as text.

// The badge is 24 px high, as the frame draws it, and a thumb needs more: an invisible margin
// around it is part of the button, so the tap lands on the badge without the badge growing.
const HIT_AREA = "relative after:absolute after:-inset-x-1 after:-inset-y-2.5 after:content-['']";

export function UncategorisedList({
  anchorId,
  count,
  rows,
  moreLabel,
  moreHref,
}: {
  /** The id the checklist's uncategorised item links to. */
  anchorId: string;
  /** The month's whole count, not the preview's. */
  count: number;
  /** The first rows of the list, newest first. */
  rows: RowView[];
  /** "+ 4 kolejne ›", or `null` when the rows shown are all there are. */
  moreLabel: string | null;
  /** Transakcje, for this month, with Bez kategorii on. */
  moreHref: string;
}) {
  // Coming back from a row's details to where Miesiąc was left (#117, audit F30): decided once, as the
  // screen mounts. Only a return to this screen's own address (`/miesiac`, any month) is taken.
  const [restored] = useState(() => returningPlace((place) => place.href.split("?")[0] === "/miesiac"));
  const placed = useRef(false);
  useLayoutEffect(() => {
    if (placed.current) return;
    placed.current = true;
    takeReturn();
    if (restored !== null) restorePlace(restored);
  }, [restored]);

  return (
    <section id={anchorId} aria-labelledby="bez-kategorii-title" className="flex scroll-mt-4 flex-col gap-(--space-12)">
      <div className="flex items-end justify-between">
        <h2 id="bez-kategorii-title" className="t-headline text-ink">
          Bez kategorii w tym miesiącu
        </h2>
        <span className="t-caption font-bold text-accent">{count}</span>
      </div>
      <ul className="flex flex-col gap-2">
        {rows.map((row) => (
          <UncategorisedRow key={row.id} row={row} />
        ))}
      </ul>
      {moreLabel !== null && (
        <Link
          href={moreHref}
          data-track="month-uncategorised"
          usage={{ name: "miesiac_link_opened", props: { target: "bez_kategorii" } }}
          className="press-text self-start py-1 t-small font-bold text-accent focus-ring"
        >
          {moreLabel}
        </Link>
      )}
    </section>
  );
}

function UncategorisedRow({ row }: { row: RowView }) {
  const drawer = useCategoryDrawer();
  const navigate = useNavigate();
  const shown = drawer.apply(row);
  // A tap on the row outside its controls opens the details (job 2, AC21); the badge is a button
  // and keeps opening the drawer. Back returns to this month.
  function onClick(event: MouseEvent<HTMLLIElement>) {
    if (event.defaultPrevented) return;
    if ((event.target as Element).closest("button, a") !== null) return;
    const here = `${window.location.pathname}${window.location.search}`;
    // Opening the details clears „new" (spec §4.6): recorded for the lists drawn on return (Back); nothing repaints before the details appear.
    drawer.markOpened(row.id);
    // „‹ Miesiąc" and the browser's Back come back to this place on the screen (#117).
    rememberPlace(here);
    navigate.push(`/transakcje/${row.id}?wroc=${encodeURIComponent(here)}`);
  }
  return (
    <li
      // How the screen finds its rows when it comes back to its place (`ROW_ATTRIBUTE`, #117).
      data-row-id={row.id}
      onClick={onClick}
      className={`press-row flex items-start gap-2.5 rounded-control border-l-[3px] bg-surface px-3 py-2.5 ${ACCOUNT_STRIP[shown.accountColour]}`}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-[5px]">
        <div className="t-body font-semibold break-words text-ink">{shown.title}</div>
        <PairedWithLine name={shown.pairedWith} />
        <div className="flex items-center gap-[7px]">
          {shown.categoryName === null || shown.colorGroup === null ? (
            <button
              type="button"
              aria-haspopup="dialog"
              onClick={() => drawer.open(shown)}
              className={`press ${HIT_AREA} focus-ring flex shrink-0 items-center gap-1 rounded-full border border-accent bg-surface px-[9px] py-1 t-meta font-bold text-accent`}
            >
              <svg
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="3"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <IconGeometry name="plus" />
              </svg>
              Bez kategorii
            </button>
          ) : (
            <button
              type="button"
              aria-haspopup="dialog"
              onClick={() => drawer.open(shown)}
              className={`press ${HIT_AREA} focus-ring flex max-w-[70%] shrink-0 items-center gap-1 rounded-full px-[9px] py-1 t-meta font-semibold ${tintClasses(shown.colorGroup)}`}
            >
              <span className="min-w-0 truncate">{shown.categoryName}</span>
            </button>
          )}
          <span className="truncate t-meta text-ink-muted">
            {shortDateLabel(shown.resolvedDate)} · {shown.accountName}
          </span>
        </div>
      </div>
      <RowAmount amount={shown.amount} pending={shown.pending} className="t-body font-bold" />
    </li>
  );
}

"use client";

import { useState, useSyncExternalStore } from "react";
import Link from "@/components/nav-link";
import { trackAction } from "@/lib/usage/actions";
import { dotClass } from "@/components/category-drawer/colours";
import { PINNED_BAR_HEIGHT_PX } from "@/lib/transakcje/stream-ui";
import type { LineRow, LineSection, OneOffRow } from "@/lib/budget/screen";
import { Button } from "@/components/standard/button";
import { Card } from "@/components/standard/card";
import { ExpandChevron, ExpandGroup, ExpandItem } from "@/components/standard/expand";

// One section of lines (frame B1 `N2fFL5` „WYDATKI · LINIE”, `X2ASqO` „WPŁYWY · LINIE”): plan,
// actual and what is left per line (§4.8), the „jednorazowe” rows under their category (§4.6,
// AC40), Drobne expandable into each member's actual (AC53; collapsed by default, every member
// shown), and the lines planned 0 with no movement behind „+ n linii bez ruchu”. A line opens
// Transakcje for its category and month; a „jednorazowe” row opens the transaction (frame-review
// note on `Ht7Ah`). Nothing here computes a figure.
//
// Package 6: the column „Bilans” (AC4, once „Zostało”/„Brakuje”); the column header row sticks to
// the top of the screen — under the month row's pinned bar (owner, 2026-10-28) — while its card
// scrolls and leaves with the card's end (AC5: `sticky` inside the card, which is its containing block); „+ n linii bez ruchu”, once expanded, stays expanded for
// that month (AC6) until „Zwiń” at the section's end collapses it (AC7).

const NUMBER = "shrink-0 text-right whitespace-nowrap";

// AC6: the sections expanded, by month, for the app session — this module's lifetime in the
// browser, so a client navigation away and back (back button, swipe) keeps them and a reload does
// not. Written only from a tap, so the server's copy of the module stays empty and the server
// renders every section collapsed (`getServerSnapshot`); hydration then takes the browser's.
const expandedSections = new Set<string>();
const expandedListeners = new Set<() => void>();

function subscribeExpanded(listener: () => void): () => void {
  expandedListeners.add(listener);
  return () => expandedListeners.delete(listener);
}

function setSectionExpanded(key: string, expanded: boolean) {
  if (expanded) expandedSections.add(key);
  else expandedSections.delete(key);
  for (const listener of expandedListeners) listener();
}

// The pinned header and the top band (owner, 2026-10-28): the status bar is covered by the app's one
// top band (`components/top-band.tsx`), and the month row above this card collapses into its pinned
// bar under the band (`budzet/header.tsx`); the header is pinned directly under that bar, opaque. The
// card is far below the month row, so whenever the header reaches the top the bar is showing.
function Columns() {
  return (
    <div aria-hidden="true" className="sticky z-10 flex gap-1 bg-surface pt-2 pb-1 t-meta font-semibold text-ink-muted" style={{ top: `calc(var(--top-band) + ${PINNED_BAR_HEIGHT_PX}px)` }}>
      <span className="min-w-0 flex-1" />
      <span className={`${NUMBER} min-w-[62px]`}>Plan</span>
      <span className={`${NUMBER} min-w-[66px]`}>Faktycznie</span>
      <span className={`${NUMBER} min-w-[60px]`}>Bilans</span>
    </div>
  );
}

function Numbers({ plan, actual, remaining, over, above = false, small = false }: {
  plan: string; actual: string; remaining: string; over: boolean; above?: boolean; small?: boolean;
}) {
  return (
    <>
      <span className={`${NUMBER} min-w-[62px] ${small ? "t-caption" : "t-small"} font-semibold text-ink-muted`}>{plan}</span>
      <span className={`${NUMBER} min-w-[66px] ${small ? "t-caption" : "t-small"} font-semibold text-ink`}>{actual}</span>
      <span className={`${NUMBER} min-w-[60px] t-caption font-semibold ${over ? "text-alarm" : above ? "text-accent" : "text-ink-muted"}`}>{remaining}</span>
    </>
  );
}

function OneOff({ row }: { row: OneOffRow }) {
  return (
    <Link href={row.href} data-track="budget-one-off" className="press flex items-center gap-1 py-1.5 pl-3.5">
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="t-caption font-semibold text-ink-muted">{row.label}</span>
        <span className="t-meta text-ink-muted">{row.meta}</span>
      </span>
      <Numbers plan="" actual={row.actual} remaining="" over={false} small />
    </Link>
  );
}

function Name({ line, expandable = false }: { line: LineRow; expandable?: boolean }) {
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
      <span className="flex items-center gap-[5px]">
        <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${dotClass(line.group)}`} />
        <span className="t-body font-semibold break-words text-ink">{line.name}</span>
        {expandable && <ExpandChevron className="text-ink-muted" />}
      </span>
      {line.meta !== null && (
        <span className="t-meta text-ink-muted">{line.meta}</span>
      )}
    </span>
  );
}

function Line({ line, arrive = false }: { line: LineRow; arrive?: boolean }) {
  const numbers = <Numbers plan={line.plan} actual={line.actual} remaining={line.remaining} over={line.over} above={line.above} />;
  const row = `border-t border-line first:border-t-0${arrive ? " arrive" : ""}`;
  if (line.members === null) {
    return (
      <li className={row}>
        <Link href={line.href ?? "#"} data-track="budget-line" className="press flex items-center gap-1 py-2.5">
          <Name line={line} />
          {numbers}
        </Link>
        {line.oneOffs.map((row) => <OneOff key={row.key} row={row} />)}
      </li>
    );
  }
  return (
    <li className={row}>
      <ExpandItem
        head={({ open, triggerProps }) => (
          <button
            {...triggerProps}
            data-track="budget-drobne"
            onClick={() => {
              trackAction("budget_detail_toggled", { what: "drobne", open: !open });
              triggerProps.onClick();
            }}
            className="press flex w-full items-center gap-1 py-2.5 text-left"
          >
            <Name line={line} expandable />
            {numbers}
          </button>
        )}
      >
        <ul className="flex flex-col">
          {line.members.map((member) => (
            <li key={member.key}>
              <Link href={member.href} data-track="budget-line" className="press flex items-center gap-1 py-1.5 pl-3.5">
                <span className="min-w-0 flex-1 t-caption font-semibold break-words text-ink-muted">{member.name}</span>
                <Numbers plan="" actual={member.actual} remaining="" over={false} small />
              </Link>
            </li>
          ))}
        </ul>
      </ExpandItem>
      {line.oneOffs.map((row) => <OneOff key={row.key} row={row} />)}
    </li>
  );
}

export function LinesCard({ title, section, month }: {
  title: string;
  section: LineSection;
  /** The month shown (`YYYY-MM`): AC6 remembers the expanded section per month. */
  month: string;
}) {
  const storeKey = `${title}|${month}`;
  const all = useSyncExternalStore(
    subscribeExpanded,
    () => expandedSections.has(storeKey),
    () => false,
  );
  // The revealed lines fade in (`.arrive`, opacity, none under reduced motion) only when a tap
  // reveals them, not when the section comes back expanded.
  const [tapped, setTapped] = useState(false);
  const hiddenKeys = new Set(section.hidden.map((line) => line.key));
  const lines = all ? section.all : section.shown;
  const expandable = section.hiddenLabel !== null;
  return (
    <section aria-label={title} className="flex flex-col gap-(--space-8)">
      <h2 className="t-label text-ink-muted">{title}</h2>
      {lines.length > 0 && (
        <Card className="px-3 py-0.5">
          <Columns />
          <ExpandGroup>
            <ul className="flex flex-col">
              {lines.map((line) => <Line key={line.key} line={line} arrive={tapped && hiddenKeys.has(line.key)} />)}
            </ul>
          </ExpandGroup>
        </Card>
      )}
      {expandable && !all && (
        <Button
          variant="text"
          data-track="budget-hidden-lines"
          onClick={() => {
            trackAction("budget_detail_toggled", { what: "hidden_lines", open: true });
            setTapped(true);
            setSectionExpanded(storeKey, true);
          }}
          className="self-start"
        >
          {section.hiddenLabel}
        </Button>
      )}
      {expandable && all && (
        <Button
          variant="text"
          data-track="budget-hidden-lines-collapse"
          onClick={() => {
            trackAction("budget_detail_toggled", { what: "hidden_lines", open: false });
            setTapped(false);
            setSectionExpanded(storeKey, false);
          }}
          className="self-start"
        >
          Zwiń
        </Button>
      )}
    </section>
  );
}

"use client";

import { trackAction } from "@/lib/usage/actions";
import Link from "@/components/nav-link";
import { useRouter } from "next/navigation";
import { useLayoutEffect, useState } from "react";
import { Button } from "@/components/standard/button";
import { ExpandChevron, ExpandGroup, ExpandItem, useExpandItem } from "@/components/standard/expand";
import { dotClass } from "@/components/category-drawer/colours";
import type { FigureLine } from "@/lib/miesiac/view";
import { Chevron, LINE_BASE, PressedLayer } from "./line-parts";

// The list under "Gdzie idą pieniądze" (#95, frames M1 `Li5wi` and M2 `c7n0y`, spec §4.2–4.3).
// Every line is a link to Transakcje for its category, except "Pozostałe kategorie (k)": that one
// is a button that expands its k categories in place, under it, and ends the list with "Zwiń".
//
// The open state lives in the Expand primitive's group (`components/standard/expand.tsx`): nothing
// stores it, so a page that is opened (or
// whose month is switched, the page keys this component by month) starts collapsed (AC8). Leaving
// for another tab does not unmount the page: Next hides it (React `<Activity>`, `display: none`) and
// keeps its state, so the open list would be back on the return (AC8, "tab re-entry"). The layout
// effect's cleanup runs when Activity hides the tree, synchronously and before it is hidden, and
// closes the list (the group is remounted, which is closed): no flash of the open list on return (node_modules/next/dist/docs/01-app/02-guides/
// preserving-ui-state.md, "Expandable UI"). The effect has no other job.
//
// That is not enough on its own, measured (round 3, WebKit, trace): tapping the Transakcje tab and
// at once the Miesiąc tab never hides this page. The second tap supersedes the first navigation
// before it commits, so this tree is neither hidden nor unmounted and keeps `open`, with no cleanup
// run. A tap on a tab is a push navigation, and Next gives the page a fresh `router.bfcacheId` for
// it (search-param navigation, `router.refresh()` and back/forward keep the id), so the state lives
// in `Lines`, keyed by that id: every arrival by a tab starts collapsed, a refresh after a pick
// does not collapse it, a month switch is `key={month}` in the page. The
// member lines come ready from the view (`FigureLine.members`), outside the bar's lines, so
// expanding or collapsing changes no figure and not the bar (AC7).

const MEMBERS_ID = "pozostale-kategorie";

export function ExpenseLines({ lines }: { lines: FigureLine[] }) {
  const { bfcacheId } = useRouter();
  return <Lines key={bfcacheId} lines={lines} />;
}

function Lines({ lines }: { lines: FigureLine[] }) {
  // The Expand group holds its own open state, so closing it from outside is a fresh mount of the group.
  const [generation, setGeneration] = useState(0);

  useLayoutEffect(() => {
    return () => setGeneration((was) => was + 1);
  }, []);

  return (
    <ExpandGroup key={generation}>
      <ul className="flex flex-col">
        {lines.map((line) => (
          <li key={line.key} className="border-b border-line last:border-b-0">
            {line.members === null ? (
              <Link
                href={line.href ?? "#"}
                data-track="month-category"
                usage={{ name: "miesiac_link_opened", props: { target: line.key === "uncategorised" ? "bez_kategorii" : "category" } }}
                className={`${LINE_BASE} flex gap-[9px] py-2`}
              >
                <PressedLayer />
                <LineBody line={line} />
                <span className="pt-[3px] text-ink-muted">
                  <Chevron />
                </span>
              </Link>
            ) : (
              <ExpandItem
                head={({ open, triggerProps }) => (
                  <button
                    {...triggerProps}
                    data-track="month-expand"
                    onClick={() => {
                      if (!open) trackAction("miesiac_link_opened", { target: "pozostale_expand" });
                      triggerProps.onClick();
                    }}
                    className={`${LINE_BASE} flex w-full gap-[9px] py-2 text-left`}
                  >
                    <PressedLayer />
                    <LineBody line={line} bold={open} />
                    <span className={`pt-[3px] ${open ? "text-accent" : "text-ink-muted"}`}>
                      <ExpandChevron />
                    </span>
                  </button>
                )}
              >
                <MemberLines members={line.members} />
              </ExpandItem>
            )}
          </li>
        ))}
      </ul>
    </ExpandGroup>
  );
}

/** What opens under "Pozostałe kategorie": the k categories and "Zwiń". */
function MemberLines({ members }: { members: NonNullable<FigureLine["members"]> }) {
  const item = useExpandItem();
  return (
    <div id={MEMBERS_ID}>
      <ul className="flex flex-col">
        {members.map((member) => (
          <li key={member.key}>
            <Link
              href={member.href ?? "#"}
              data-track="month-category"
              usage={{ name: "miesiac_link_opened", props: { target: member.key === "uncategorised" ? "bez_kategorii" : "category" } }}
              className={`${LINE_BASE} flex gap-[9px] py-[7px] pl-5`}
            >
              <PressedLayer indented />
              <span aria-hidden="true" className={`size-[9px] shrink-0 rounded-full ${dotClass(member.group)}`} />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="t-caption break-words text-ink">{member.name}</span>
                <span className="t-meta text-ink-muted">{member.detail}</span>
              </span>
              <span className="shrink-0 t-caption font-bold whitespace-nowrap text-ink">{member.amount}</span>
              <span className="pt-[3px] text-ink-muted">
                <Chevron />
              </span>
            </Link>
          </li>
        ))}
      </ul>
      <Button variant="text" onClick={item.close} className="w-full py-2.5">
        Zwiń
        <Chevron direction="up" size={12} />
      </Button>
    </div>
  );
}

/** Dot, name with its share, and the amount column: the body M1 draws, the same on a link and on
 * the "Pozostałe" button. */
function LineBody({ line, bold = false }: { line: FigureLine; bold?: boolean }) {
  return (
    <>
      <span className="pt-1">
        <span aria-hidden="true" className={`block size-[11px] rounded-full ${dotClass(line.group)}`} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className={`t-small break-words text-ink ${bold ? "font-bold" : ""}`}>{line.name}</span>
        <span className="t-meta text-ink-muted">{line.detail}</span>
      </span>
      <span className="flex shrink-0 flex-col items-end gap-0.5">
        <span className="t-small font-bold whitespace-nowrap text-ink">{line.amount}</span>
        {line.aside !== null && (
          <span className="t-meta whitespace-nowrap text-ink-muted">{line.aside}</span>
        )}
      </span>
    </>
  );
}

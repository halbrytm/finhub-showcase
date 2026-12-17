"use client";

import { IconGeometry } from "@/components/icons";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { isMonthKey } from "@shared/calendar.ts";
import { useNavigationActions, useNavigationState } from "@/components/navigation-provider";
import { MONTH_PARAM } from "@/lib/selected-month";
import { tabRetapTaken } from "@/lib/tab-retap";
import { track } from "@/lib/usage/client";
import { scrollBucket } from "@shared/usage/buckets.ts";
import { routeTemplate } from "@shared/usage/routes.ts";

// `monthScreen` marks the tabs that show one month: they carry the selected month along, so that
// switching month on one screen and tapping the other tab keeps it (spec §4.2, AC6). The month is
// the address (`?miesiac=2026-09`), so this is the only place that has to pass it on.
type Tab = { href: string; label: string; icon: ReactNode; monthScreen: boolean };

// Lucide geometry (list, calendar, ellipsis), as in the exported frames. 20 px; stroke 2, and 2.5 for the ⋯
// (`Icons/README.md`).
function Icon({ children, strokeWidth = 2 }: { children: ReactNode; strokeWidth?: number }) {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

// The tabs: Home first (job 2, §7), then job 1's. A dead tab is worse than none (S12).
const TABS: Tab[] = [
  {
    href: "/",
    label: "Home",
    monthScreen: false,
    icon: (
      <Icon>
        <IconGeometry name="layout-grid" />
      </Icon>
    ),
  },
  {
    href: "/transakcje",
    label: "Transakcje",
    monthScreen: true,
    icon: (
      <Icon>
        <IconGeometry name="list" />
      </Icon>
    ),
  },
  {
    href: "/miesiac",
    label: "Miesiąc",
    monthScreen: true,
    icon: (
      <Icon>
        <IconGeometry name="calendar" />
      </Icon>
    ),
  },
  {
    href: "/wiecej",
    label: "Więcej",
    monthScreen: false,
    icon: (
      <Icon strokeWidth={2.5}>
        <IconGeometry name="ellipsis" />
      </Icon>
    ),
  },
];

// Reading the address's search parameters makes the bar wait for the request in a static render
// (the not-found page is one), so the part that reads them stands inside a Suspense boundary and
// the bar is drawn without a month until it has them.
export function TabBar() {
  return (
    <Suspense fallback={<Bar month={null} />}>
      <BarWithMonth />
    </Suspense>
  );
}

function BarWithMonth() {
  const requested = useSearchParams().get(MONTH_PARAM);
  return <Bar month={isMonthKey(requested) ? requested : null} />;
}

// The filters screen and the category picker under it (transaction list spec §4.5) have a pinned
// footer of their own and no tab bar.
const HIDDEN_ON = "/transakcje/filtry";

function Bar({ month }: { month: string | null }) {
  const pathname = usePathname();
  const actions = useNavigationActions();
  // The tab just tapped, until its screen has arrived (package 1 task 1b): the highlight moves at once
  // and the old screen stays. If the navigation fails, `tab` is back to `null` and the screen shown decides.
  const { tab } = useNavigationState();
  const current = tab ?? pathname;
  if (pathname === HIDDEN_ON || pathname.startsWith(`${HIDDEN_ON}/`)) return null;

  return (
    <nav
      aria-label="Nawigacja główna"
      className="fixed inset-x-0 bottom-0 z-40 mx-auto w-full max-w-[390px]"
    >
      <ul className="flex gap-0.5 border-t border-line bg-surface px-2 pt-2 pb-[max(10px,env(safe-area-inset-bottom))]">
        {TABS.map(({ href, label, icon, monthScreen }) => {
          const active = href === "/" ? current === "/" : current === href || current.startsWith(`${href}/`);
          const target =
            monthScreen && month !== null ? `${href}?${MONTH_PARAM}=${encodeURIComponent(month)}` : href;
          // The stream's month follow rewrites both month links while scrolling. Next 16.4
          // prefetches their uncached metadata even without a loading boundary (#139). Fetch
          // these destinations on a tap instead, so following the month sends no requests.
          const prefetch = pathname === "/transakcje" && monthScreen ? false : null;
          return (
            <li key={href} className="flex-1">
              <Link
                href={target}
                prefetch={prefetch}
                data-track={`tab-${href === "/" ? "home" : href.slice(1)}`}
                aria-current={active ? "page" : undefined}
                onClick={(event) => {
                  // A plain tap goes through the provider's transition (the highlight and the glint);
                  // a modified one (new tab, download) is the browser's.
                  if (actions === null || event.defaultPrevented || event.button !== 0) return;
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  // A tap on the tab of the screen on display, at its root and with nothing on its way
                  // (#142, T1/T2): the screen goes to its top and nothing else changes — no navigation,
                  // so the address with its month, search and filters stays, and so do the rows the list
                  // holds (T5). Unless the screen takes the tap (`tab-retap.ts`): Transakcje that does not
                  // hold the current month re-opens at it, with its search and filters. A tab tapped on a
                  // sub-screen (the details) or from another tab, or while a navigation is in flight, is
                  // the provider's as before (T3/T4, #117).
                  if (pathname === href && !actions.inFlight()) {
                    // How far the screen was scrolled, read before the scroll or the reload moves it.
                    const scrolled = scrollBucket(Math.max(0, window.scrollY));
                    if (!tabRetapTaken(href)) window.scrollTo({ top: 0, left: 0, behavior: "instant" });
                    track("screen_viewed", {
                      screen: routeTemplate(pathname),
                      via: "tab_retap",
                      ...(scrolled === null ? {} : { scrolled_before: scrolled }),
                    });
                    return;
                  }
                  // The split editor with unsaved changes asks first (sheet CZ9, AC39): if it takes the question, the
                  // tab opens only when the member chooses to leave.
                  if (actions.askLeave?.(() => actions.openTab(href, target))) return;
                  actions.openTab(href, target);
                }}
                className={
                  active
                    ? "press flex flex-col items-center gap-1 rounded-control bg-accent-soft py-[7px] text-accent"
                    : "press flex flex-col items-center gap-1 rounded-control py-[7px] text-ink-muted"
                }
              >
                {icon}
                <span
                  className={
                    active
                      ? "t-label font-bold tracking-normal"
                      : "t-label font-normal tracking-normal"
                  }
                >
                  {label}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

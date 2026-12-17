import type { ReactNode } from "react";
import { canGoBack, canGoForward, currentMonthKey, monthLabel, shiftMonth } from "@shared/calendar.ts";
import { monthNominative } from "@shared/month/labels.ts";
import { foldForSearch } from "@shared/transactions/filter.ts";
import { CategoryDrawerProvider } from "@/components/category-drawer/provider";
import { MonthSwitcher } from "@/components/month-switcher";
import { requireMember } from "@/lib/auth/session";
import { SeenBaseline } from "@/lib/cache/seen-purge";
import { closuresOf } from "@/lib/month-lock/closed";
import { MONTH_PARAM } from "@/lib/selected-month";
import { createClient } from "@/lib/supabase/server";
import { readPickerChoices } from "@/lib/transakcje/category-choices";
import { loadMonth, sharedReads } from "@/lib/transakcje/data";
import { activeFilterCount } from "@/lib/transakcje/filters-screen";
import { isOneMonth, parseListQuery, serialiseListQuery } from "@/lib/transakcje/query";
import { searchLineOf } from "@/lib/transakcje/search-line";
import { loadOpeningScreen } from "@/lib/transakcje/stream";
import { emptyMessageOf, isNarrowed, JUMP_PARAM, jumpOf, withoutMonth } from "@/lib/transakcje/stream-ui";
import { buildCategoryGroups, buildCategoryState, buildMonthPage, buildSummary } from "@/lib/transakcje/view";
import { ApplyPending } from "./apply-pending";
import { CategoryGroups } from "./category-groups";
import { ListHeader } from "./list-header";
import { MonthFollowProvider } from "./month-follow";
import { RetapToCurrentMonth } from "./retap-to-current-month";
import { StreamMonthSwitcher } from "./stream-switcher";
import { MonthHeading, TransactionList } from "./transaction-list";

// Transakcje (transaction list spec): the stream of every transaction, or one month (§4.3), with the
// search and the filters in the address; this page renders exactly what the address names, and a
// change on the screen is a navigation, not client state.
//
// The header (task 5, §4.4): the title and the month switcher over the search field and the filter
// button, collapsing into a pinned bar as the list scrolls (`ListHeader`). The chips, the totals card
// and the view toggle are gone; the counter on the filter button is `activeFilterCount`. A search
// shows its count and sum above the results and each month's sum on its header (§4.8); a filter
// does the same, and both keep the day lines (#231, `.ai/design/list-narrowed-unified.md`).
//
// A closed month (soft close, AC6) is read from `closed_months`: a padlock beside the month and a
// banner with who closed it and when, with "Odblokuj", under its header (task 4, §4.9). The page
// reads the closures of every month, and the list draws a banner under each closed month's header. In
// the stream the switcher follows the scroll (`StreamMonthSwitcher`) and `miesiac` is not part of the
// list's identity — it is rewritten as the list scrolls — so the list and the provider are keyed by
// the address without it, plus the jump counter (`skok`) a tap on ‹ or › writes. In one-month mode
// `miesiac` names what is listed, so it stays in the identity and the switcher is the plain one.
//
// In the chronological sort the list is the stream — its opening page starts at the last day of
// `miesiac` (absent: today) and runs on into older months — unless one-month mode applies (§4.3),
// where it is the month's. The by-category and amount sorts read the whole month.
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireMember();

  const now = new Date();
  const params = await searchParams;
  const query = parseListQuery(params, now);
  // The month and the opening page ask some of the same questions (the categories, the accounts, the
  // seen state, the cleared ids, the names, the pairs): they share one set of reads (#114).
  const reads = sharedReads(await createClient());
  const [data, closures, { stream, summary: searchSummary }, choices, seen] = await Promise.all([
    loadMonth(query.month, { changedAfterClose: query.changed, gapsOnly: query.gaps }, reads),
    closuresOf(),
    // The opening page, and the search line's count and sum: one loader, so a search reads its
    // matches once for both (task 3c).
    loadOpeningScreen(params, now, reads),
    // What the category drawers offer, so that they open with it at once (#119).
    readPickerChoices(reads.supabase, now),
    // The same read the two loaders above measure "new" with (`SharedReads`), not another one.
    reads.member(),
  ]);
  const closed = closures.some((closure) => closure.month === query.month);
  // The filter means something only in a closed month; an open one shows everything, with no chip.
  const changed = query.changed === true && closed;
  const oneMonth = isOneMonth(query, closed);
  const summary = buildSummary(data, query.filters);
  const addressQuery = serialiseListQuery({ ...query, changed });
  const serialised = addressQuery.toString();
  // The stream's identity leaves `miesiac` out (it follows the scroll); the jump counter is in.
  const streamQuery = withoutMonth(addressQuery);
  const identity = oneMonth ? serialised : streamQuery;
  const jump = jumpOf(params[JUMP_PARAM]);
  const initial = stream ?? buildMonthPage(data, query.filters, { kind: "opening" }, query.sort);
  // The by-category view draws its rows from this render, so the provider is given the month's state
  // with it. The list does not need it: it keeps its rows in client state, takes the state each page
  // carries, and after every render re-reads the range it holds (task 3b, spec §4.1).
  const serverCategories = query.sort === "kategorie" ? buildCategoryState(data) : undefined;
  const closedMonths = closures.map(({ month }) => ({ month, name: monthNominative(month) }));
  const banners = Object.fromEntries(
    closures.map(({ month, closedOn, closedBy }) => [month, `Miesiąc zamknięty ${closedOn} · ${closedBy}`]),
  );
  const empty = emptyMessageOf(oneMonth, isNarrowed(query.filters), summary.monthRowCount);
  // A re-tap of the tab in one-month mode at another month opens the current month with the same
  // parameters, as the switcher's links do (#142).
  const currentMonth = currentMonthKey(now);
  const toCurrentMonth = new URLSearchParams(serialised);
  toCurrentMonth.set(MONTH_PARAM, currentMonth);
  const monthSwitcher = (size: "regular" | "compact") =>
    oneMonth ? (
      <MonthSwitcher
        label={monthLabel(query.month)}
        previous={canGoBack(query.month) ? shiftMonth(query.month, -1) : null}
        next={canGoForward(query.month, now) ? shiftMonth(query.month, 1) : null}
        basePath="/transakcje"
        query={serialised}
        closed={closed}
        size={size}
      />
    ) : (
      <StreamMonthSwitcher
        query={streamQuery}
        currentMonth={currentMonthKey(now)}
        closedMonths={closures.map(({ month }) => month)}
        size={size}
      />
    );
  // The list is narrowed when the summary exists (the loader reads it for a search or a filter, #231).
  // Its figures are drawn as they are (§4.8): the line, and each month's sum on its header. A search
  // proper is a query that folds to something: it alone feeds the search events.
  const narrowed = searchSummary !== null;
  const searching = foldForSearch(query.filters.query) !== "";
  const monthSums = Object.fromEntries(
    Object.entries(searchSummary?.months ?? {}).map(([month, sum]) => [month, sum.text]),
  );

  return (
    // The drawers, the selection, the toast and the rows' picks live above both views. Keyed by
    // the address: a new month, search or filter forgets the picks and the selection it was
    // holding, because the list it starts has the server's rows, which already include the picks.
    <CategoryDrawerProvider
      query={identity}
      choices={choices}
      serverCategories={serverCategories}
      closedMonths={closedMonths}
      narrowed={narrowed}
    >
      <Following enabled={!oneMonth} jump={jump} month={query.month} currentMonth={currentMonthKey(now)}>
        <main className="flex flex-col gap-[10px] px-4 pt-1 pb-[18px]">
          <ApplyPending closedMonths={closures.map(({ month }) => month).join(",")} />
          <SeenBaseline baseline={seen.state?.baseline ?? null} />
          {oneMonth && query.month !== currentMonth && (
            <RetapToCurrentMonth href={`/transakcje?${toCurrentMonth.toString()}`} />
          )}
          <ListHeader
            switcher={monthSwitcher("regular")}
            barSwitcher={monthSwitcher("compact")}
            initialText={query.filters.query}
            resultCount={searching ? (searchSummary?.total.count ?? 0) : 0}
            filterCount={activeFilterCount(query, closed)}
            fallbackSearch={serialised}
          />
          {searchSummary !== null && (
            <p className="t-caption font-semibold text-ink-muted">
              {searchLineOf(searchSummary.total, oneMonth ? query.month : null)}
            </p>
          )}
          <div>
            {query.sort === "kategorie" ? (
              // One month: its header, and its banner under it, then the groups (§4.3, AC5, AC30).
              <>
                <MonthHeading
                  month={query.month}
                  closure={banners[query.month]}
                  sum={narrowed ? (monthSums[query.month] ?? "") : undefined}
                />
                <CategoryGroups
                  groups={buildCategoryGroups(data, query.filters)}
                  emptyMessage={empty}
                  searching={searching}
                />
              </>
            ) : (
              // Keyed by the address: a new search or filter starts a new list, with no rows, cursor or
              // failed request of the previous one carried over. In the stream the address is read
              // without `miesiac` — it follows the scroll, and a refresh must not restart the list —
              // and with the jump counter, which a tap on ‹ or › raises; in one-month mode `miesiac`
              // names what is listed and is part of it. Nothing else restarts the list: a cash entry
              // added, edited or deleted, a pick, the other member's changes reach the rows it holds by
              // the list re-reading them after each render (task 3b).
              <TransactionList
                key={oneMonth ? serialised : `${streamQuery}|${jump}`}
                initial={initial}
                query={identity}
                month={query.month}
                closures={banners}
                emptyMessage={empty}
                searching={searching}
                narrowed={narrowed}
                byAmount={query.sort === "kwota-malejaco" || query.sort === "kwota-rosnaco"}
                sort={query.sort}
                monthSums={monthSums}
                currentMonth={currentMonth}
              />
            )}
          </div>
        </main>
      </Following>
    </CategoryDrawerProvider>
  );
}

// The follow store wraps the screen in the stream only. Keyed by the jump counter: a jump starts the
// store afresh from the month the page opened on, and nothing else does.
function Following({
  enabled,
  jump,
  month,
  currentMonth,
  children,
}: {
  enabled: boolean;
  jump: number;
  month: string;
  currentMonth: string;
  children: ReactNode;
}) {
  if (!enabled) return children;
  return (
    <MonthFollowProvider key={jump} month={month} currentMonth={currentMonth} jump={jump}>
      {children}
    </MonthFollowProvider>
  );
}

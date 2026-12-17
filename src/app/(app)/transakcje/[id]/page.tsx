import { notFound, redirect } from "next/navigation";
import { CategoryDrawerProvider } from "@/components/category-drawer/provider";
import { requireMember } from "@/lib/auth/session";
import { PurgeAfterClear } from "@/lib/cache/seen-purge";
import { MONTH_PARAM } from "@/lib/selected-month";
import { clearOnOpen } from "@/lib/seen/clear-on-open";
import { readSeenMember } from "@/lib/seen/state";
import { createClient } from "@/lib/supabase/server";
import { early } from "@/lib/early";
import { loadBudgetSection } from "@/lib/budget/pin-picker";
import { readPickerChoices } from "@/lib/transakcje/category-choices";
import { loadCzesciEditor } from "@/lib/transakcje/czesci";
import { newIdsOf } from "@/lib/transakcje/data";
import { loadPairedHoldTarget, openDetails } from "@/lib/transakcje/details";
import { detailsReturn } from "@/lib/transakcje/details-return";
import { DetailsScreen } from "./details-screen";

// The details of one transaction (job 2, spec §4.4, frame 10). An id that is not a uuid, names no
// row, or names a row the member may not see is the app's not-found. An old paired-hold link
// redirects to its visible booked row; an expired, unpaired hold keeps not-found (#208).
//
// The member comes back to where they came from: the row that opened this screen puts its own
// address in `wroc`, and only an address `lib/transakcje/details-return.ts` lists is honoured (Home,
// Transakcje, Miesiąc, Budżet, an item's screen).
// Without one (a link, a reload with the parameter dropped) it is the row's own month on Transakcje.
export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireMember();
  const { id } = await params;
  // What the category drawer offers, beside the row's own reads, so that it opens at once (#119).
  const supabase = await createClient();
  const choices = early(readPickerChoices(supabase, new Date()));
  const opened = await openDetails(id);
  if (opened === null) {
    const target = await loadPairedHoldTarget(id);
    if (target === null) notFound();
    const requested = (await searchParams).wroc;
    const query = new URLSearchParams();
    for (const value of Array.isArray(requested) ? requested : requested === undefined ? [] : [requested]) {
      query.append("wroc", value);
    }
    redirect(`/transakcje/${target}${query.size === 0 ? "" : `?${query}`}`);
  }
  // Opening the details clears "new" for this member (spec §4.6). The links to this route do not
  // prefetch, so a render here is an open. A failed write is logged and the screen renders (AC22).
  // Only once the row is known to be visible, and beside the reads that follow it (#114). The BUDŻET
  // section's pins, flags and sides (E3, frames B5–B6) are read beside them; it draws from the row and
  // the categories `openDetails` already read, so the screen reads each of them once.
  const [details, added, member, pickerChoices, budget] = await Promise.all([
    opened.details,
    clearOnOpen(opened.id),
    // To tell whether this open changes what a cached screen shows (below). A failed read only means
    // no purge: it must not break the screen.
    readSeenMember(supabase).catch(() => {
      console.error("member_seen on open failed");
      return null;
    }),
    choices,
    loadBudgetSection(supabase, opened.id, {
      record: opened.record,
      categories: opened.choices.then((read) => read.categories),
    }),
  ]);
  // Whether this open turned the row from new to not new (#116): it added the mark, and without that
  // mark the rule (`_shared/seen/`) calls the row new. So the rule is asked with nothing cleared.
  const turnedSeen =
    added === true &&
    member !== null &&
    (await newIdsOf(supabase, member, [opened.record], async () => [])).length > 0;

  const query = await searchParams;
  const requested = query.wroc;
  const back = backTarget(Array.isArray(requested) ? requested[0] : requested, details.month);
  // Edit mode is in the address (CZĘŚCI spec §7, AC20/AC21): the editor's own reads (every category, the whole
  // ranking of Najczęstsze) are made only when it is asked for, and only for a transaction that can be split or is.
  const edit = Array.isArray(query.edycja) ? query.edycja[0] : query.edycja;
  const editor =
    edit === "czesci" && (details.split !== null || details.canSplit)
      ? await loadCzesciEditor(supabase, (await opened.choices).categories, new Date(), {
          year: Number(details.month.slice(0, 4)),
          outsideTotals: details.excluded || details.pair.kind === "paired",
        })
      : null;

  return (
    // `render` is the screen's own server read: it changes with every render of this page, so a
    // category or comment patch this member made stands only until the next `refresh()` (Ignoruj, a
    // pin, a pair) brings the stored row, which the other member may have changed meanwhile. Without
    // it a patch stood until the address changed (audit area 5, finding 10).
    <CategoryDrawerProvider query={`details-${id}`} choices={pickerChoices} render={details}>
      <DetailsScreen details={details} budget={budget} editor={editor} backHref={back.href} backLabel={back.label} />
      {turnedSeen && <PurgeAfterClear key={opened.id} />}
    </CategoryDrawerProvider>
  );
}

function backTarget(requested: string | undefined, month: string): { href: string; label: string } {
  return (
    detailsReturn(requested) ?? { href: `/transakcje?${MONTH_PARAM}=${encodeURIComponent(month)}`, label: "Transakcje" }
  );
}

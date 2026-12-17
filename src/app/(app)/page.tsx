import Link from "@/components/nav-link";
import { currentMonthKey } from "@shared/calendar.ts";
import { HomeBanners } from "@/components/banner/home-banners";
import { requireMember } from "@/lib/auth/session";
import { SeenBaseline } from "@/lib/cache/seen-purge";
import { early } from "@/lib/early";
import { loadHomeBanners, readHomeHealth } from "@/lib/health/data";
import { loadHome } from "@/lib/home/data";
import { readPickerChoices, type PickerChoices } from "@/lib/transakcje/category-choices";
import { buildBalanceCards, buildHeader, buildLists } from "@/lib/home/view";
import { MONTH_PARAM } from "@/lib/selected-month";
import { logAfterResponse, timed } from "@/lib/timing/request";
import { BalanceCarousel } from "./home/balance-carousel";
import { HomeHeader } from "./home/home-header";
import { HomeLists } from "./home/home-lists";

// Home (job 2, spec §4.1, frame 01): the start screen. Each render calls `open_app()` first (inside
// `loadHome`) and then computes "new" from the state it returns. The page is rendered again on
// every foreground by `HomeHeader` (visibilitychange), so a render is one opening.
//
// The rows are job 1's row component under job 1's category drawer. One provider serves all the day
// lists (`home-lists.tsx`), so the selection spans them; a closed month's rows behave like any other.
export default async function HomePage() {
  // Timing only (#228): one log line for this render once the response has gone out.
  logAfterResponse("/");
  await timed("page.requireMember", requireMember);
  // The health reading feeds the banners and the balance cards' connections: one read for both (#114).
  const health = early(timed("page.readHomeHealth", readHomeHealth));
  const connections = early(
    health.then(({ connections: rows }) =>
      rows.map(({ id, institution_name, status, last_successful_sync_at, created_at }) => ({
        id,
        institution_name,
        status,
        last_successful_sync_at,
        created_at,
      })),
    ),
  );
  // What the rows' category drawers offer, so that they open with it at once (#119). It reads
  // transactions, so it starts only once `open_app()` has returned, beside Home's own first round.
  const pickerChoices = Promise.withResolvers<PickerChoices>();
  early(pickerChoices.promise);
  const [home, banners, choices, reading] = await Promise.all([
    timed("page.loadHome", () =>
      loadHome({
        connections,
        afterOpen: (supabase) => {
          timed("page.readPickerChoices", () => readPickerChoices(supabase, new Date())).then(
            pickerChoices.resolve,
            pickerChoices.reject,
          );
        },
      }),
    ),
    timed("page.loadHomeBanners", () => loadHomeBanners(health)),
    pickerChoices.promise,
    health,
  ]);

  const header = buildHeader(home);
  // Accounts whose balance did not arrive in the newest run that worked on their bank carry „stan z …” (§4.7).
  const balanceNotes = new Map(
    reading.sync.flatMap((bank) => bank.balanceNotes.map((note) => [note.accountId, note] as const)),
  );
  const cards = buildBalanceCards(
    home.connections,
    home.accounts,
    home.manualItems,
    home.now,
    home.uploadedAccounts ?? [],
    balanceNotes,
  );
  const lists = buildLists(home);
  const monthHref = `/transakcje?${MONTH_PARAM}=${encodeURIComponent(currentMonthKey(home.now))}`;

  return (
    <>
      <main data-sections className="flex flex-col gap-(--space-20) px-4 pt-1 pb-6">
        <SeenBaseline baseline={home.seenBaseline ?? null} />
        <HomeHeader date={header.date} sync={header.sync} />
        <HomeBanners banners={banners} />
        <BalanceCarousel cards={cards} />
        <HomeLists lists={lists} choices={choices} />
        <Link
          href={monthHref}
          className="press-text flex items-center justify-center gap-1.5 t-body py-2 font-semibold text-ink-muted"
        >
          Zobacz więcej w Transakcjach
          <span aria-hidden="true">›</span>
        </Link>
      </main>
    </>
  );
}

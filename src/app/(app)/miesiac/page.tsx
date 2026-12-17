import { canGoBack, canGoForward, monthLabel, resolveMonth, shiftMonth } from "@shared/calendar.ts";
import { CategoryDrawerProvider } from "@/components/category-drawer/provider";
import { ClosedBanner } from "@/components/month-lock/closed-banner";
import { MiesiacViewSwitch } from "@/components/miesiac-view-switch";
import { MonthSwitcher } from "@/components/month-switcher";
import { PINNED_TITLE, PinnedRow } from "@/components/pinned-bar";
import { requireMember } from "@/lib/auth/session";
import { loadMiesiac } from "@/lib/miesiac/data";
import { createClient } from "@/lib/supabase/server";
import { readPickerChoices } from "@/lib/transakcje/category-choices";
import { UNCATEGORISED_ANCHOR, buildMiesiac } from "@/lib/miesiac/view";
import { MONTH_PARAM } from "@/lib/selected-month";
import { BalanceCard } from "./balance-card";
import { Checklist } from "./checklist";
import { CloseMonthButton } from "./close-month-button";
import { ExpensesSection, IncomeSection } from "./figure-sections";
import { UncategorisedLink } from "./uncategorised-link";
import { UncategorisedList } from "./uncategorised-list";
import { UnlockMonthButton } from "./unlock-month-button";

// Miesiąc: one month read as a report (spec §4.7, frames 12 and 13). The month is the address
// (`?miesiac=2026-09`, the same parameter as Transakcje, AC6) and this page renders exactly what
// it names. A month in progress shows its figures and a way to the rows that lack a category; a
// past, open month adds the closing checklist, the uncategorised rows to fix on the spot and the
// button to close it. Every figure comes from `_shared/month/`; this page and its components only
// draw them.
//
// A closed month (AC7) has the padlock beside its name and "Odblokuj {miesiąc}" where the open one
// has "Zamknij {miesiąc}". Closing and unlocking are Server Actions that refresh this page; the
// page reads `closed_months` itself and draws what it finds.
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireMember();

  const now = new Date();
  const params = await searchParams;
  const requested = params[MONTH_PARAM];
  const asked = Array.isArray(requested) ? requested[0] : requested;
  // The Miesiąc tab always opens Przepływ (owner, 2026-10-28, replacing „the view is remembered per
  // device”): Budżet is one tap away on the switch below, and nothing sends this page on to it.
  const month = resolveMonth(asked, now);
  // Beside the month: what the category drawer of the uncategorised rows offers, so that it opens
  // with it at once (#119).
  const [data, choices] = await Promise.all([loadMiesiac(month), readPickerChoices(await createClient(), now)]);
  const view = buildMiesiac(data, month, now);
  const switcher = {
    label: monthLabel(month),
    previous: canGoBack(month) ? shiftMonth(month, -1) : null,
    next: canGoForward(month, now) ? shiftMonth(month, 1) : null,
    basePath: "/miesiac",
    query: view.query,
    closed: view.kind === "past-closed",
  };

  return (
    // The category drawer of the uncategorised rows (§4.7: "each with a tappable badge"), the same
    // one Transakcje opens. Keyed by the address like there: another month forgets the picks it held.
    <CategoryDrawerProvider
      query={view.query}
      choices={choices}
      closedMonths={view.lock === null ? undefined : [view.lock]}
    >
      <main data-sections className="flex flex-col gap-(--space-20) px-4 pt-1 pb-6">
        {/* The way to Budżet (owner, 2026-10-27; spec §4.10), above the header as frame B1 draws it. */}
        <MiesiacViewSwitch active="przeplyw" month={month} />
        {/* The header of Transakcje (AC1): the title left, the switcher right, the period line under
            them. The one switcher of Transakcje (AC6); frame 12 draws the month as the title and only
            the arrows beside it, but the spec's one control, with the name between the arrows, wins,
            and the title stays the screen's name as on Transakcje. The month row collapses into
            Transakcje's pinned bar as the screen scrolls (owner, 2026-10-28), under the top band; the
            view switch above it and the period line scroll away. */}
        <header className="flex flex-col gap-(--space-8)">
          <PinnedRow
            data-month-bar=""
            className="flex items-center justify-between gap-3"
            bar={
              <>
                <h1 className={PINNED_TITLE}>Miesiąc</h1>
                <MonthSwitcher {...switcher} size="compact" />
              </>
            }
          >
            <h1 className="t-display text-ink">Miesiąc</h1>
            <MonthSwitcher {...switcher} />
          </PinnedRow>
          <p className="t-caption text-ink-muted">{view.periodLine}</p>
        </header>

        {view.closedLine !== null && <ClosedBanner text={view.closedLine} month={month} />}

        {view.changed !== null && (
          <UncategorisedLink target="zmienione" href={view.changed.href} text={view.changed.label} />
        )}

        {view.kind === "current" && view.uncategorised.count > 0 && (
          <UncategorisedLink
            href={view.uncategorised.href}
            text={`${view.uncategorised.countLabel} ${view.inMonth}`}
          />
        )}

        {view.checklist !== null && <Checklist items={view.checklist} />}

        {(view.kind === "past-open" || view.kind === "past-closed") && view.uncategorised.count > 0 && (
          <UncategorisedList
            anchorId={UNCATEGORISED_ANCHOR}
            count={view.uncategorised.count}
            rows={view.uncategorised.preview}
            moreLabel={view.uncategorised.moreLabel}
            moreHref={view.uncategorised.href}
          />
        )}

        {view.figures.available ? (
          <>
            <BalanceCard balance={view.figures.balance} />
            <IncomeSection section={view.figures.income} />
            {/* Keyed by the month: switching month keeps this component mounted, and "Pozostałe"
                must open collapsed whatever month it opens on (AC8). */}
            <ExpensesSection key={month} section={view.figures.expenses} />
          </>
        ) : (
          // The spec has no rule for a sum over several currencies, so none is drawn (as on
          // Transakcje's totals card, which says the same in the same words).
          <p className="rounded-control bg-surface px-3 py-[11px] t-caption text-ink-muted">
            Suma niedostępna: transakcje w różnych walutach
          </p>
        )}

        {view.closeLabel !== null && view.closing !== null && (
          <CloseMonthButton
            month={month}
            name={view.closing.name}
            label={view.closeLabel}
            closeAtOnce={view.closing.closeAtOnce}
            missing={view.closing.missing}
          />
        )}
        {view.unlockLabel !== null && <UnlockMonthButton label={view.unlockLabel} month={month} />}
      </main>
    </CategoryDrawerProvider>
  );
}

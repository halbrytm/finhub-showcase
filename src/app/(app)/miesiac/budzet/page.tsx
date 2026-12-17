import Link from "@/components/nav-link";
import { ZapIcon } from "@/components/category-drawer/budget-icons";
import { CategoryDrawerProvider } from "@/components/category-drawer/provider";
import { MiesiacViewSwitch } from "@/components/miesiac-view-switch";
import { ClosedBanner } from "@/components/month-lock/closed-banner";
import { RowAmount } from "@/components/row-amount";
import { Card } from "@/components/standard/card";
import { ProgressBar, type ProgressKind } from "@/components/standard/progress-bar";
import { OpensFormLink } from "@/components/budget-item/opens-form-link";
import { requireMember } from "@/lib/auth/session";
import { loadBudgetMonth } from "@/lib/budget/month";
import { readPlanSummaries } from "@/lib/budget/plans";
import { budgetMonthHref, itemHref, newItemHref } from "@/lib/budget/item-paths";
import { buildBudgetScreen, monthBounds, resolveBudgetMonth, type ItemRow, type SummaryColumn } from "@/lib/budget/screen";
import { readClosures } from "@/lib/month-lock/closed";
import { MONTH_PARAM } from "@/lib/selected-month";
import { createClient } from "@/lib/supabase/server";
import type { PickerChoices } from "@/lib/transakcje/category-choices";
import { currentMonthKey } from "@shared/calendar.ts";
import { monthNominative } from "@shared/month/labels.ts";
import { CreatePlanButton, NextYearCard } from "./create-plan";
import { BudgetMonthViewed } from "./header";
import { Icon } from "./icons";
import { LinesCard } from "./lines-card";
import { PinnedBudgetHeader } from "./month-row";

// Budżet, the month (spec §4.8, task E1; frames B1 `pxP5T`, B1b `jdgvW`, B1c `F0ZlHh`, B1e
// `cxsew`, B2 `pbuSC`). Reached by the Przepływ | Budżet switch on Miesiąc (§4.10), the month in the
// address as on Miesiąc (`?miesiac=2026-11`). Every figure is `loadBudgetMonth`'s (B5b) as given;
// `buildBudgetScreen` only orders and formats them, and this page lays them out.
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireMember();

  const now = new Date();
  const currentMonth = currentMonthKey(now);
  const requested = (await searchParams)[MONTH_PARAM];
  const wanted = Array.isArray(requested) ? requested[0] : requested;
  // Which months exist depends on the plans; the month's own figures do not wait for this read
  // unless the address names a month outside this year and the next (a sheet year or the B2 arrow).
  const supabase = await createClient();
  const plansRead = readPlanSummaries(supabase);
  // Which months are closed (task #186, audit F4): the padlock beside the title, the banner under the
  // header and the marks on the month sheet. One small read beside the plans, the same one Transakcje
  // makes. As on Miesiąc a month is closed only once it is past (`monthKind`).
  const closuresRead = readClosures(supabase);
  const currentYear = Number(currentMonth.slice(0, 4));
  const quick = resolveBudgetMonth(wanted, currentMonth, monthBounds([], currentYear));
  const [plans, data, allClosures] = await Promise.all([plansRead, loadBudgetMonth(quick), closuresRead]);
  const month = resolveBudgetMonth(wanted, currentMonth, monthBounds(plans, currentYear));
  const resolved = month === quick ? data : await loadBudgetMonth(month);
  const screen = buildBudgetScreen(resolved, plans);
  const relative = month === currentMonth ? "current" : month < currentMonth ? "past" : "future";
  const closures = allClosures.filter((closure) => closure.month < currentMonth);
  const closure = closures.find((found) => found.month === month);

  return (
    // The provider is here for the banner's „Odblokuj” (it holds the unlock sheet); Budżet opens no
    // category drawer, so it offers no categories.
    <CategoryDrawerProvider
      query={`${MONTH_PARAM}=${month}`}
      choices={NO_CHOICES}
      closedMonths={closures.map(({ month: closed }) => ({ month: closed, name: monthNominative(closed) }))}
    >
    <main data-sections className="flex flex-col gap-(--space-20) px-4 pt-1 pb-6">
      <BudgetMonthViewed
        month={month}
        planState={screen.state === "no-plan" ? "none" : screen.state}
        relative={relative}
      />
      <MiesiacViewSwitch active="budzet" month={month} />
      {/* The month row collapses into Transakcje's pinned bar as the screen scrolls, under the top band;
          the view switch above it scrolls away (owner, 2026-10-28). */}
      <PinnedBudgetHeader
        month={month}
        title={screen.title}
        chip={screen.chip}
        previous={screen.previous}
        next={screen.next}
        sheet={screen.sheet}
        closed={closure !== undefined}
        closedMonths={closures.map((found) => found.month)}
      />
      {closure !== undefined && (
        <ClosedBanner text={`Miesiąc zamknięty ${closure.closedOn} · ${closure.closedBy}`} month={month} />
      )}

      {screen.nextYearCard !== null && (
        <NextYearCard year={screen.nextYearCard.year} prefill={screen.nextYearCard.prefill} />
      )}

      {screen.empty !== null && (
        <Card className="flex flex-col items-center gap-3 px-[18px] py-[22px]">
          <Icon name="calendar-range" size={22} className="text-accent" />
          <h2 className="t-headline text-ink">Na {screen.empty.year} nie ma jeszcze planu</h2>
          <p className="text-center t-small text-ink-muted">{screen.empty.body}</p>
          {screen.empty.canCreate && <CreatePlanButton year={screen.empty.year} prefill={screen.empty.prefill} />}
          <p className="text-center t-meta text-ink-muted">
            Do zatwierdzenia plan jest wersją roboczą — liczy się w tym ekranie, ale nie ma planu bazowego.
          </p>
        </Card>
      )}

      {screen.mixed && (
        // B1c: Miesiąc's message, in its words and style (`miesiac/page.tsx`).
        <p className="rounded-control bg-surface px-3 py-[11px] t-caption text-ink-muted">
          Suma niedostępna: transakcje w różnych walutach
        </p>
      )}

      {screen.summary !== null && (
        <Card role="region" aria-label="Podsumowanie" className="flex flex-col gap-3 p-3.5">
          <div className="flex gap-3.5">
            <Column label="WYDATKI" column={screen.summary.expenses} kind="summary-expense" />
            <Column label="WPŁYWY" column={screen.summary.inflows} kind="summary-income" />
          </div>
          <div aria-hidden="true" className="h-px bg-line" />
          <p className="t-meta text-ink-muted">{screen.summary.explanation}</p>
        </Card>
      )}

      {screen.expenseLines !== null && (
        <LinesCard key={`w-${month}`} title="WYDATKI · LINIE" section={screen.expenseLines} month={month} />
      )}
      {screen.inflowLines !== null && (
        <LinesCard key={`p-${month}`} title="WPŁYWY · LINIE" section={screen.inflowLines} month={month} />
      )}

      {/* POZYCJE carries „+ Dodaj” (E2-b) whenever the month's year has a plan to add to, with or
          without items in the month; a month without a plan (B2) lists the previous year's items only,
          and a month in two currencies (B1c) draws only Miesiąc's message, as before. */}
      {(screen.items.length > 0 || (screen.state !== "no-plan" && !screen.mixed)) && (
        <ItemsSection
          title={screen.itemsTitle}
          rows={screen.items}
          month={month}
          addHref={screen.state === "no-plan" ? null : newItemHref(month)}
        />
      )}
      {screen.overdue.length > 0 && <ItemsSection title="ZALEGŁE" rows={screen.overdue} month={month} addHref={null} />}

      {screen.outside !== null && (
        <section aria-label="Nieplanowane" className="flex flex-col gap-2">
          <h2 className="t-label text-ink-muted">NIEPLANOWANE</h2>
          <Card className="px-3 py-0.5">
            <ul className="flex flex-col">
              {screen.outside.rows.map((row) => (
                <li key={row.key} className="border-b border-line">
                  <Link href={row.href} data-track="budget-outside-row" className="press flex items-center gap-2 py-2.5">
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="t-small font-semibold break-words text-ink">{row.title}</span>
                      <span className="flex items-center gap-[3px] t-meta text-ink-muted">
                        {row.oneOff && (
                          // AC51b: the icon of a flagged transaction row (#204), in the meta line right before
                          // „jednorazowy”, as on transaction rows (owner, final placement, frame B1 avRAZ).
                          <span data-one-off role="img" aria-label="Jednorazowy" className="flex shrink-0">
                            <ZapIcon size={12} />
                          </span>
                        )}
                        <span className="min-w-0">{row.meta}</span>
                      </span>
                    </span>
                    <RowAmount amount={row.amount} pending={row.pending} className="t-small font-semibold" />
                  </Link>
                </li>
              ))}
            </ul>
            <div className="flex justify-between py-2.5">
              <span className="t-caption font-bold text-ink-muted">Razem nieplanowane</span>
              <span className="t-small font-bold whitespace-nowrap text-ink">{screen.outside.total}</span>
            </div>
          </Card>
        </section>
      )}

      {screen.uncategorised !== null && (
        <Link
          href={screen.uncategorised.href}
          data-track="budget-uncategorised"
          className="press flex items-center gap-2 rounded-card bg-new-bg px-3.5 py-3 text-new-ink"
        >
          <Icon name="tag" size={16} />
          <span className="min-w-0 flex-1 t-caption font-semibold">{screen.uncategorised.text}</span>
          <Icon name="chevron-right" size={16} />
        </Link>
      )}
    </main>
    </CategoryDrawerProvider>
  );
}

const NO_CHOICES: PickerChoices = { categories: [], frequent: [], frequentSharePercent: null };

function Column({ label, column, kind }: { label: string; column: SummaryColumn; kind: ProgressKind }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
      <span className="t-label text-ink-muted">{label}</span>
      <span className="t-title whitespace-nowrap text-ink">{column.actual}</span>
      <span className="t-caption text-ink-muted">{column.plan}</span>
      <ProgressBar kind={kind} value={column.fill} max={1} label={label} />
      <span className={`t-caption font-semibold ${column.over ? "text-alarm" : column.above ? "text-accent" : label === "WYDATKI" ? "text-ink" : "text-ink-muted"}`}>
        {column.remaining}
      </span>
      {column.baseline !== null && <span className="t-meta text-ink-muted">{column.baseline}</span>}
    </div>
  );
}

const STATUS_CHIP: Record<ItemRow["chips"][number]["tone"], string> = {
  planowana: "bg-fill-muted text-ink-muted",
  w_trakcie: "bg-new-bg text-new-ink",
  zrealizowana: "bg-accent-soft text-accent",
  zalegla: "bg-warning-bg text-warning-ink",
};

// Frame B1 `UaAxx` „POZYCJE W LISTOPADZIE” and `O4uKH` „ZALEGŁE”: an item per row with its status,
// its progress and the month's amount. Each row opens that item's screen (B3, task E2-a), with the
// frame's chevron; POZYCJE's header carries „+ Dodaj” (`tuhee`), which opens the item form (B4, E2-b).
function ItemsSection({
  title,
  rows,
  month,
  addHref,
}: {
  title: string;
  rows: ItemRow[];
  month: string;
  /** „+ Dodaj”: B4 for a new item of the month's plan; `null` where there is none. */
  addHref: string | null;
}) {
  return (
    <section aria-label={title} className="flex flex-col gap-(--space-8)">
      <div className="flex items-center justify-between gap-2">
        <h2 className="t-label text-ink-muted">{title}</h2>
        {addHref !== null && (
          // Notes this screen at the tap, so that the form's „Anuluj” goes Back here (form-opener.ts).
          <OpensFormLink
            href={addHref}
            from={budgetMonthHref(month)}
            prefetch={false}
            data-track="budget-item-add"
            variant="text"
            className="py-1 pl-3"
          >
            + Dodaj
          </OpensFormLink>
        )}
      </div>
      {rows.length > 0 && (
        <Card className="px-3 py-0.5">
        <ul className="flex flex-col">
          {rows.map((row) => (
            <li key={row.key} className="border-t border-line first:border-t-0">
              <Link
                href={itemHref(row.key, month)}
                prefetch={false}
                data-track="budget-item"
                className="press flex flex-col gap-1.5 py-[11px]"
              >
                <div className="flex items-center gap-1.5">
                  <Icon
                    name={row.kind === "wydatek" ? "arrow-up-right" : "arrow-down-left"}
                    size={16}
                    className={row.kind === "wydatek" ? "text-ink-muted" : "text-accent"}
                  />
                  <span className="min-w-0 flex-1 t-body font-bold break-words text-ink">{row.name}</span>
                  {row.chips.map((chip) => (
                    <span key={chip.text} className={`shrink-0 rounded-sm px-[7px] py-0.5 t-meta font-bold ${STATUS_CHIP[chip.tone]}`}>
                      {chip.text}
                    </span>
                  ))}
                  <Icon name="chevron-right" size={16} className="shrink-0 text-ink-muted" />
                </div>
                {row.fill !== null && (
                  <ProgressBar kind={row.fillTone === "done" ? "done" : "in-progress"} value={row.fill} max={1} label={row.name} />
                )}
                <div className="flex justify-between gap-2">
                  <span className="t-caption text-ink-muted">{row.left}</span>
                  <span className="shrink-0 t-caption font-semibold whitespace-nowrap text-ink">{row.right}</span>
                </div>
              </Link>
            </li>
          ))}
        </ul>
        </Card>
      )}
    </section>
  );
}

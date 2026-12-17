import { Button } from "@/components/standard/button";
import { Card } from "@/components/standard/card";
import { IconGeometry, type IconName } from "@/components/icons";
import { routeTemplate } from "@shared/usage/routes.ts";
import Link from "@/components/nav-link";
import type { ReactNode } from "react";
import {
  backupLine,
  CONNECTIONS_ROW_TITLE,
  signedInAsLine,
  SIGN_OUT_TEXT,
} from "@shared/health/labels.ts";
import { bankiLine } from "@shared/health/syncScreens.ts";
import { categoriesSummary } from "@shared/categories/kategorie.ts";
import { sprzedawcySummary } from "@shared/categories/sprzedawcy.ts";
import { requireMember } from "@/lib/auth/session";
import { planGridHref } from "@/lib/budget/entry";
import { readPlanSummaries } from "@/lib/budget/plans";
import { MoreCreatePlanRow } from "@/app/(app)/miesiac/budzet/create-plan";
import { warsawDate } from "@shared/calendar.ts";
import { countCategories } from "@/lib/categories/data";
import { readMemberNames } from "@/lib/comments/read";
import { early } from "@/lib/early";
import { loadHealthData } from "@/lib/health/data";
import { loadManualItems } from "@/lib/manual/data";
import { manualSummaryLine } from "@/lib/manual/view";
import { countSprzedawcy } from "@/lib/sprzedawcy/data";
import { createClient } from "@/lib/supabase/server";
import { signOut } from "@/app/(auth)/actions";

// Więcej (job 3 step 2.1, spec §4.3, frame 14). Every word and rule comes from `_shared/health/`;
// this file reads rows under the member's own session and lays them out. Ages use the server's
// clock, never the phone's.

function SectionTitle({ children }: { children: string }) {
  return <h2 className="t-label text-ink-muted">{children}</h2>;
}

// Frame E1 (`ugXw8`): one card per section, rows divided by a 1 px line between rows only.
function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <SectionTitle>{title}</SectionTitle>
      <Card className="flex flex-col overflow-hidden [&>*+*]:border-t [&>*+*]:border-line">
        {children}
      </Card>
    </section>
  );
}

type Tone = "default" | "warning" | "alarm";

// A row of a card is pressed by changing its own background, edge to edge inside the card (spec
// §4.7): the card's rounded corners clip it, the dividers stay, and nothing moves. The two rows
// that are not links (backup, signed-in) are `div`s and carry no pressed look: `ROW` is shared, so
// the look is added only where the row is tappable.
const ROW =
  "block text-left";
const TAPPABLE_ROW = `press ${ROW}`;

function RowBody({
  icon,
  title,
  subtitle,
  tone = "default",
  titleTestId,
  chevron = true,
}: {
  icon: IconName;
  title: string;
  subtitle?: ReactNode;
  tone?: Tone;
  titleTestId?: string;
  // The › says "this opens something" (F20): rows that are not links draw none.
  chevron?: boolean;
}) {
  const tile = tone === "warning" ? "bg-warning-bg text-warning-ink" : tone === "alarm" ? "bg-alarm-soft text-alarm" : "bg-canvas text-ink";
  return (
    <div className="flex items-center gap-(--space-12) px-(--space-14) py-[13px]">
      <span aria-hidden="true" className={`flex size-[30px] shrink-0 items-center justify-center rounded-segment ${tile}`}>
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <IconGeometry name={icon} />
        </svg>
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-(--space-2)">
        <span data-testid={titleTestId} className="t-strong font-semibold text-ink">{title}</span>
        {subtitle}
      </span>
      {chevron && (
        <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-ink-faint">
          <IconGeometry name="chevron-right" />
        </svg>
      )}
    </div>
  );
}

function Sub({ children, testId, className = "text-ink-muted" }: { children: ReactNode; testId?: string; className?: string }) {
  return (
    <span data-testid={testId} className={`block t-caption ${className}`}>
      {children}
    </span>
  );
}

export default async function Page() {
  await requireMember();
  const supabase = await createClient();
  // Every read below is independent of the others, so they go out together (#114). The member
  // names are read once, for the signed-in line and for the manual entries' authors.
  const names = early(readMemberNames(supabase));
  const [{ now, health, sync, backupAt }, { names: memberNames, callerId }, categoryCounts, sprzedawcyCount, manualItems, plans] =
    await Promise.all([
      loadHealthData(), names, countCategories(), countSprzedawcy(), loadManualItems(supabase, names),
      readPlanSummaries(supabase),
    ]);
  // BUDŻET (frame B9 `XEjhc`): next year's plan, created here all year (owner, 2026-10-27).
  const nextYear = Number(warsawDate(now).slice(0, 4)) + 1;
  const nextPlan = plans.find((plan) => plan.year === nextYear) ?? null;
  const nextPrefill = plans.some((plan) => plan.year === nextYear - 1) ? "from_plan" : "from_actuals";

  const displayName = callerId === null ? null : (memberNames.get(callerId) ?? null);
  const manualLine = manualSummaryLine(manualItems, now);
  const banki = bankiLine(health, sync, now);
  const householdName = process.env.FINHUB_HOUSEHOLD_NAME?.trim() ?? "";

  const tone: Tone = banki.tone;
  const backupText = backupLine(backupAt, now);
  const backupPrefix = "Kopia zapasowa — ";
  const backupSubtitle = backupText.startsWith(backupPrefix) ? backupText.slice(backupPrefix.length) : backupText;

  return (
    <main className="px-4 pt-1 pb-[18px]">
      <h1 className="t-display font-bold text-ink">Więcej</h1>

      <div data-sections className="mt-5 flex flex-col gap-(--space-20)">
        <Section title="BANKI">
          <Link href="/wiecej/polaczenia" data-track="more-connections" usage={{ name: "more_item_opened", props: { item: routeTemplate("/wiecej/polaczenia") } }} className={TAPPABLE_ROW}>
            <RowBody
              icon="landmark"
              title={CONNECTIONS_ROW_TITLE}
              tone={tone}
              subtitle={
                <Sub
                  testId="wiecej-banki-line"
                  className={tone === "alarm" ? "text-alarm" : tone === "warning" ? "text-warning-ink" : "text-ink-muted"}
                >
                  {/* At most two lines, then „…” (SW1, AC26). */}
                  <span className="line-clamp-2">{banki.text}</span>
                </Sub>
              }
            />
          </Link>
        </Section>

        {/* RĘCZNIE (AC23, #82): the cash form first, the balance update under it. */}
        <Section title="RĘCZNIE">
          <Link href="/wiecej/gotowka" data-track="more-cash" usage={{ name: "more_item_opened", props: { item: routeTemplate("/wiecej/gotowka") } }} data-testid="wiecej-gotowka-row" className={TAPPABLE_ROW}>
            <RowBody icon="banknote" title="Transakcja gotówkowa" subtitle={<Sub>wydatek lub wpływ poza bankiem</Sub>} />
          </Link>
          <Link href="/wiecej/aktualizacja-salda" data-track="more-balances" usage={{ name: "more_item_opened", props: { item: routeTemplate("/wiecej/aktualizacja-salda") } }} data-testid="wiecej-aktualizacja-salda-row" className={TAPPABLE_ROW}>
            <RowBody
              icon="scale"
              title="Aktualizacja salda"
              subtitle={<Sub testId="wiecej-aktualizacja-salda-line">{manualLine}</Sub>}
            />
          </Link>
        </Section>

        <Section title="PORZĄDEK">
          <Link href="/wiecej/kategorie" data-track="more-categories" usage={{ name: "more_item_opened", props: { item: routeTemplate("/wiecej/kategorie") } }} data-testid="wiecej-kategorie-row" className={TAPPABLE_ROW}>
            <RowBody
              icon="tags"
              title="Kategorie"
              subtitle={<Sub testId="wiecej-kategorie-line">{categoriesSummary(categoryCounts.active, categoryCounts.inactive)}</Sub>}
            />
          </Link>
          <Link href="/wiecej/sprzedawcy" data-track="more-merchants" usage={{ name: "more_item_opened", props: { item: routeTemplate("/wiecej/sprzedawcy") } }} data-testid="wiecej-sprzedawcy-row" className={TAPPABLE_ROW}>
            <RowBody
              icon="store"
              title="Sprzedawcy"
              subtitle={<Sub testId="wiecej-sprzedawcy-line">{sprzedawcySummary(sprzedawcyCount)}</Sub>}
            />
          </Link>
        </Section>

        <Section title="BUDŻET">
          {nextPlan === null ? (
            <MoreCreatePlanRow year={nextYear} prefill={nextPrefill} className={TAPPABLE_ROW}>
              <RowBody icon="calendar" title={`Utwórz plan ${nextYear}`} subtitle={<Sub>wersja robocza, wypełniona z {nextYear - 1}</Sub>} />
            </MoreCreatePlanRow>
          ) : (
            // §4.10: once the plan exists the row opens its planning grid (W1; task E4).
            <Link
              href={planGridHref(nextYear)}
              data-track="more-budget"
              usage={{ name: "more_item_opened", props: { item: routeTemplate(planGridHref(nextYear)) } }}
              className={TAPPABLE_ROW}
            >
              <RowBody
                icon="calendar"
                title={`Plan ${nextYear} · ${nextPlan.status === "approved" ? "zatwierdzony" : "wersja robocza"}`}
              />
            </Link>
          )}
        </Section>

        <Section title="BEZPIECZEŃSTWO DANYCH">
          <div className={ROW}>
            <RowBody
              icon="hard-drive"
              title="Kopia zapasowa"
              chevron={false}
              subtitle={<Sub testId="wiecej-backup-line">{backupSubtitle}</Sub>}
            />
          </div>
        </Section>

        <Section title="KONTO">
          {/* Powiadomienia (#148 P2, spec §4.1): the member's own settings and this phone's subscription.
            No frame places the row; KONTO because both are the member's, not the household's. */}
          <Link href="/wiecej/powiadomienia" data-track="more-notifications" usage={{ name: "more_item_opened", props: { item: routeTemplate("/wiecej/powiadomienia") } }} data-testid="wiecej-powiadomienia-row" className={TAPPABLE_ROW}>
            <RowBody icon="bell" title="Powiadomienia" />
          </Link>
          {displayName !== null && (
            <div className={ROW}>
              <RowBody
                icon="user"
                title={signedInAsLine(displayName)}
                titleTestId="wiecej-signed-in"
                chevron={false}
                subtitle={householdName !== "" ? <Sub testId="wiecej-household">gospodarstwo {householdName}</Sub> : undefined}
              />
            </div>
          )}
          <form action={signOut} className="block">
            <Button type="submit" variant="text" className="block! h-auto! w-full text-left text-ink!">
              <RowBody icon="log-out" title={SIGN_OUT_TEXT} />
            </Button>
          </form>
        </Section>
      </div>
    </main>
  );
}

import { Card } from "@/components/standard/card";
import { IconGeometry } from "@/components/icons";
import Link from "@/components/nav-link";
import {
  backupCard,
  BACKUP_SCHEDULE_TEXT,
  connectionBadge,
  consentValidUntilLine,
  lastRunLine,
  nextRunLine,
  RENEWAL_BOX_TITLE,
  RENEWAL_STEPS,
  renewalCommand,
  showsRenewalBox,
  SYNC_SCHEDULE_TEXT,
  SYNC_THRESHOLD_NOTE,
  type SyncCardTone,
} from "@shared/health/labels.ts";
import { syncCardStateOf, syncProblemLines } from "@shared/health/syncScreens.ts";
import { requireMember } from "@/lib/auth/session";
import { loadConnectionsData } from "@/lib/health/data";
import { OTHER_AUTHOR } from "@/lib/comments/view";
import { manualDayLabel } from "@/lib/home/view";
import { bankLabel } from "@/lib/transakcje/accounts";
import { monthGenitive } from "@shared/month/labels.ts";
import { createClient } from "@/lib/supabase/server";
import { loadUploadedAccounts } from "@/lib/sosna/accounts";
import { ACCOUNT_STRIP } from "@/components/account-strip";
import { CopyButton } from "./copy-button";
import { SosnaUpload } from "./sosna-upload";

// Połączenia (job 3 step 2.2, spec §4.4, frame 15). Every word and rule comes from
// `_shared/health/` and `_shared/schedule/`; this file reads rows (`@/lib/health/data`) and lays
// them out. `health.banks` holds only the counted connection of each institution (§4.1, AC14), so
// iterating it is what gives one card per institution. The sync card's state and the problem lines under
// it come from `_shared/health/syncScreens.ts` (sync errors told apart, §4.10).

const TONE_TEXT: Record<SyncCardTone, string> = {
  green: "text-accent",
  amber: "text-warning-ink",
  red: "text-alarm",
};
const TONE_BADGE: Record<SyncCardTone, string> = {
  green: "bg-accent-soft text-accent",
  amber: "bg-warning-bg text-warning-ink",
  red: "bg-alarm-soft text-alarm",
};

function SectionTitle({ children }: { children: string }) {
  return (
    <h2 className="mb-2 px-1 t-label text-ink-muted">{children}</h2>
  );
}

function Row({ label, children, testId }: { label: string; children: React.ReactNode; testId?: string }) {
  return (
    <p className="flex justify-between gap-3 t-body">
      <span className="shrink-0 text-ink-muted">{label}</span>
      <span data-testid={testId} className="min-w-0 text-right break-words text-ink">
        {children}
      </span>
    </p>
  );
}

/** The Polish calendar day of an instant, `YYYY-MM-DD`. */
function warsawDay(instant: string): string {
  return new Date(instant).toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" });
}

/** `1 stycznia 2026` (Iskra spec AC8: `d MMMM yyyy`, the month in the genitive). */
function longDay(day: string): string {
  return `${Number(day.slice(8, 10))} ${monthGenitive(day.slice(0, 7))} ${day.slice(0, 4)}`;
}

const CARD = "flex flex-col gap-2 px-4 py-3";

export default async function Page() {
  await requireMember();
  const { now, health, sync, backupAt, lastRun, accountNames, consentValidUntil, historySince } =
    await loadConnectionsData();

  const supabase = await createClient();
  const sosnaAccounts = await loadUploadedAccounts(supabase);
  const profiles = await supabase.from("member_profiles").select("user_id, display_name");
  if (profiles.error) throw new Error(`member_profiles: ${profiles.error.message}`);
  const memberNames = new Map(
    (profiles.data as { user_id: string; display_name: string }[]).map((p) => [p.user_id, p.display_name]),
  );

  const state = syncCardStateOf(health, sync);
  const problems = syncProblemLines(health, sync, now);
  const backup = backupCard(backupAt, now);

  return (
    <main className="px-4 pt-1 pb-[18px]">
      <Link
        href="/wiecej"
        data-back
        className="press-text flex w-fit items-center gap-1 py-2 pr-3 t-field font-semibold text-ink"
      >
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <IconGeometry name="chevron-left" />
        </svg>
        Więcej
      </Link>
      <h1 className="t-title font-bold text-ink">Połączenia</h1>

      <div data-sections className="mt-5 flex flex-col gap-(--space-20)">
        <section>
          <SectionTitle>SYNCHRONIZACJA</SectionTitle>
          <Card data-testid="sync-card" data-tone={state.tone} className={CARD}>
            <p
              data-testid="sync-state"
              className={`flex items-center gap-2 t-strong font-bold ${state.tone === "green" ? "text-ink" : TONE_TEXT[state.tone]}`}
            >
              <span
                aria-hidden="true"
                className={`size-[9px] shrink-0 rounded-full ${state.tone === "green" ? "bg-done" : "bg-alarm"}`}
              />
              {state.text}
            </p>
            <Row label="Ostatnia" testId="sync-last">
              {lastRun === null
                ? "—"
                : lastRunLine({ startedAt: lastRun.startedAt, newBankRows: lastRun.newBankRows, now })}
            </Row>
            <Row label="Następna" testId="sync-next">
              {nextRunLine(now)}
            </Row>
            <Row label="Harmonogram" testId="sync-schedule">
              {SYNC_SCHEDULE_TEXT}
            </Row>
            <p data-testid="sync-note" className="t-caption text-ink-muted">
              {SYNC_THRESHOLD_NOTE}
            </p>
            {problems.length > 0 && (
              <ul data-testid="sync-problems" className="flex flex-col gap-2.5 border-t border-line pt-2.5">
                {problems.map((problem) => (
                  <li key={problem.connectionId} data-testid="sync-problem" data-problem-kind={problem.kind} className="flex flex-col gap-0.5">
                    <p data-testid="sync-problem-title" className="t-small font-bold text-alarm">
                      {problem.title}
                    </p>
                    {problem.detail !== null && (
                      <p data-testid="sync-problem-detail" className="t-small text-alarm">
                        {problem.detail}
                      </p>
                    )}
                    {problem.codeLine !== null && (
                      <p data-testid="sync-problem-code" className="t-caption text-ink-muted">
                        {problem.codeLine}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Card>

        </section>
        <section>
          <SectionTitle>POŁĄCZENIA</SectionTitle>
          <div className="flex flex-col gap-3">
            {health.banks.map((bank) => {
              const badgeTone: SyncCardTone =
                bank.consentLevel === null
                  ? "green"
                  : bank.consentLevel === "expired" || bank.status === "rejected"
                    ? "red"
                    : "amber";
              const accounts = accountNames.get(bank.connectionId) ?? [];
              const until = consentValidUntil.get(bank.connectionId);
              const since = historySince.get(bank.connectionId);
              const command = renewalCommand(bank.institutionName);
              // AC30: the renewal box also while a P6 banner applies, whatever the consent level.
              const actBanner = sync.find((reading) => reading.connectionId === bank.connectionId)?.banner?.act === true;
              return (
                <Card key={bank.connectionId} data-testid="connection-card" className={CARD}>
                  <div className="flex items-center justify-between gap-3">
                    <h3 data-testid="connection-bank" className="min-w-0 truncate t-field font-bold text-ink">
                      {bankLabel(bank.institutionName)}
                    </h3>
                    <span
                      data-testid="connection-badge"
                      data-tone={badgeTone}
                      className={`shrink-0 rounded-full px-3 py-1 t-caption font-bold whitespace-nowrap ${TONE_BADGE[badgeTone]}`}
                    >
                      {connectionBadge(bank)}
                    </span>
                  </div>
                  {until !== undefined && (
                    <p data-testid="connection-consent" className="t-body text-ink">
                      {consentValidUntilLine(until)}
                    </p>
                  )}
                  <Row label="Konta" testId="connection-accounts">
                    {accounts.join(", ")}
                  </Row>
                  {since !== undefined && (
                    <p data-testid="connection-history" className="t-body text-ink-muted">
                      historia od {longDay(since)}
                    </p>
                  )}
                  {(showsRenewalBox(bank) || actBanner) && (
                    <div data-testid="renewal-box" className="mt-1 rounded-control bg-canvas px-3 py-3">
                      <p className="t-body font-bold text-ink">{RENEWAL_BOX_TITLE}</p>
                      <ol className="mt-2 flex list-decimal flex-col gap-2 pl-5 t-body text-ink">
                        <li>{RENEWAL_STEPS[0]}</li>
                        <li>
                          {RENEWAL_STEPS[1]}
                          <pre
                            data-testid="renewal-command"
                            className="copyable mt-2 overflow-x-auto rounded-control border border-line bg-surface p-2 font-mono t-caption whitespace-pre-wrap break-all text-ink"
                          >
                            {command}
                          </pre>
                          <div className="mt-2">
                            <CopyButton text={command} testId="renewal-copy" level={bank.consentLevel ?? undefined} />
                          </div>
                        </li>
                        <li>{RENEWAL_STEPS[2]}</li>
                        <li>{RENEWAL_STEPS[3]}</li>
                      </ol>
                    </div>
                  )}
                </Card>
              );
            })}
          </div>

        </section>
        <section>
          <SectionTitle>SOSNA BANK</SectionTitle>
          {/* `#sosna`: where a savings detail's „Wgraj wyciąg” lands (savings spec §4.3, AC21). */}
          <Card id="sosna" data-testid="sosna-card" className={`${CARD} scroll-mt-4`}>
            <div className="flex items-center justify-between gap-3">
              <h3 className="min-w-0 truncate t-field font-bold text-ink">Sosna Bank</h3>
              <span className="shrink-0 rounded-full bg-canvas px-3 whitespace-nowrap py-1 t-caption font-bold text-ink-muted">
                z pliku, raz w miesiącu
              </span>
            </div>
            {sosnaAccounts.map((account) => (
              <div
                key={account.accountId}
                data-testid="sosna-account"
                className={`flex items-center justify-between gap-3 border-l-[3px] pl-3 ${ACCOUNT_STRIP.sosna}`}
              >
                <div className="min-w-0">
                  <p className="t-body break-words text-ink">
                    <span data-testid="sosna-account-name">{account.name}</span>
                    {account.numberLastFour != null && (
                      <span data-testid="sosna-account-number" className="ml-1.5 whitespace-nowrap">
                        •••• {account.numberLastFour}
                      </span>
                    )}
                  </p>
                  <p data-testid="sosna-account-uploaded" className="t-small text-ink-muted">
                    wgrany {manualDayLabel(warsawDay(account.lastUploadedAt))} ·{" "}
                    {memberNames.get(account.lastUploadedBy) ?? OTHER_AUTHOR}
                  </p>
                </div>
                <p data-testid="sosna-account-through" className="shrink-0 text-right t-body text-ink">
                  dane do {manualDayLabel(account.dataThrough)}
                </p>
              </div>
            ))}
            <SosnaUpload />
            <p className="t-small text-ink-muted">
              Plik XML z historii operacji w Sosna Banku (od 1 stycznia). Ten sam okres można wgrać ponownie — nic się
              nie zdubluje.
            </p>
          </Card>

        </section>
        <section>
          <SectionTitle>KOPIA ZAPASOWA</SectionTitle>
          <Card data-testid="backup-card" data-tone={backup.tone} className={CARD}>
            <p data-testid="backup-line" className={`t-strong font-bold ${TONE_TEXT[backup.tone]}`}>
              {backup.text}
            </p>
            <p data-testid="backup-schedule" className="t-body text-ink-muted">
              {BACKUP_SCHEDULE_TEXT}
            </p>
          </Card>
        </section>
      </div>
    </main>
  );
}

/**
 * The words of job 3's screens over the health rules (cloud task 1.3a, carved out of steps 1.3, 2.1
 * and 2.2 of .ai/specs/2026-09-29-job3-trust-the-data.md, §4.2–§4.4). Pure Polish text and the
 * selection the screens would otherwise do themselves, so that a screen only wires what it gets.
 * Everything here reads `freshness.ts`'s output (`evaluateHealth`, `bankHealth`) plus `now`; no
 * rule of §4.1 is restated.
 *
 * Every string is the spec's verbatim. Where the spec writes "{N} dni", the Polish plural comes
 * from `../plural.ts` ("1 dzień", "2 dni", "5 dni"), and N = 0 reads "wygasa dziś" (§4.1, which
 * states it once for every consent phrase). "{when}" is `syncMoment` from `../month/labels.ts`
 * (job 1 step 4.2's precedent: "dziś 13:00", "wczoraj 20:00", "28.09 07:00").
 *
 * The owner's 2026-10-02 forms (step 1.1b) are here: {H} with the switch to days at 48 hours, the
 * banner order and the two-banner cap, Więcej's BANKI line, the backup's {age}, "Następna".
 * Step 2.2 added the sync card's 13-hour note and the laptop instructions inside "Jak odnowić
 * zgodę" (`RENEWAL_STEPS`, `renewalCommand`), written into §4.4 by /cto.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 * There is no clock: `now` is an input.
 */

import { warsawDate } from "../calendar.ts";
import { clockTime, syncMoment } from "../month/labels.ts";
import { polishPlural, type PolishForms } from "../plural.ts";
import { nextSyncAfter, SYNC_HOURS, SYNC_MINUTE } from "../schedule/sync.ts";
import { calendarDaysBetween, CONSENT_LEVELS, type ConsentLevel } from "./consentLevel.ts";
import type { ErrorClass } from "./errorClass.ts";
import type { BankHealth, Health } from "./freshness.ts";
import { MS_PER_HOUR, toMillis, type Timestamp } from "./time.ts";

// ---------------------------------------------------------------------------------------------
// Shared phrases
// ---------------------------------------------------------------------------------------------

const DAY_FORMS: PolishForms = { one: "dzień", few: "dni", many: "dni" };

/** `1 dzień`, `2 dni`, `5 dni`: the spec's "{N} dni" with Polish agreement. */
export function dayCount(days: number): string {
  return `${days} ${polishPlural(days, DAY_FORMS)}`;
}

/**
 * `wygasa dziś` at N = 0 (§4.1), else `wygasa za 1 dzień`, `wygasa za 9 dni`. N is consent days
 * (`BankHealth.consentDays`); a negative N is an expired consent, which no phrase here describes.
 */
export function expiresPhrase(days: number): string {
  if (!Number.isSafeInteger(days) || days < 0) {
    throw new Error(`health labels: consent days are a whole number from 0, got ${days}`);
  }
  return days === 0 ? "wygasa dziś" : `wygasa za ${dayCount(days)}`;
}

function twoDigits(value: number): string {
  return String(value).padStart(2, "0");
}

// ---------------------------------------------------------------------------------------------
// Home banners (§4.2)
// ---------------------------------------------------------------------------------------------

/** `banner_dismissals.banner_key` for a connection's consent banner (§6: `consent:{connection_id}`). */
export function consentBannerKey(connectionId: string): string {
  return `consent:${connectionId}`;
}

/**
 * A consent banner's text, per level (§4.2):
 *   - `14d`:     `Zgoda Lazur wygasa za 9 dni`
 *   - `3d`:      `Zgoda Lazur wygasa za 2 dni — odnów na laptopie` (the spec's "…" is the `14d` text)
 *   - `expired`: `Zgoda Lazur wygasła — dane z tego banku nie spływają`
 * `days` is read only for `14d` and `3d`, where §4.1 makes it 0 to 14.
 */
export function consentBannerText(bank: string, level: ConsentLevel, days: number): string {
  switch (level) {
    case "14d":
      return `Zgoda ${bank} ${expiresPhrase(days)}`;
    case "3d":
      return `Zgoda ${bank} ${expiresPhrase(days)} — odnów na laptopie`;
    case "expired":
      return `Zgoda ${bank} wygasła — dane z tego banku nie spływają`;
  }
}

/** A `banner_dismissals` row of the signed-in member, as far as the banners read it (§6). */
export interface BannerDismissal {
  /** `banner_dismissals.banner_key`. */
  bannerKey: string;
  /** `banner_dismissals.level`. */
  level: ConsentLevel;
}

function severity(level: ConsentLevel): number {
  return CONSENT_LEVELS.indexOf(level);
}

/**
 * Whether the member has dismissed this banner at this level. "Dismissal is per member and per
 * level. A dismissed banner returns when its level worsens" (§4.2, R23, AC6): a dismissal at the
 * same level or a more severe one hides it; one at a milder level does not. `dismissals` are the
 * signed-in member's own rows only (§6: each member reads only their own), which is AC7.
 */
export function isConsentBannerDismissed(
  bannerKey: string,
  level: ConsentLevel,
  dismissals: readonly BannerDismissal[],
): boolean {
  return dismissals.some(
    (dismissal) => dismissal.bannerKey === bannerKey && severity(dismissal.level) >= severity(level),
  );
}

/** A consent banner: always dismissible (×) and with "Odnów", which opens Połączenia (§4.2). */
export interface ConsentBanner {
  kind: "consent";
  /** What `dismiss_banner` is called with: `banner_key` and `level` (§6). */
  bannerKey: string;
  level: ConsentLevel;
  connectionId: string;
  institutionName: string;
  text: string;
}

/**
 * The consent banners the member has not dismissed: one per counting connection at `14d`, `3d` or
 * `expired` (AC5, AC6, AC7). Only `health.banks` is read, so an older connection of the same
 * institution raises none (AC14).
 *
 * The result is in `health.banks` order. That is NOT the Home order: how consent banners rank
 * among themselves, and the two-banner cap, are open (header).
 */
export function consentBanners(
  health: Pick<Health, "banks">,
  dismissals: readonly BannerDismissal[],
): ConsentBanner[] {
  const banners: ConsentBanner[] = [];
  for (const bank of health.banks) {
    if (bank.consentLevel === null) continue;
    const bannerKey = consentBannerKey(bank.connectionId);
    if (isConsentBannerDismissed(bannerKey, bank.consentLevel, dismissals)) continue;
    banners.push({
      kind: "consent",
      bannerKey,
      level: bank.consentLevel,
      connectionId: bank.connectionId,
      institutionName: bank.institutionName,
      text: consentBannerText(bank.institutionName, bank.consentLevel, bank.consentDays),
    });
  }
  return banners;
}

/** The stale-bank banner of a bank that never synced (§4.2; §4.1 "Right after a renewal"). */
export function bankNeverSyncedText(bank: string): string {
  return `${bank}: jeszcze nie zsynchronizowano`;
}

/** The dead-schedule banner when no `sync_runs` row exists at all (§4.2, §8). */
export const SCHEDULE_NEVER_RAN_TEXT = "Synchronizacja jeszcze nie ruszyła";

/** From this many whole hours, "{H} h" becomes whole days (§4.2, owner 2026-10-02). */
export const HOURS_BEFORE_DAYS = 48;

/**
 * {H} (§4.2): whole hours since the last success or the last run's start, rounded down: `13 h`,
 * `47 h`; from 48 hours whole days, rounded down, with the plural: `2 dni`, `5 dni`.
 */
export function elapsedText(ageMs: number): string {
  if (!Number.isFinite(ageMs) || ageMs < 0) {
    throw new Error(`health labels: an age is a non-negative number of ms, got ${ageMs}`);
  }
  const hours = Math.floor(ageMs / MS_PER_HOUR);
  return hours >= HOURS_BEFORE_DAYS ? dayCount(Math.floor(hours / 24)) : `${hours} h`;
}

/** The stale-bank banner (§4.2); `ageMs` null (never synced) reads `{bank}: jeszcze nie zsynchronizowano`. */
export function staleBankBannerText(bank: string, ageMs: number | null): string {
  if (ageMs === null) return bankNeverSyncedText(bank);
  return `${bank}: brak nowych danych od ${elapsedText(ageMs)} — liczby mogą być nieaktualne`;
}

/** The dead-schedule banner (§4.2); `ageMs` null (no run ever) reads "Synchronizacja jeszcze nie ruszyła". */
export function scheduleDeadBannerText(ageMs: number | null): string {
  if (ageMs === null) return SCHEDULE_NEVER_RAN_TEXT;
  return `Synchronizacja nie działa od ${elapsedText(ageMs)}`;
}

/** A red banner: no ×, never dismissed (§4.2, AC2, AC3). */
export interface ScheduleBanner {
  kind: "schedule";
  text: string;
}

export interface StaleBankBanner {
  kind: "stale";
  connectionId: string;
  institutionName: string;
  text: string;
}

export type HomeBanner = ScheduleBanner | StaleBankBanner | ConsentBanner;

/** Most banners Home shows at once (§4.2, AC8). */
export const MAX_HOME_BANNERS = 2;

/**
 * The red banners in §4.2's order: the dead-schedule banner, then stale banks, longest without data
 * first (a bank that never synced counts as the longest; a tie keeps `health.banks` order).
 */
export function redBanners(health: Pick<Health, "banks" | "schedule">): (ScheduleBanner | StaleBankBanner)[] {
  const banners: (ScheduleBanner | StaleBankBanner)[] = [];
  if (health.schedule.dead) {
    banners.push({ kind: "schedule", text: scheduleDeadBannerText(health.schedule.ageMs) });
  }
  const stale = health.banks
    .map((bank, index) => ({ bank, index }))
    .filter(({ bank }) => bank.stale)
    .sort((a, b) => {
      const ageA = a.bank.ageMs ?? Number.POSITIVE_INFINITY;
      const ageB = b.bank.ageMs ?? Number.POSITIVE_INFINITY;
      if (ageA !== ageB) return ageA > ageB ? -1 : 1;
      return a.index - b.index;
    });
  for (const { bank } of stale) {
    banners.push({
      kind: "stale",
      connectionId: bank.connectionId,
      institutionName: bank.institutionName,
      text: staleBankBannerText(bank.institutionName, bank.ageMs),
    });
  }
  return banners;
}

/**
 * The undismissed consent banners in §4.2's order (job 3): by level (`expired`, `3d`, `14d`), a tie
 * going to the nearer consent date (then `health.banks` order). Split out of `orderedBanners`
 * unchanged, so that the sync-error banners' ordering (`syncBanner.ts`, §4.6) puts them last in
 * the same order.
 */
export function orderedConsentBanners(
  health: Pick<Health, "banks">,
  dismissals: readonly BannerDismissal[],
): ConsentBanner[] {
  const daysOf = new Map(health.banks.map((bank) => [bank.connectionId, bank.consentDays]));
  return consentBanners(health, dismissals)
    .map((banner, index) => ({ banner, index }))
    .sort((a, b) => {
      const level = severity(b.banner.level) - severity(a.banner.level);
      if (level !== 0) return level;
      const days = (daysOf.get(a.banner.connectionId) ?? 0) - (daysOf.get(b.banner.connectionId) ?? 0);
      return days !== 0 ? days : a.index - b.index;
    })
    .map(({ banner }) => banner);
}

/**
 * Every banner Home would show before the cap, in §4.2's order: red banners (`redBanners`), then
 * the undismissed consent banners by level (`expired`, `3d`, `14d`), a tie going to the nearer
 * consent date (then `health.banks` order).
 */
export function orderedBanners(
  health: Pick<Health, "banks" | "schedule">,
  dismissals: readonly BannerDismissal[],
): HomeBanner[] {
  return [...redBanners(health), ...orderedConsentBanners(health, dismissals)];
}

/** The banners Home shows: `orderedBanners`, at most two (§4.2, AC8). */
export function homeBanners(
  health: Pick<Health, "banks" | "schedule">,
  dismissals: readonly BannerDismissal[],
): HomeBanner[] {
  return orderedBanners(health, dismissals).slice(0, MAX_HOME_BANNERS);
}

// ---------------------------------------------------------------------------------------------
// Więcej (§4.3)
// ---------------------------------------------------------------------------------------------

/** The BANKI row's title (§4.3). */
export const CONNECTIONS_ROW_TITLE = "Połączenia i synchronizacja";

/** The BANKI line when nothing is wrong and no consent expiry is near (§4.3). */
export const ALL_WORKING_TEXT = "Wszystko działa";

/**
 * `Lazur: zgoda wygasa za 9 dni`, `Lazur: zgoda wygasa dziś` (§4.3, with §4.1's N = 0); a negative
 * N (the date has passed) reads `Lazur: zgoda wygasła`. It never throws on a consent day count.
 */
export function consentExpiryLine(bank: string, days: number): string {
  return days < 0 ? `${bank}: zgoda wygasła` : `${bank}: zgoda ${expiresPhrase(days)}`;
}

/**
 * The consent phrase of §4.3's BANKI line, the one Połączenia's badge uses, at every level:
 * `Lazur: zgoda wygasa za 9 dni`, `… wygasa dziś`, `… wygasła`, `… odrzucona`.
 */
export function consentLine(bank: Pick<BankHealth, "institutionName" | "status" | "consentLevel" | "consentDays">): string {
  return `${bank.institutionName}: zgoda ${connectionBadge(bank)}`;
}

/** `Lazur: ostatnia próba nieudana` (§4.3). */
export function bankFailingLine(bank: string): string {
  return `${bank}: ostatnia próba nieudana`;
}

/**
 * The BANKI line (§4.3, owner 2026-10-02): during an alarm, the text of the first red banner in
 * §4.2's order (red banners are never dismissed); else, when a bank is failing, the first failing
 * bank's `ostatnia próba nieudana`; else, when a connection is at consent level `14d` or worse, the
 * most severe one (a tie goes to the nearer consent date) in `consentLine`; else `Wszystko działa`.
 */
export function connectionsRowLine(health: Health): string {
  if (health.alarm) {
    const first = redBanners(health)[0];
    if (first !== undefined) return first.text;
  }
  const failing = health.banks.find((bank) => bank.failing);
  if (failing !== undefined) return bankFailingLine(failing.institutionName);
  return worstConsentLine(health);
}

/**
 * The consent part of the BANKI line (§4.3): the most severe connection at `14d` or worse (a tie goes
 * to the nearer consent date) in `consentLine`, else `Wszystko działa`. Split out of
 * `connectionsRowLine` unchanged, for the sync-errors BANKI line (`syncScreens.ts`, §4.10).
 */
export function worstConsentLine(health: Pick<Health, "banks">): string {
  let worst: BankHealth | null = null;
  for (const bank of health.banks) {
    if (bank.consentLevel === null) continue;
    if (
      worst === null ||
      worst.consentLevel === null ||
      severity(bank.consentLevel) > severity(worst.consentLevel) ||
      (bank.consentLevel === worst.consentLevel && bank.consentDays < worst.consentDays)
    ) {
      worst = bank;
    }
  }
  return worst === null ? ALL_WORKING_TEXT : consentLine(worst);
}

/**
 * {age} of a backup (§4.3, owner 2026-10-02): whole Warsaw calendar days from the backup's date to
 * today: 0 `dziś`, 1 `wczoraj`, otherwise `{N} dni temu`.
 */
export function backupAgeDays(backupAt: Timestamp, now: Date): number {
  const backupDay = warsawDate(new Date(toMillis(backupAt, "backup date")));
  return calendarDaysBetween(backupDay, warsawDate(new Date(toMillis(now, "now"))));
}

export function backupAgeText(backupAt: Timestamp, now: Date): string {
  // A backup "in the future" is clock skew between the machine that recorded it and the server
  // (around midnight a few seconds make a calendar day). It reads as today rather than throwing:
  // a throw here took down Więcej and Połączenia entirely (/cto, 2026-10-03, verifier of 2.2).
  const days = Math.max(0, backupAgeDays(backupAt, now));
  if (days === 0) return "dziś";
  if (days === 1) return "wczoraj";
  return `${days} dni temu`;
}

/** BEZPIECZEŃSTWO DANYCH (§4.3): `Kopia zapasowa — ostatnia dziś` / `… ostatnia 12 dni temu`, or `Kopia zapasowa — brak kopii`. */
export function backupLine(backupAt: Timestamp | null, now: Date): string {
  if (backupAt === null) return "Kopia zapasowa — brak kopii";
  return `Kopia zapasowa — ostatnia ${backupAgeText(backupAt, now)}`;
}

/** The backup card is amber above this many calendar days (§4.4). */
export const BACKUP_AMBER_AFTER_DAYS = 8;
/** The backup card is red above this many calendar days (§4.4). */
export const BACKUP_RED_AFTER_DAYS = 15;

/**
 * The backup card (§4.4, AC12): `Ostatnia kopia 28.09 · wczoraj` (green, amber above 8 calendar
 * days, red above 15), or `Brak kopii` (red).
 */
export function backupCard(backupAt: Timestamp | null, now: Date): { tone: SyncCardTone; text: string } {
  if (backupAt === null) return { tone: "red", text: NO_BACKUP_TEXT };
  const days = backupAgeDays(backupAt, now);
  const day = warsawDate(new Date(toMillis(backupAt, "backup date")));
  const tone: SyncCardTone =
    days > BACKUP_RED_AFTER_DAYS ? "red" : days > BACKUP_AMBER_AFTER_DAYS ? "amber" : "green";
  return { tone, text: `Ostatnia kopia ${day.slice(8, 10)}.${day.slice(5, 7)} · ${backupAgeText(backupAt, now)}` };
}

/** `Zalogowano jako {display_name}` (§4.3, KONTO; not tappable). */
export function signedInAsLine(displayName: string): string {
  return `Zalogowano jako ${displayName}`;
}

/** KONTO's last row (§4.3). */
export const SIGN_OUT_TEXT = "Wyloguj";

// ---------------------------------------------------------------------------------------------
// Połączenia (§4.4)
// ---------------------------------------------------------------------------------------------

export type SyncCardTone = "green" | "amber" | "red";

export interface SyncCardState {
  tone: SyncCardTone;
  text: string;
}

/**
 * The sync card's state (§4.4, AC11):
 *   - red   `Synchronizacja nie działa`  — the alarm (a dead schedule or any stale bank);
 *   - amber `Ostatnia próba nieudana`    — some bank failing, none stale;
 *   - green `Synchronizacja działa`      — otherwise.
 * The flags are `evaluateHealth`'s, read as they are (§4.1 "failing" has no status condition; the
 * handoff carries that question, not this file).
 */
export function syncCardState(health: Pick<Health, "alarm" | "anyFailing">): SyncCardState {
  if (health.alarm) return { tone: "red", text: "Synchronizacja nie działa" };
  if (health.anyFailing) return { tone: "amber", text: "Ostatnia próba nieudana" };
  return { tone: "green", text: "Synchronizacja działa" };
}

/** A failing or stale bank on the sync card, with its error class (§4.4, AC11). */
export interface SyncCardProblem {
  connectionId: string;
  institutionName: string;
  stale: boolean;
  errorClass: ErrorClass;
}

/**
 * Each failing or stale bank with its error class, in `health.banks` order. Shown only when the
 * card is amber or red (§4.4), so a green card gets an empty list. A red card from a dead schedule
 * alone can also have none.
 */
export function syncCardProblems(health: Health): SyncCardProblem[] {
  if (syncCardState(health).tone === "green") return [];
  const problems: SyncCardProblem[] = [];
  for (const bank of health.banks) {
    if (!(bank.stale || bank.failing) || bank.errorClass === null) continue;
    problems.push({
      connectionId: bank.connectionId,
      institutionName: bank.institutionName,
      stale: bank.stale,
      errorClass: bank.errorClass,
    });
  }
  return problems;
}

const NEW_TRANSACTION_FORMS: PolishForms = {
  one: "nowa transakcja",
  few: "nowe transakcje",
  many: "nowych transakcji",
};

/**
 * The value of "Ostatnia" (§4.4): `dziś 13:00 · 5 nowych transakcji`, `wczoraj 20:00 · 1 nowa
 * transakcja`, `dziś 7:00 · 3 nowe transakcje`. `startedAt` is the last run's `sync_runs.started_at`;
 * `newBankRows` is the count §4.4 defines (bank rows with `inserted_at` inside that run's
 * start–finish window), which the caller counts, because counting is a read.
 */
export function lastRunLine(input: {
  startedAt: Timestamp;
  newBankRows: number;
  now: Date;
}): string {
  const when = syncMoment(toMillis(input.startedAt, "started_at"), input.now);
  return `${when} · ${input.newBankRows} ${polishPlural(input.newBankRows, NEW_TRANSACTION_FORMS)}`;
}

/** Harmonogram's value, from the schedule's mirror: `7:00 · 13:00 · 20:00` (§4.4). */
export const SYNC_SCHEDULE_TEXT = SYNC_HOURS.map((hour) => `${hour}:${twoDigits(SYNC_MINUTE)}`).join(
  " · ",
);

/**
 * The value of "Następna" (§4.4, owner 2026-10-02): the next scheduled slot after `now`, `dziś 13:00`
 * or `jutro 7:00`.
 */
export function nextRunLine(now: Date): string {
  const next = nextSyncAfter(now);
  const day = warsawDate(next);
  const today = warsawDate(now);
  const when = calendarDaysBetween(today, day);
  const time = clockTime(next.getTime());
  if (when === 0) return `dziś ${time}`;
  if (when === 1) return `jutro ${time}`;
  throw new Error(`health labels: the next run is ${when} days away`);
}

/**
 * A connection card's badge (§4.4, AC10), from the counting connection's status and consent level:
 *   - `odrzucona` — status `rejected` (§8);
 *   - `wygasła`   — any other `expired` level (status `expired`, or the date passed);
 *   - `wygasa dziś` / `wygasa za {N} dni` — level `3d` or `14d`;
 *   - `aktywna`   — no level.
 */
export function connectionBadge(bank: Pick<BankHealth, "status" | "consentLevel" | "consentDays">): string {
  if (bank.status === "rejected") return "odrzucona";
  if (bank.consentLevel === "expired") return "wygasła";
  if (bank.consentLevel === null) return "aktywna";
  return expiresPhrase(bank.consentDays);
}

/** `Zgoda ważna do 28.03.2027`: the consent instant's Warsaw date (§4.4, AC10; §4 "Time zone"). */
export function consentValidUntilLine(consentValidUntil: Timestamp): string {
  const day = warsawDate(new Date(toMillis(consentValidUntil, "consent_valid_until")));
  return `Zgoda ważna do ${day.slice(8, 10)}.${day.slice(5, 7)}.${day.slice(0, 4)}`;
}

/** The title of the renewal box (§4.4). */
export const RENEWAL_BOX_TITLE = "Jak odnowić zgodę";

/**
 * The four laptop steps inside "Jak odnowić zgodę" (§4.4, D17; /cto 2026-10-02, source
 * `docs/production.md` → "Renewing a bank consent"). Step 2 is followed by the copyable block,
 * `renewalCommand(bank)`.
 */
export const RENEWAL_STEPS: readonly [string, string, string, string] = [
  "Na laptopie otwórz aplikację Terminal.",
  "Skopiuj i wklej to polecenie:",
  "Terminal zapyta o dwa adresy. Adres przekierowania jest w panelu Enable Banking, w ustawieniach aplikacji. Adres bazy jest w Supabase: projekt FinHub → Connect. Wklej je po kolei.",
  "Otwórz link, który pokaże Terminal, i zaloguj się w banku. Adres strony, na której wylądujesz, wklej z powrotem do Terminala. Dane spłyną przy najbliższej synchronizacji.",
];

/** The command of renewal step 2, `{bank}` filled with the card's bank (§4.4). */
export function renewalCommand(bank: string): string {
  return `cd ~/dev/Projects/FinHubClaude && read -r "R?Adres przekierowania: " && read -rs "FINHUB_DATABASE_URL?Adres bazy: " && echo && FINHUB_DATABASE_URL="$FINHUB_DATABASE_URL" node scripts/bootstrap-connection/index.ts --bank ${shellWord(bank)} --redirect-url "$R"`;
}

/** One shell word: a plain name as is („Lazur”), anything else single-quoted („'Iskra Bank'”, #156 AC7). */
function shellWord(value: string): string {
  return /^[A-Za-z0-9._-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

/** The 13-hour note under Harmonogram (§4.4, /cto 2026-10-02). */
export const SYNC_THRESHOLD_NOTE =
  "Jeśli przez 13 godzin nie ruszy żadna synchronizacja, aplikacja pokaże czerwony alarm.";

/** Whether the card shows "Jak odnowić zgodę": at `14d` or worse (§4.4, AC10). */
export function showsRenewalBox(bank: Pick<BankHealth, "consentLevel">): boolean {
  return bank.consentLevel !== null;
}

/** The backup card's line when no backup exists, shown red (§4.4, AC12). */
export const NO_BACKUP_TEXT = "Brak kopii";

/** The backup card's schedule until the weekly job exists: one constant, switched by /cto (§4.4, S4). */
export const BACKUP_SCHEDULE_TEXT = "Harmonogram: ręcznie";

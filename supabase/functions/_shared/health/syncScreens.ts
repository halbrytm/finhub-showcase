/**
 * What the three screens read out of the sync banners (sync errors told apart,
 * .ai/specs/2026-11-06-sync-errors-told-apart.md, §4.2, §4.6, §4.10; task SE2): the banners Home and
 * Połączenia list and in what order, the sync card's state, the problem lines, and Więcej's BANKI
 * line. It only combines what `syncBanner.ts` (`evaluateBankSync`, `orderBanners`) and job 3's
 * `labels.ts` already decide; no rule of §4.1–§4.5 is restated here.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/"). There
 * is no clock: `Health` already carries the ages.
 */

import { bankLabel } from "./bankLabels.ts";
import type { Health } from "./freshness.ts";
import {
  ALL_WORKING_TEXT,
  orderedConsentBanners,
  scheduleDeadBannerText,
  staleBankBannerText,
  worstConsentLine,
  type BannerDismissal,
  type StaleBankBanner,
  type SyncCardState,
} from "./labels.ts";
import {
  orderBanners,
  rankSyncBanner,
  type BankSyncReading,
  type OrderedBanner,
  type RankedSyncBanner,
  type SyncBanner,
} from "./syncBanner.ts";
import { toMillis } from "./time.ts";

const NBSP = " ";

/**
 * A sync banner's detail as a screen prints it (AC34): „Nic nie musisz robić.” and „Zgłoś do
 * sprawdzenia.” are joined by non-breaking spaces, so they wrap as a whole and no single word is
 * left at the end of the line before. The act sentence wraps normally.
 */
export function syncBannerDetail(banner: Pick<SyncBanner, "detail" | "whatToDo" | "tier">): string {
  if (banner.tier === "act" || !banner.detail.endsWith(banner.whatToDo)) return banner.detail;
  return banner.detail.slice(0, banner.detail.length - banner.whatToDo.length) + banner.whatToDo.replaceAll(" ", NBSP);
}

/** The bank is in the fallback (§4.2 rules 1 and 4): job 3's stale rule decides whether it shows. */
function inFallback(reading: BankSyncReading | undefined): boolean {
  return reading === undefined || reading.kind === "fallback-1" || reading.kind === "fallback-2";
}

/**
 * Job 3's stale-bank banner for a bank in the fallback (§4.2, AC13, AC15): its texts, the bank named
 * by `bankLabel`.
 */
function staleBanner(bank: Health["banks"][number]): StaleBankBanner {
  const name = bankLabel(bank.institutionName);
  return {
    kind: "stale",
    connectionId: bank.connectionId,
    institutionName: bank.institutionName,
    text: staleBankBannerText(name, bank.ageMs),
  };
}

/**
 * The banners in §4.6's order: the dead-schedule banner; sync banners (failure, limit, and job 3's
 * stale-bank banner for a bank in the fallback; AC14: never both for one bank); then the undismissed
 * consent banners. `"home"` keeps two (AC16), `"connections"` all of them.
 *
 * `sync` holds one reading per counted connection (`health.banks`); the order of `health.banks` is the
 * tie-break.
 */
export function composeBanners(
  input: {
    health: Pick<Health, "banks" | "schedule">;
    sync: readonly BankSyncReading[];
    dismissals: readonly BannerDismissal[];
    /** The `now` the health reading was computed against: the fallback's `last_successful_sync_at` is `now - ageMs`. */
    now: Date;
  },
  target: "home" | "connections",
): OrderedBanner[] {
  const { health, sync } = input;
  const ranked: RankedSyncBanner[] = [];
  for (const bank of health.banks) {
    const reading = sync.find((candidate) => candidate.connectionId === bank.connectionId);
    if (reading?.banner != null) {
      ranked.push(rankSyncBanner(reading.banner));
    } else if (bank.stale && inFallback(reading)) {
      // §4.6: for the fallback, `last_successful_sync_at`; a bank that never synced counts as oldest.
      ranked.push({
        banner: staleBanner(bank),
        whenMs: bank.ageMs === null ? null : toMillis(input.now, "now") - bank.ageMs,
        act: false,
      });
    }
  }
  return orderBanners(
    {
      schedule: health.schedule.dead
        ? { kind: "schedule", text: scheduleDeadBannerText(health.schedule.ageMs) }
        : null,
      sync: ranked,
      consent: orderedConsentBanners(health, input.dismissals),
    },
    target,
  );
}

/**
 * Połączenia's sync card (§4.10, AC24), the first that holds: red „Synchronizacja nie działa” while
 * the schedule is dead or a bank in the fallback is stale; red „Ostatnia próba nieudana” while any
 * bank has a failure banner; red „Ostatnia próba pominięta” while any bank has a limit banner; green
 * „Synchronizacja działa” otherwise. Never amber.
 */
export function syncCardStateOf(
  health: Pick<Health, "banks" | "schedule">,
  sync: readonly BankSyncReading[],
): SyncCardState {
  const staleInFallback = health.banks.some(
    (bank) =>
      bank.stale && inFallback(sync.find((candidate) => candidate.connectionId === bank.connectionId)),
  );
  if (health.schedule.dead || staleInFallback) return { tone: "red", text: "Synchronizacja nie działa" };
  if (sync.some((reading) => reading.kind === "failure")) {
    return { tone: "red", text: "Ostatnia próba nieudana" };
  }
  if (sync.some((reading) => reading.kind === "limit")) {
    return { tone: "red", text: "Ostatnia próba pominięta" };
  }
  return { tone: "green", text: "Synchronizacja działa" };
}

/** One bank's block under the sync card (§4.10, AC25). */
export interface SyncProblemLine {
  connectionId: string;
  institutionName: string;
  kind: "failure" | "limit" | "stale";
  /** Line 1 (bold): the banner's title; for a fallback bank job 3's `{bank}: {error class}`. */
  title: string;
  /** Line 2: the banner's detail (AC34's non-breaking spaces); `null` for a fallback bank. */
  detail: string | null;
  /** `Kod błędu: {code}` for a P7 failure whose code is stored; else `null`. */
  codeLine: string | null;
}

/**
 * Połączenia's problem lines, in §4.6's order and uncapped (AC25): a failure or limit banner's title
 * and detail, and for P7 `Kod błędu: {code}`; a fallback bank keeps job 3's line.
 */
export function syncProblemLines(
  health: Pick<Health, "banks" | "schedule">,
  sync: readonly BankSyncReading[],
  now: Date,
): SyncProblemLine[] {
  const banks = new Map(health.banks.map((bank) => [bank.connectionId, bank]));
  const lines: SyncProblemLine[] = [];
  for (const banner of composeBanners({ health, sync, dismissals: [], now }, "connections")) {
    if (banner.kind === "failure" || banner.kind === "limit") {
      lines.push({
        connectionId: banner.connectionId,
        institutionName: banner.institutionName,
        kind: banner.kind,
        title: banner.title,
        detail: syncBannerDetail(banner),
        codeLine: banner.cause === "P7" && banner.code !== null ? `Kod błędu: ${banner.code}` : null,
      });
    } else if (banner.kind === "stale") {
      const errorClass = banks.get(banner.connectionId)?.errorClass;
      lines.push({
        connectionId: banner.connectionId,
        institutionName: banner.institutionName,
        kind: "stale",
        title: `${bankLabel(banner.institutionName)}: ${errorClass ?? "brak udanej synchronizacji"}`,
        detail: null,
        codeLine: null,
      });
    }
  }
  return lines;
}

export type BankiTone = "alarm" | "warning" | "default";

/**
 * Więcej's BANKI line (§4.10, AC26): during a dead schedule, its text; else the title of the first
 * sync banner in §4.6's order (a fallback bank's text is job 3's); else job 3 §4.3's consent line;
 * else „Wszystko działa”. The tone is the tile's: red for any of the first two, amber for a consent
 * line.
 */
export function bankiLine(
  health: Pick<Health, "banks" | "schedule">,
  sync: readonly BankSyncReading[],
  now: Date,
): { text: string; tone: BankiTone } {
  if (health.schedule.dead) {
    return { text: scheduleDeadBannerText(health.schedule.ageMs), tone: "alarm" };
  }
  for (const banner of composeBanners({ health, sync, dismissals: [], now }, "connections")) {
    if (banner.kind === "failure" || banner.kind === "limit") return { text: banner.title, tone: "alarm" };
    if (banner.kind === "stale") return { text: banner.text, tone: "alarm" };
  }
  const consent = worstConsentLine(health);
  return { text: consent, tone: consent === ALL_WORKING_TEXT ? "default" : "warning" };
}

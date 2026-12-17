/**
 * The sync banner of one bank, as rules (sync errors told apart,
 * .ai/specs/2026-11-06-sync-errors-told-apart.md, §4.1–§4.8; task SE1): which banner applies, what
 * its two lines say, and in what order the banners stand. Pure; nothing here is wired to a screen
 * yet (SE2 wires Home, Połączenia and Więcej; SE3 the push).
 *
 * The facts are `syncRunParts.ts`'s reading of each finished run for the bank's counted connection;
 * this file only combines them:
 *
 *   §4.2 — exactly one applies, in this order:
 *     1. `fallback-1`  the counted connection is `expired`/`rejected`, its consent level is `expired`,
 *                      or it never synced and no run has worked on it: job 3's banners, unchanged.
 *     2. `failure`     the newest run that worked on the bank left some part not arrived.
 *     3. `limit`       no failure, and the newest run that counted for the bank was a budget skip.
 *     4. `fallback-2`  job 3's 13-hour stale rule (`isBankStale`) — the only cover for a bank no run
 *                      reached.
 *     5. `none`
 *   A run still `running` is not read at all (§4.1, last line).
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/"). There
 * is no clock: `now` is an input.
 */

import { syncMoment } from "../month/labels.ts";
import { accountLabel, bankLabel } from "./bankLabels.ts";
import { consentLevel } from "./consentLevel.ts";
import { isBankStale } from "./freshness.ts";
import {
  MAX_HOME_BANNERS,
  type ConsentBanner,
  type ScheduleBanner,
  type StaleBankBanner,
} from "./labels.ts";
import { nextAttemptLine } from "./syncNext.ts";
import {
  SHOW_STREAK_FROM,
  SYNC_CAUSE_TEXT,
  SYNC_TIER_TEXT,
  syncCauseOf,
  syncTierOf,
  syncTierRank,
  type SyncCauseId,
  type SyncTier,
} from "./syncCauses.ts";
import {
  allPartsArrived,
  CONNECTION_PART_KEY,
  isScheduledRun,
  readRunForConnection,
  sortAccounts,
  type PartKey,
  type PartReading,
  type RunReading,
  type SyncAccount,
  type SyncConnection,
  type SyncRunRecord,
} from "./syncRunParts.ts";
import { MS_PER_HOUR, toMillis, type Timestamp } from "./time.ts";

// ---------------------------------------------------------------------------------------------
// Moments (§4.1 {when}, §4.7, §4.8)
// ---------------------------------------------------------------------------------------------

/**
 * `{when}` in a title (§4.1): `dziś od 7:00`, `wczoraj od 20:00`, `28.09 od 13:00` — `syncMoment`'s
 * day and time with „od” between them, so a title reads „od wczoraj od 20:00”.
 */
export function syncTitleMoment(instantMs: number, now: Date): string {
  return syncMoment(instantMs, now).replace(/ (\d{1,2}:\d{2})$/, " od $1");
}

/**
 * Home's header {time} (§4.8, AC19): `7:05` when the sync was today, `wczoraj 20:00` or
 * `28.09 13:00` otherwise — `syncMoment` without „dziś”.
 */
export function headerSyncTime(instantMs: number, now: Date): string {
  const moment = syncMoment(instantMs, now);
  return moment.startsWith("dziś ") ? moment.slice("dziś ".length) : moment;
}

/** The balance row's note (§4.7): `stan z wczoraj 20:00` — `syncMoment` as it is. */
export function balanceNoteText(instantMs: number, now: Date): string {
  return `stan z ${syncMoment(instantMs, now)}`;
}

// ---------------------------------------------------------------------------------------------
// The result
// ---------------------------------------------------------------------------------------------

/** What the headline part is (§4.3): the connection's own part, or one account's transactions or balance. */
export interface SyncHeadline {
  kind: PartReading["kind"];
  /** `null` for the connection's own part. */
  accountId: string | null;
}

/** A failure or limit banner (red, no ×, §4.2). */
export interface SyncBanner {
  kind: "failure" | "limit";
  connectionId: string;
  institutionName: string;
  /** Line 1, bold (§4.3). */
  title: string;
  /** Line 2 (§4.3): `{Cause}[, {N}. nieudana próba z rzędu]. Kolejna próba {next}. {What to do}`. */
  detail: string;
  /** The detail's last sentence (§4.5), which a screen must not break across lines (AC34). */
  whatToDo: string;
  /** The tier whose sentence the detail ends in; a dead schedule makes every banner „check” (§4.2, AC29). */
  tier: SyncTier;
  /** P6: the banner carries „Odnów” and Połączenia shows the renewal box (§4.5, AC30). */
  act: boolean;
  cause: SyncCauseId;
  /** The stored code of the headline part's failure (for `Kod błędu: {code}`, §4.10); `null` when none is stored. */
  code: string | null;
  /** N of the headline part (§4.1); 0 for the limit banner. */
  streak: number;
  /** The title's {when} as an instant, for §4.6's order; `null` when a covered part never arrived. */
  whenMs: number | null;
  /** `{next}` as the banner reads it; `null` where the detail leaves „Kolejna próba” out. */
  next: string | null;
  /** The headline part; `null` for the limit banner. */
  headline: SyncHeadline | null;
}

/** An account whose balance did not arrive in the newest run that worked on its bank (§4.7, AC17). */
export interface BalanceNote {
  accountId: string;
  /** The start of the newest run that brought this balance; `null` when none did. */
  whenMs: number | null;
  /** `stan z {when}`; `null` when no run ever brought the balance. */
  note: string | null;
}

export type BankSyncKind = "fallback-1" | "failure" | "limit" | "fallback-2" | "none";

export interface BankSyncReading {
  connectionId: string;
  institutionName: string;
  kind: BankSyncKind;
  /** Set for `failure` and `limit`. */
  banner: SyncBanner | null;
  /** In account-id order. Empty for `fallback-1` (an expired connection's rows keep #190's note, §4.7). */
  balanceNotes: BalanceNote[];
}

export interface BankSyncInput {
  /** The counted connection (`newestConnectionPerInstitution`). */
  connection: SyncConnection;
  /** Its accounts, any order. */
  accounts: readonly SyncAccount[];
  /** The runs to read, any order; the caller bounds the read (older ones only matter to a streak). */
  runs: readonly SyncRunRecord[];
  /** The connection's `connection_accesses.accessed_at`, for `{next}`. */
  accessedAt: readonly Timestamp[];
  /** `scheduleHealth(...).dead`. */
  scheduleDead: boolean;
  now: Date;
}

// ---------------------------------------------------------------------------------------------
// Reading the runs
// ---------------------------------------------------------------------------------------------

interface RunEntry {
  startedMs: number;
  scheduled: boolean;
  reading: RunReading;
}

type WorkedEntry = RunEntry & { reading: Extract<RunReading, { type: "worked" }> };

function isWorked(entry: RunEntry): entry is WorkedEntry {
  return entry.reading.type === "worked";
}

/** Whether a worked run brought the part. `undefined`: the part was not part of that run. */
function broughtPart(entry: WorkedEntry, key: PartKey): boolean | undefined {
  const part = entry.reading.parts.find((candidate) => candidate.key === key);
  // The connection's own part is listed only when it failed (a connection-level failure).
  if (key === CONNECTION_PART_KEY) return part === undefined;
  return part === undefined ? undefined : part.arrived;
}

/**
 * A part's streak N (§4.1): scheduled runs that worked on the bank, newest first, in a row without
 * bringing it. A run that brings it ends the streak, scheduled or manual; a manual run that fails
 * does not add; a budget skip, an ignored run and a run the part was not part of are passed over.
 */
function streakOf(key: PartKey, entries: readonly RunEntry[]): number {
  let streak = 0;
  for (const entry of entries) {
    if (!isWorked(entry)) continue;
    const brought = broughtPart(entry, key);
    if (brought === undefined) continue;
    if (brought) break;
    if (entry.scheduled) streak += 1;
  }
  return streak;
}

/**
 * {when} of a part (§4.1): the start of the newest run that brought it; for the connection's own
 * part, the newest run that worked on the bank with every part arrived. `null`: never.
 */
function whenOfPart(key: PartKey, entries: readonly RunEntry[]): number | null {
  for (const entry of entries) {
    if (!isWorked(entry)) continue;
    if (key === CONNECTION_PART_KEY) {
      if (allPartsArrived(entry.reading.parts)) return entry.startedMs;
    } else if (broughtPart(entry, key) === true) {
      return entry.startedMs;
    }
  }
  return null;
}

interface Candidate {
  part: PartReading;
  cause: SyncCauseId;
  streak: number;
  tier: SyncTier;
  /** Account order; the connection's own part comes before every account. */
  order: number;
}

/** §4.3: the headline part — most serious tier, then transactions before balances, longest streak, account order. */
function compareCandidates(a: Candidate, b: Candidate): number {
  const tier = syncTierRank(b.tier) - syncTierRank(a.tier);
  if (tier !== 0) return tier;
  const kind = (a.part.kind === "balance" ? 1 : 0) - (b.part.kind === "balance" ? 1 : 0);
  if (kind !== 0) return kind;
  if (a.streak !== b.streak) return b.streak - a.streak;
  return a.order - b.order;
}

// ---------------------------------------------------------------------------------------------
// The banner's words
// ---------------------------------------------------------------------------------------------

/**
 * The detail (§4.3). `next` is `null` where „Kolejna próba” is left out — which is also the second
 * part of the push body (§4.9), so the push reads the very template the banner does.
 */
export function detailLine(cause: SyncCauseId, streak: number, next: string | null, whatToDo: string): string {
  const streakClause = streak >= SHOW_STREAK_FROM ? `, ${streak}. nieudana próba z rzędu` : "";
  const nextSentence = next === null ? "" : ` Kolejna próba ${next}.`;
  return `${SYNC_CAUSE_TEXT[cause]}${streakClause}.${nextSentence} ${whatToDo}`;
}

/** The title (§4.3's table; the first matching row wins). */
function failureTitle(args: {
  institutionName: string;
  accounts: readonly SyncAccount[];
  parts: readonly PartReading[];
  missing: readonly PartReading[];
  headlineKind: PartReading["kind"];
  whenOf: (part: PartReading) => number | null;
  now: Date;
}): { title: string; whenMs: number | null } {
  const bank = bankLabel(args.institutionName);
  const noPartArrived = args.missing.length === args.parts.length;
  const sameKind = args.parts.filter((part) => part.kind === args.headlineKind);
  const missingKind = args.missing.filter((part) => part.kind === args.headlineKind);

  // {when}: the oldest among the parts the title covers; a part that never arrived drops the clause.
  const covered = noPartArrived ? args.parts : missingKind;
  const whens = covered.map(args.whenOf);
  const whenMs = whens.some((when) => when === null)
    ? null
    : Math.min(...whens.map((when) => when as number));
  const when = whenMs === null ? "" : ` od ${syncTitleMoment(whenMs, args.now)}`;

  const title = ((): string => {
    if (noPartArrived) return `${bank}: brak nowych danych${when}`;

    // „z jednego konta”: the account's label is the bank's own, or shared with another account (AC5).
    const labelOfOne = (): string | null => {
      const only = missingKind[0];
      const account = args.accounts.find((candidate) => candidate.id === only?.accountId);
      if (account === undefined) return null;
      const label = accountLabel(args.institutionName, account.kind);
      const sharing = args.accounts.filter(
        (candidate) => accountLabel(args.institutionName, candidate.kind) === label,
      );
      return label !== bank && sharing.length === 1 ? label : null;
    };

    if (args.headlineKind === "transactions") {
      if (missingKind.length === sameKind.length) return `${bank}: brak nowych transakcji${when}`;
      if (missingKind.length === 1) {
        const label = labelOfOne();
        return label === null
          ? `${bank}: brak nowych transakcji z jednego konta${when}`
          : `${label}: brak nowych transakcji${when}`;
      }
      return `${bank}: brak nowych transakcji z ${missingKind.length} kont${when}`;
    }
    if (missingKind.length === sameKind.length) {
      return sameKind.length === 1
        ? `${bank}: saldo nieaktualne${when}`
        : `${bank}: salda nieaktualne${when}`;
    }
    if (missingKind.length === 1) {
      const label = labelOfOne();
      return label === null
        ? `${bank}: saldo jednego konta nieaktualne${when}`
        : `${label}: saldo nieaktualne${when}`;
    }
    return `${bank}: salda nieaktualne${when}`;
  })();

  return { title, whenMs };
}

// ---------------------------------------------------------------------------------------------
// One bank
// ---------------------------------------------------------------------------------------------

/** The sync-banner state of one bank (§4.2), its banner when it has one, and its balance notes (§4.7). */
export function evaluateBankSync(input: BankSyncInput): BankSyncReading {
  const { connection, now } = input;
  const accounts = sortAccounts(input.accounts);
  const entries: RunEntry[] = input.runs
    .filter((run) => run.status !== "running")
    .map((run) => {
      const startedMs = toMillis(run.startedAt, "started_at");
      return {
        startedMs,
        scheduled: isScheduledRun(startedMs),
        reading: readRunForConnection(run, connection, accounts),
      };
    })
    .sort((a, b) => b.startedMs - a.startedMs);

  const base = { connectionId: connection.id, institutionName: connection.institutionName };
  const newestWorked = entries.find(isWorked);

  // 1. Fallback, first case.
  const level = consentLevel(connection, now);
  if (
    connection.status !== "active" ||
    level === "expired" ||
    (connection.lastSuccessfulSyncAt === null && newestWorked === undefined)
  ) {
    return { ...base, kind: "fallback-1", banner: null, balanceNotes: [] };
  }

  const balanceNotes: BalanceNote[] =
    newestWorked === undefined
      ? []
      : newestWorked.reading.parts
          .filter((part) => part.kind === "balance" && !part.arrived)
          .map((part) => {
            const whenMs = whenOfPart(part.key, entries);
            return {
              accountId: part.accountId as string,
              whenMs,
              note: whenMs === null ? null : balanceNoteText(whenMs, now),
            };
          });

  // 2. Failure banner.
  if (newestWorked !== undefined) {
    const parts = newestWorked.reading.parts;
    const missing = parts.filter((part) => !part.arrived);
    if (missing.length > 0) {
      const candidates: Candidate[] = missing.map((part) => {
        const cause = syncCauseOf(part.code);
        const streak = streakOf(part.key, entries);
        return {
          part,
          cause,
          streak,
          tier: syncTierOf(cause, streak),
          order: accounts.findIndex((account) => account.id === part.accountId),
        };
      });
      const headline = [...candidates].sort(compareCandidates)[0] as Candidate;

      const { title, whenMs } = failureTitle({
        institutionName: connection.institutionName,
        accounts,
        parts,
        missing,
        headlineKind: headline.part.kind,
        whenOf: (part) => whenOfPart(part.key, entries),
        now,
      });

      const banner = buildBanner({
        kind: "failure",
        base,
        title,
        whenMs,
        cause: headline.cause,
        code: headline.part.code,
        streak: headline.streak,
        partTier: headline.tier,
        headline: { kind: headline.part.kind, accountId: headline.part.accountId },
        input,
      });
      return { ...base, kind: "failure", banner, balanceNotes };
    }
  }

  // 3. Limit banner: the newest run that counted for the bank was a budget skip.
  const newestCounted = entries.find((entry) => entry.reading.type !== "ignored");
  if (newestCounted !== undefined && newestCounted.reading.type === "budget_skip") {
    const whenMs = newestWorked === undefined ? null : newestWorked.startedMs;
    const title = `${bankLabel(connection.institutionName)}: brak nowych danych${
      whenMs === null ? "" : ` od ${syncTitleMoment(whenMs, now)}`
    }`;
    // §4.5: „nic nie musisz robić” while a run worked on the bank in the last 24 h, else „sprawdzenia”.
    const recent = whenMs !== null && toMillis(now, "now") - whenMs <= 24 * MS_PER_HOUR;
    const banner = buildBanner({
      kind: "limit",
      base,
      title,
      whenMs,
      cause: "P3",
      code: null,
      streak: 0,
      partTier: recent ? "nothing" : "check",
      headline: null,
      input,
    });
    return { ...base, kind: "limit", banner, balanceNotes };
  }

  // 4. Fallback, second case: job 3's stale rule decides whether it shows.
  return {
    ...base,
    kind: isBankStale(connection, now) ? "fallback-2" : "none",
    banner: null,
    balanceNotes,
  };
}

function buildBanner(args: {
  kind: "failure" | "limit";
  base: { connectionId: string; institutionName: string };
  title: string;
  whenMs: number | null;
  cause: SyncCauseId;
  code: string | null;
  streak: number;
  partTier: SyncTier;
  headline: SyncHeadline | null;
  input: BankSyncInput;
}): SyncBanner {
  const { input } = args;
  // §4.2: while the schedule is dead, no run is coming to fix a banner — the check tier, and no
  // „Kolejna próba”. Except P6: the owner must act whatever the schedule does, so it keeps the act
  // sentence (§4.5, AC29, /pm-cpo 2026-11-06).
  const tier: SyncTier = input.scheduleDead && args.partTier !== "act" ? "check" : args.partTier;
  const next =
    tier === "act" || input.scheduleDead ? null : nextAttemptLine(input.accessedAt, input.now);
  const whatToDo = SYNC_TIER_TEXT[tier];
  return {
    kind: args.kind,
    connectionId: args.base.connectionId,
    institutionName: args.base.institutionName,
    title: args.title,
    detail: detailLine(args.cause, args.streak, next, whatToDo),
    whatToDo,
    tier,
    act: args.cause === "P6",
    cause: args.cause,
    code: args.code,
    streak: args.streak,
    whenMs: args.whenMs,
    next,
    headline: args.headline,
  };
}

// ---------------------------------------------------------------------------------------------
// Order and cap (§4.6)
// ---------------------------------------------------------------------------------------------

/** A sync banner with what §4.6 sorts it by. The fallback's is `StaleBankBanner`, job 3's own. */
export interface RankedSyncBanner {
  banner: SyncBanner | StaleBankBanner;
  /** A failure or limit banner's title {when}; the fallback's `last_successful_sync_at`. `null`: never — counts as oldest. */
  whenMs: number | null;
  /** The act tier (P6). */
  act: boolean;
}

/** `RankedSyncBanner` of a failure or limit banner. */
export function rankSyncBanner(banner: SyncBanner): RankedSyncBanner {
  return { banner, whenMs: banner.whenMs, act: banner.act };
}

export type OrderedBanner = ScheduleBanner | SyncBanner | StaleBankBanner | ConsentBanner;

/**
 * The banners in §4.6's order: the dead-schedule banner; sync banners in the act tier; the other
 * sync banners (failure, limit, fallback), the oldest first, a tie in the order given (pass them in
 * `health.banks` order); then the consent banners, which come in job 3's order
 * (`orderedConsentBanners`). Among the act-tier banners themselves the same oldest-first rule holds
 * (the spec gives them none; reported).
 *
 * `"home"` caps the list at `MAX_HOME_BANNERS`; `"connections"` (Połączenia's problem lines) keeps
 * every banner.
 */
export function orderBanners(
  input: {
    schedule: ScheduleBanner | null;
    sync: readonly RankedSyncBanner[];
    consent: readonly ConsentBanner[];
  },
  target: "home" | "connections",
): OrderedBanner[] {
  const oldest = (ranked: RankedSyncBanner): number => ranked.whenMs ?? Number.NEGATIVE_INFINITY;
  const sync = input.sync
    .map((ranked, index) => ({ ranked, index }))
    .sort((a, b) => {
      if (a.ranked.act !== b.ranked.act) return a.ranked.act ? -1 : 1;
      const age = oldest(a.ranked) - oldest(b.ranked);
      if (age !== 0 && !Number.isNaN(age)) return age < 0 ? -1 : 1;
      return a.index - b.index;
    })
    .map(({ ranked }) => ranked.banner);
  const all: OrderedBanner[] = [
    ...(input.schedule === null ? [] : [input.schedule]),
    ...sync,
    ...input.consent,
  ];
  return target === "home" ? all.slice(0, MAX_HOME_BANNERS) : all;
}

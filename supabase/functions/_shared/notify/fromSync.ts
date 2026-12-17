/**
 * Notifications from the sync (#149 P3; spec .ai/specs/2026-10-24-push-notifications.md §4.2 rows (a)
 * per sync and (e), §5 AC9, AC10, AC15, AC15a, AC16, AC18, AC20, AC21, §6 keys, §7, §8; brief
 * .ai/review/push-p3-impl.md). What `supabase/functions/sync/index.ts` runs once a run has finished
 * and recorded everything it does — after the hold carry, own-transfer pairing, the stale-mark
 * cleanup, `last_successful_sync_at` and the run's own counts. The reads and the sends are ports (the
 * Edge Function supplies them), the decisions are `decide.ts`'s (`decideNewRowsPerSync`,
 * `decideLargeSpend`) and the sending order is `deliver.ts`'s; this file only puts them in order and
 * shapes what the run tracked:
 *
 *   1. Nothing upserted → nothing is read and nothing is sent. A run skipped by the access budget
 *      writes nothing, so it lands here (§4.2: "writes nothing and sends no (a) or (e)").
 *   2. The run could not tell which rows it inserted (`SyncNotifyTrack.complete` false: a page's
 *      upsert answer did not say) → nothing is read and nothing is sent, and it is logged. A count
 *      or an (e) built on a guess is worse than none (docs/decisions.md, 2026-09-20).
 *   3. AC21: the global switch. Off → nothing more is read and nothing is sent.
 *   4. The delivery configuration (the VAPID key and contact). Missing or invalid → logged, nothing
 *      read, claimed or sent (a claimed occurrence that could not be sent would never be sent).
 *   5. The reads: members with their effective settings (with each member's (e) moment, AC17c), the
 *      upserted rows with their categories' flags, split parts, pair state, hold state and
 *      `inserted_at` (and, for a take-over, the hold's), every category's flags, and the household
 *      account numbers.
 *   6. `decideNewRowsPerSync` over the rows the run inserted (key: the run id) and
 *      `decideLargeSpend` over every row it upserted — inserted or updated (round 3) — (key: the
 *      purchase), both over rows dated within `SYNC_NOTIFY_RECENT_DAYS` of the run only (round 2);
 *      then `deliver` — the "once" claim, the per-send re-checks and the answer handling are its.
 *
 * Every failure is caught, logged by name and returned in the summary; `notifyAfterSync` never
 * throws (AC20: the run is already recorded before this is called, and nothing here writes to it).
 *
 * Dependency-free with no I/O of its own (AGENTS.md, Conventions).
 */
import type { HoldMatch } from "../holds/match.ts";
import type { Direction } from "../money.ts";
import type { SplitPart } from "../transactions/filter.ts";
import { decideLargeSpend, decideNewRowsPerSync, purchaseKey, type Notification, type SyncRow } from "./decide.ts";
import {
  deliver,
  DeliveryConfigError,
  type DeliveryConfig,
  type DeliveryPorts,
  type DeliveryTally,
} from "./deliver.ts";
import { timestampMicros } from "./instant.ts";
import type { Member } from "./settings.ts";

// ---------------------------------------------------------------------------------------------
// What the run tracks while it writes
// ---------------------------------------------------------------------------------------------

/**
 * What one sync run tracks for its notifications, filled while it writes (request-scoped in the
 * Edge Function, like its `without_merchant_count` total):
 *
 * - `insertedIds`: the rows this run inserted — booked or hold — in the order the pages delivered
 *   them (`newlyInsertedIds`, once per page). A row the run only updated (re-delivered by the
 *   overlapping window, or a stored hold re-sent as booked and turned into a booked row in place by
 *   the before-update trigger) is not one: no row was inserted.
 * - `upsertedIds`: every row this run upserted — inserted or updated (an amount the bank changed, a
 *   re-delivered row, a hold booked in place) — in first-seen order; a superset of `insertedIds`
 *   (#149 P3 round 3). (e)'s candidates are these: AC15 is "when a DBIT row *first reaches* the
 *   threshold", and a stored hold the bank re-sends with a higher amount is updated, not inserted
 *   (job 5 AC2). (a) stays `insertedIds` only.
 * - `takeOvers`: every hold the hold carry paired this run (`pair_hold` returned without error), as
 *   `HoldMatch` — the run's own record, not a read afterwards: once paired with the carries on, the
 *   booked row has the hold's `inserted_at`, so the database alone can no longer say which run
 *   inserted it.
 * - `complete`: false once a page's inserted rows could not be told apart; nothing is sent then.
 */
export interface SyncNotifyTrack {
  insertedIds: string[];
  upsertedIds: string[];
  takeOvers: HoldMatch[];
  complete: boolean;
}

export function newSyncNotifyTrack(): SyncNotifyTrack {
  return { insertedIds: [], upsertedIds: [], takeOvers: [], complete: true };
}

/** One row of a transactions upsert's answer (`select("id, entry_reference, inserted_at")`). */
export interface UpsertedRecord {
  id: string;
  entry_reference: string;
  inserted_at: string;
}

export { timestampMicros } from "./instant.ts";

/** What one page's upsert did: every row it wrote, and those among them it inserted. */
export interface PageUpsert {
  /** Every row the upsert answered for — inserted or updated — in the order the page sent them. */
  upserted: string[];
  /** The rows among `upserted` the upsert inserted. */
  inserted: string[];
}

/**
 * The rows one page's upsert wrote and the rows it inserted, in the order the page sent them, or
 * `null` when that cannot be told.
 *
 * Upserted: the upsert's own answer (`select("id, entry_reference, inserted_at")` on it), which names
 * every row the statement wrote — PostgREST returns the inserted and the updated rows alike — so a
 * row the page sent and the answer names was written by this run, whether new or not.
 *
 * Inserted: `pageStoredAt` is the page's own `raw_payloads.fetched_at` (the database's `now()` when
 * the raw page was stored, strictly before its rows were upserted). A row the upsert inserted got
 * `inserted_at = now()` of the upsert's own, later transaction; a row it only updated keeps the
 * `inserted_at` of the earlier statement that inserted it — before this page was stored. Both
 * instants come from the same database clock, so the Edge Function's clock plays no part.
 *
 * `null` when the answer does not name every row sent (no answer, a row missing, a malformed
 * value): the caller then marks the run's tracking incomplete rather than guess.
 */
export function pageUpsert(
  sentEntryReferences: readonly string[],
  answer: unknown,
  pageStoredAt: unknown,
): PageUpsert | null {
  if (sentEntryReferences.length === 0) return { upserted: [], inserted: [] };
  if (!Array.isArray(answer) || typeof pageStoredAt !== "string") return null;
  let storedMicros: number;
  try {
    storedMicros = timestampMicros(pageStoredAt);
  } catch {
    return null;
  }
  const byReference = new Map<string, { id: string; insertedMicros: number }>();
  for (const record of answer as unknown[]) {
    if (typeof record !== "object" || record === null) return null;
    const { id, entry_reference: reference, inserted_at: insertedAt } = record as Record<string, unknown>;
    if (typeof id !== "string" || typeof reference !== "string" || typeof insertedAt !== "string") return null;
    let insertedMicros: number;
    try {
      insertedMicros = timestampMicros(insertedAt);
    } catch {
      return null;
    }
    byReference.set(reference, { id, insertedMicros });
  }
  const result: PageUpsert = { upserted: [], inserted: [] };
  for (const reference of sentEntryReferences) {
    const row = byReference.get(reference);
    if (row === undefined) return null;
    result.upserted.push(row.id);
    if (row.insertedMicros >= storedMicros) result.inserted.push(row.id);
  }
  return result;
}

/** The rows one page's upsert inserted (`pageUpsert`'s `inserted`), or `null` when that cannot be told. */
export function newlyInsertedIds(
  sentEntryReferences: readonly string[],
  answer: unknown,
  pageStoredAt: unknown,
): string[] | null {
  return pageUpsert(sentEntryReferences, answer, pageStoredAt)?.inserted ?? null;
}

function addOnce(list: string[], ids: readonly string[]): void {
  const known = new Set(list);
  for (const id of ids) {
    if (known.has(id)) continue;
    known.add(id);
    list.push(id);
  }
}

/**
 * Adds inserted rows to the run's tracking (an inserted row is also an upserted one), or
 * "incomplete" for `null`.
 */
export function trackInserted(track: SyncNotifyTrack, ids: readonly string[] | null): void {
  if (ids === null) {
    track.complete = false;
    return;
  }
  addOnce(track.insertedIds, ids);
  addOnce(track.upsertedIds, ids);
}

/** Adds one page's `pageUpsert` to the run's tracking, or "incomplete" for `null`. */
export function trackUpsert(track: SyncNotifyTrack, page: PageUpsert | null): void {
  if (page === null) {
    track.complete = false;
    return;
  }
  addOnce(track.upsertedIds, page.upserted);
  addOnce(track.insertedIds, page.inserted);
}

// ---------------------------------------------------------------------------------------------
// Rows as `decide.ts` reads them
// ---------------------------------------------------------------------------------------------

/**
 * One inserted row as the sync reads it back, after the hold carry and pairing (so it carries the
 * category the carry or merchant memory gave it, its split parts and its pair state).
 */
export interface InsertedRecord {
  id: string;
  /**
   * `transactions.inserted_at` (AC17c): when the row first arrived. With the hold carries on, a booked
   * row that took a hold over already carries the hold's (`pair_hold`); `withPurchaseArrival` does not
   * rely on that and reads the hold's own.
   */
  inserted_at: string;
  direction: string;
  /** bigint: a number, or a numeric string as a driver may return it. */
  amount_minor: number | string;
  currency: string;
  /** `YYYY-MM-DD`: what `SYNC_NOTIFY_RECENT_DAYS` reads. */
  transaction_date_resolved: string;
  merchant_display: string | null;
  description_raw: string | null;
  category_id: string | null;
  excluded_from_totals: boolean;
  counterparty_number: string | null;
  /** The embedded `transaction_pair_members` row: an object, an array or null, as PostgREST embeds it. */
  transaction_pair_members: unknown;
  transaction_split_parts: readonly { category_id: string; amount_minor: number | string }[] | null;
  /**
   * #149 P3 round 3, for (e) over updated rows: `transactions.hold_state` and `paired_with`, and
   * `taken_over_by` — the id of the hold whose `paired_with` names this row (a booked row that took a
   * hold over, in this run or an earlier one). The sync's reader always sets all three; they are
   * optional only so a record built without them (a hold-free row) still reads.
   */
  hold_state?: string | null;
  paired_with?: string | null;
  taken_over_by?: string | null;
  /**
   * AC17c: the `inserted_at` of the hold `taken_over_by` names — read with it, by the same hold read
   * (`sync/index.ts`). Meaningful only with `taken_over_by`; a record that names a hold but not this
   * reads as an unknown arrival (no (e)).
   */
  taken_over_inserted_at?: string | null;
}

/** A `categories` row, as far as the outside-totals rules read it. */
export interface CategoryRecord {
  id: string;
  is_own_transfer: boolean;
  counts_in_totals: boolean;
}

/**
 * The list's title for a bank row (`src/lib/transakcje/view.ts`, `rowMapper`: `merchant_display`,
 * else `description_raw`, each trimmed, else „Bez opisu”), which `_shared` cannot import — so this is
 * a second copy of that rule, kept to bank rows (a cash row's „Gotówka” never reaches the sync).
 * §4.2: "Merchant = the row's display name as on the list".
 */
export const UNTITLED_ROW = "Bez opisu";

export function listTitle(merchantDisplay: string | null, descriptionRaw: string | null): string {
  return merchantDisplay?.trim() || descriptionRaw?.trim() || UNTITLED_ROW;
}

function minor(value: number | string, what: string): number {
  const amount = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(amount) || amount < 0) throw new Error(`notify: unexpected ${what}`);
  return amount;
}

function isPaired(embedded: unknown): boolean {
  return Array.isArray(embedded) ? embedded.length > 0 : embedded != null;
}

/**
 * A read-back row as `decide.ts`'s `SyncRow`, its flags from `categories` the way the list's loaders
 * carry them (`toListRow`): the row's category's own-transfer and outside-totals flags (none without
 * a category), and each extra part's own outside-totals flag.
 */
export function spendRowFrom(record: InsertedRecord, categories: ReadonlyMap<string, CategoryRecord>): SyncRow {
  if (record.direction !== "DBIT" && record.direction !== "CRDT") throw new Error("notify: unexpected direction");
  const category = record.category_id === null ? undefined : categories.get(record.category_id);
  const extraParts: SplitPart[] = (record.transaction_split_parts ?? []).map((part) => ({
    categoryId: part.category_id,
    amountMinor: minor(part.amount_minor, "split part amount"),
    ...(categories.get(part.category_id)?.counts_in_totals === false ? { categoryOutsideTotals: true } : {}),
  }));
  return {
    id: record.id,
    direction: record.direction as Direction,
    amountMinor: minor(record.amount_minor, "amount_minor"),
    currency: record.currency,
    merchant: listTitle(record.merchant_display, record.description_raw),
    categoryId: record.category_id,
    categoryIsOwnTransfer: category?.is_own_transfer === true,
    categoryOutsideTotals: category?.counts_in_totals === false,
    excludedFromTotals: record.excluded_from_totals,
    paired: isPaired(record.transaction_pair_members),
    counterpartyNumber: record.counterparty_number,
    extraParts,
    transactionDateResolved: record.transaction_date_resolved,
    holdState: holdStateOf(record.hold_state),
    purchaseArrivedAt: recordArrival(record),
  };
}

/**
 * AC17c, from the record alone: the hold's `inserted_at` when a hold points at the row
 * (`taken_over_by`), else the row's own; `null` when the one it needs is not a string.
 */
function recordArrival(record: InsertedRecord): string | null {
  if (typeof record.taken_over_by === "string") {
    return typeof record.taken_over_inserted_at === "string" ? record.taken_over_inserted_at : null;
  }
  return typeof record.inserted_at === "string" ? record.inserted_at : null;
}

/**
 * AC17c: each row's `purchaseArrivedAt` as the purchase's — the `inserted_at` of the row its purchase
 * key names (`purchaseKey` over `takeOvers`): its own when it took no hold over, else the hold's. The
 * hold's instant is read from the records (a hold among them, or a booked row's
 * `taken_over_inserted_at`); a take-over whose hold's instant is in neither — the run paired it, but
 * the read no longer shows the hold pointing at the row — leaves the arrival unknown (`null`), so the
 * row's own, later `inserted_at` is never used in its place.
 */
export function withPurchaseArrival<T extends SyncRow>(
  rows: readonly T[],
  records: readonly InsertedRecord[],
  takeOvers: readonly HoldMatch[],
): T[] {
  const insertedAt = new Map<string, string>();
  for (const record of records) {
    if (typeof record.inserted_at === "string") insertedAt.set(record.id, record.inserted_at);
  }
  for (const record of records) {
    if (typeof record.taken_over_by === "string" && typeof record.taken_over_inserted_at === "string") {
      if (!insertedAt.has(record.taken_over_by)) insertedAt.set(record.taken_over_by, record.taken_over_inserted_at);
    }
  }
  return rows.map((row) => {
    const key = purchaseKey(row.id, takeOvers);
    if (key === row.id) return row;
    return { ...row, purchaseArrivedAt: insertedAt.get(key) ?? null };
  });
}

function holdStateOf(value: unknown): SyncRow["holdState"] {
  if (value === undefined || value === null) return null;
  if (value === "pending" || value === "paired" || value === "expired") return value;
  throw new Error("notify: unexpected hold_state");
}

/**
 * Every hold take-over the read-back rows show, whichever run made it: a paired hold among them
 * (`paired_with`), and a booked row among them that a hold points at (`taken_over_by`). (e) keys a
 * purchase by its hold whenever there is one (§6), and a booked row the bank re-delivers days after
 * it took a hold over is upserted again — keyed by its own id it would send (e) a second time for
 * the same purchase (AC15a).
 */
export function takeOversFrom(records: readonly InsertedRecord[]): HoldMatch[] {
  const matches: HoldMatch[] = [];
  for (const record of records) {
    if (typeof record.paired_with === "string") matches.push({ holdId: record.id, bookedId: record.paired_with });
    if (typeof record.taken_over_by === "string") matches.push({ holdId: record.taken_over_by, bookedId: record.id });
  }
  return matches;
}

/**
 * The read-back rows in the order the run inserted them (`insertedIds`) — the order the per-sync
 * body names its merchants in (`perSyncBody`: "the caller's order decides"), never the read's. A row
 * no longer there (deleted meanwhile) is left out.
 */
export function inInsertedOrder<T extends { id: string }>(insertedIds: readonly string[], records: readonly T[]): T[] {
  const byId = new Map(records.map((record) => [record.id, record]));
  const ordered: T[] = [];
  for (const id of insertedIds) {
    const record = byId.get(id);
    if (record !== undefined) ordered.push(record);
  }
  return ordered;
}

// ---------------------------------------------------------------------------------------------
// The step
// ---------------------------------------------------------------------------------------------

export interface SyncNotifyPorts extends DeliveryPorts {
  /** The delivery configuration; throws when it is missing or invalid (`deliveryConfigFrom`). */
  deliveryConfig(): Promise<DeliveryConfig>;
  /** Every household member with their effective settings (`notification_settings_effective()`). */
  readMembers(): Promise<Member[]>;
  /**
   * These `transactions` rows (any order), with their pair member and split parts embedded, their
   * `inserted_at`, `hold_state` and `paired_with`, and `taken_over_by` with `taken_over_inserted_at`
   * (the hold pointing at each, if any, and that hold's `inserted_at`).
   */
  readTransactions(ids: readonly string[]): Promise<InsertedRecord[]>;
  /** Every `categories` row's flags. */
  readCategories(): Promise<CategoryRecord[]>;
  /** Every household account's `accounts.own_number` that is set. */
  readHouseholdAccountNumbers(): Promise<string[]>;
}

export interface SyncNotifyInput {
  /** `sync_runs.id` of the run: (a)'s occurrence key (§6). */
  runId: string;
  /** The run's frozen instant (`ports.now()` of `runSync`): `SYNC_NOTIFY_RECENT_DAYS` counts back from its Warsaw date. */
  runAt: Date;
  track: SyncNotifyTrack;
}

/** `nothing_inserted`: the run upserted no row at all (so it inserted none either). */
export type SyncNotifySummary =
  | { outcome: "nothing_inserted" }
  | { outcome: "untracked" }
  | { outcome: "switched_off" }
  | { outcome: "misconfigured" }
  | { outcome: "failed"; stage: "read" | "decide" }
  | { outcome: "delivered"; tally: DeliveryTally };

/** The sync's notifications for one finished run (see the file header). Never throws. */
export async function notifyAfterSync(input: SyncNotifyInput, ports: SyncNotifyPorts): Promise<SyncNotifySummary> {
  try {
    const { track } = input;
    if (track.complete && track.insertedIds.length === 0 && track.upsertedIds.length === 0) {
      return { outcome: "nothing_inserted" };
    }
    if (!track.complete) {
      ports.log("sync notify: inserted rows not known, nothing sent");
      return { outcome: "untracked" };
    }

    try {
      if (!(await ports.notificationsEnabled())) {
        ports.log("sync notify: switched off");
        return { outcome: "switched_off" };
      }
    } catch {
      ports.log("sync notify: switch not readable");
      return { outcome: "failed", stage: "read" };
    }

    let config: DeliveryConfig;
    try {
      config = await ports.deliveryConfig();
    } catch (error) {
      // A DeliveryConfigError names the missing variable, never its value; anything else is not echoed.
      ports.log("sync notify: misconfigured", {
        reason: error instanceof DeliveryConfigError ? error.message : "unknown",
      });
      return { outcome: "misconfigured" };
    }

    let members: Member[];
    let insertedRows: SyncRow[];
    let upsertedRows: SyncRow[];
    let spendTakeOvers: HoldMatch[];
    let householdAccountNumbers: string[];
    try {
      // Every upserted row (inserted ones included: `trackInserted` adds to both lists).
      const ids = [...track.upsertedIds];
      const known = new Set(ids);
      for (const id of track.insertedIds) if (!known.has(id)) ids.push(id);
      const [readMembers, records, categories, numbers] = await Promise.all([
        ports.readMembers(),
        ports.readTransactions(ids),
        ports.readCategories(),
        ports.readHouseholdAccountNumbers(),
      ]);
      const byId = new Map(categories.map((category) => [category.id, category]));
      members = readMembers;
      const mapped = new Map(records.map((record) => [record.id, spendRowFrom(record, byId)]));
      const ordered = (list: readonly string[]) => inInsertedOrder(list, [...mapped.values()]);
      insertedRows = ordered(track.insertedIds);
      spendTakeOvers = [...track.takeOvers, ...takeOversFrom(records)];
      // AC17c: (e) reads each purchase's arrival — the hold's `inserted_at` for a take-over.
      upsertedRows = withPurchaseArrival(ordered(ids), records, spendTakeOvers);
      householdAccountNumbers = numbers;
    } catch {
      ports.log("sync notify: read failed");
      return { outcome: "failed", stage: "read" };
    }

    let notifications: Notification[];
    try {
      notifications = [
        // (a): the rows this run inserted, less this run's take-overs (AC9, AC10).
        ...decideNewRowsPerSync({ runId: input.runId, now: input.runAt, inserted: insertedRows, takeOvers: track.takeOvers, members }),
        // (e): every row this run upserted, inserted or updated (AC15: "first reaches"), keyed by
        // every take-over the rows show (AC15a); the once-guard drops what was already sent.
        ...decideLargeSpend({ now: input.runAt, inserted: upsertedRows, takeOvers: spendTakeOvers, householdAccountNumbers, members }),
      ];
    } catch {
      ports.log("sync notify: decision failed");
      return { outcome: "failed", stage: "decide" };
    }

    const tally = await deliver(notifications, ports, config);
    ports.log("sync notify: done", { ...tally });
    return { outcome: "delivered", tally };
  } catch {
    try {
      ports.log("sync notify: failed");
    } catch {
      // A log port that throws must not reach the run either.
    }
    return { outcome: "failed", stage: "read" };
  }
}

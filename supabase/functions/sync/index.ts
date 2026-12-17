// Thin wrapper: I/O only. Everything worth testing lives in
// ../_shared/eb/ — see AGENTS.md "Shape" and docs/decisions.md,
// 2026-09-18. This file supplies the real `fetch`, the real supabase-js
// client and the real clock, and does nothing else.
//
// Excluded from tsconfig.json (`supabase/functions/*/index.ts` in the
// `exclude` list), so nothing here is typechecked by `npm run typecheck` —
// kept thin on purpose, and every branch of real logic lives in a module
// Vitest can reach.
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.116.0";

import { balancesEndpoint, type FetchBalancesResult, type ParsedBalance } from "../_shared/eb/balances.ts";
import { checkSyncTrigger, SYNC_TRIGGER_ENV_VAR, SYNC_TRIGGER_HEADER } from "../_shared/eb/callerAuth.ts";
import {
  monotonicElapsedMs,
  postRunStepMayStart,
  runDeadlineFromEnv,
  sendMayStart,
  SYNC_TEST_RUN_DEADLINE_ENV_VAR,
} from "../_shared/eb/deadline.ts";
import { signApplicationJwt } from "../_shared/eb/jwt.ts";
import { RawPageStoredError, UnresolvableAccountError } from "../_shared/eb/pageChain.ts";
import type { FetchPageResult, StorePageResult } from "../_shared/eb/pageChain.ts";
import { toRawTextPayload } from "../_shared/eb/rawResponseText.ts";
import { abandonCutoff, runSync } from "../_shared/eb/syncRun.ts";
import type { ConnectionOutcome, ConnectionToSync, SyncRunPorts } from "../_shared/eb/syncRun.ts";
import {
  accountUidFromTransactionsEndpoint,
  isHoldTransactionsEndpoint,
  isTransactionsEndpoint,
  transactionsEndpoint,
} from "../_shared/eb/transactions.ts";
import type { PendingHold } from "../_shared/holds/expire.ts";
import type { BookedCandidate, HoldCandidate } from "../_shared/holds/match.ts";
import { holdPairingWindows, type HoldPairingWindows } from "../_shared/holds/window.ts";
import { planMerchantCategories } from "../_shared/categorise/lookup.ts";
import type {
  ArrivedTransaction,
  MerchantPairRow,
  MerchantSettingsRow,
} from "../_shared/categorise/lookup.ts";
import { chunk, postgrestInList } from "../_shared/categorise/postgrest.ts";
import { runOwnTransferPairing } from "../_shared/pairs/run.ts";
import { mapperFor } from "../_shared/normalise/mapper.ts";
import { toUpsertRow } from "../_shared/normalise/transaction.ts";
import type { MerchantSource } from "../_shared/normalise/transaction.ts";
import type { ConnectionRecord } from "../_shared/health/freshness.ts";
import { SYNC_RUNS_READ, syncRunFromRow, type SyncRunRow } from "../_shared/health/syncReadings.ts";
import { deliveryConfigFrom } from "../_shared/notify/deliver.ts";
import { notifyAfterSyncFailure, type SyncFailurePorts } from "../_shared/notify/syncFailure.ts";
import {
  newSyncNotifyTrack,
  notifyAfterSync,
  pageUpsert,
  trackUpsert,
  type CategoryRecord,
  type InsertedRecord,
  type SyncNotifyPorts,
  type SyncNotifyTrack,
} from "../_shared/notify/fromSync.ts";
import { memberFromEffectiveRow } from "../_shared/notify/settings.ts";

// D1.4-I: the injection seam. Defaults to the real Enable Banking API, so
// omitting the variable in production is the safe, correct default; a test
// stub sets it to point at itself instead.
const EB_BASE_URL = Deno.env.get("EB_BASE_URL") ?? "https://api.enablebanking.com";

// #154: a bank request's timeout is no longer a constant here. runSync decides
// it per request — `min(REQUEST_TIMEOUT_MS, deadline − now)`, see
// ../_shared/eb/deadline.ts — and hands it to fetchBalances/fetchPage below.

type SyncRequestBody = { ok: true; connectionId: string | null } | { ok: false };

/**
 * D1.7-E: the optional `connection_id` this deployment's own scripts/run-sync/
 * sends, and the scheduled path (phase 4) never will. The gate above this
 * call already refused anyone without the trigger secret, so this only
 * decides what an *already-authorized* caller may ask for.
 *
 * An empty body — no body at all, exactly what the scheduled path sends —
 * is "sync every active connection", not malformed. Anything else that is
 * not valid JSON, or that parses to something other than a plain object,
 * or whose `connection_id` (when present) is not a non-empty string, is
 * refused outright rather than silently treated as "sync every
 * connection" (D1.7-E) — the one reading that could quietly spend PSD2
 * accesses on banks nobody asked to sync. An object with `connection_id`
 * absent, or with unrelated extra fields alongside a valid one, is
 * accepted — only `connection_id` is ever read.
 */
function parseSyncRequestBody(rawText: string): SyncRequestBody {
  const trimmed = rawText.trim();
  if (trimmed.length === 0) return { ok: true, connectionId: null };

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { ok: false };
  }

  const record = parsed as Record<string, unknown>;
  if (!("connection_id" in record)) return { ok: true, connectionId: null };

  const value = record["connection_id"];
  if (typeof value !== "string" || value.length === 0) return { ok: false };
  return { ok: true, connectionId: value };
}

Deno.serve(async (req) => {
  // #154 D1: the run's own monotonic clock, started the moment the request
  // arrives — the closest point to the platform's 150 s wall-clock kill this
  // code can see. runSync's deadline and the post-run steps' limit (D6) are
  // both measured on it; `now` below stays the frozen instant it always was.
  const elapsedMs = monotonicElapsedMs();

  // Correction to D1.4-C (.ai/review/1.4-caller-gate.md, 2026-09-20):
  // refuse any caller that does not present this deployment's own
  // SYNC_TRIGGER_SECRET in the X-Finhub-Sync-Trigger header, before
  // touching the database or the bank at all. This stands alongside — not
  // instead of — the platform gate (`verify_jwt` in supabase/config.toml,
  // which requires a project key just to reach this function at all).
  //
  // A missing secret fails closed (every caller refused) but is answered
  // distinguishably from "your header is wrong": the same 500 "Server
  // misconfigured" this function already uses below for any other missing
  // required environment variable, rather than 403 — so a deployment whose
  // secret was never set is diagnosable without log access, and does not
  // read as "an attacker was refused". A refused call claims no access and
  // makes no bank request — everything below this check is unreachable for
  // it either way.
  const syncTriggerSecret = Deno.env.get(SYNC_TRIGGER_ENV_VAR);
  const syncTriggerCheck = checkSyncTrigger(req.headers.get(SYNC_TRIGGER_HEADER), syncTriggerSecret);
  if (syncTriggerCheck === "misconfigured") {
    return new Response("Server misconfigured", { status: 500 });
  }
  if (syncTriggerCheck === "refused") {
    return new Response("Forbidden", { status: 403 });
  }

  // D1.7-E: read once, right after the trigger check and before anything
  // else — including before the "misconfigured" env checks below, so a
  // malformed body from an already-authorized caller is refused on its
  // own terms rather than mixed up with a deployment problem. The gate
  // above this point is unmoved by any of this: nothing here widens who
  // may call this function, only what an already-authorized caller may
  // ask for.
  let requestBodyText: string;
  try {
    requestBodyText = await req.text();
  } catch {
    return new Response("Bad Request", { status: 400 });
  }
  const parsedBody = parseSyncRequestBody(requestBodyText);
  if (!parsedBody.ok) {
    return new Response("Bad Request", { status: 400 });
  }
  const requestedConnectionId = parsedBody.connectionId;

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const ebAppId = Deno.env.get("EB_APP_ID");
  const ebPrivateKeyPem = Deno.env.get("EB_PRIVATE_KEY_PEM");
  if (!supabaseUrl || !serviceRoleKey || !ebAppId || !ebPrivateKeyPem) {
    return new Response("Server misconfigured", { status: 500 });
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey);
  const now = new Date();
  const token = await signApplicationJwt(ebAppId, ebPrivateKeyPem, now);

  // Step 1.5, D1.5-I / AC11: the run-wide total of normalised transactions
  // with no merchant, accumulated across every page as it is normalised
  // (see storeRawPayload below) and written to sync_runs once the run
  // itself has finished — runSync's own ports have no field for it, so
  // nothing about step 1.4's already-verified port shapes has to change.
  let withoutMerchantCount = 0;

  // Step 2.1, D2.1-A: which mapper normalises a page is chosen by that
  // page's connection's institution_name, and that column is not part of
  // ConnectionToSync/SyncRunPorts's shape (see syncRun.ts — adding it there
  // would be a new required port change, out of this step's scope). This
  // request-scoped map is the smallest way to carry it from
  // listActiveConnections (which reads the row) to normaliseAndUpsertPage
  // (which needs it, only for a page whose endpoint is a transactions
  // endpoint — see accountUidFromTransactionsEndpoint's early return there).
  const institutionNameByConnectionId = new Map<string, string>();

  // Job 5 §10, the rollback switch: exactly "false" turns the hold chains,
  // pairing and expiry off. Unset, or any other value, means enabled. Read
  // here and nowhere else; runSync only receives the boolean.
  const holdsEnabled = Deno.env.get("HOLDS_ENABLED") !== "false";

  // #149 P3: what this run inserted and which holds its hold carry paired, tracked as it writes
  // (`_shared/notify/fromSync.ts`, `SyncNotifyTrack`) for the notifications sent once the run is
  // recorded. Request-scoped like `withoutMerchantCount`; nothing about the run reads it.
  const notifyTrack = newSyncNotifyTrack();

  // #154: the test-only deadline override (`SYNC_TEST_RUN_DEADLINE_MS`). The
  // production function never has this variable; unset — or set to anything
  // that is not a whole number of milliseconds between 1 and 120 000 — the
  // deadline is RUN_DEADLINE_MS (`runDeadlineFromEnv`).
  const runDeadlineMs = runDeadlineFromEnv(Deno.env.get(SYNC_TEST_RUN_DEADLINE_ENV_VAR));

  const ports: SyncRunPorts = {
    now: () => now,
    elapsedMs,
    runDeadlineMs,
    listActiveConnections: () =>
      listActiveConnections(supabase, requestedConnectionId, institutionNameByConnectionId),
    markConnectionExpired: (connectionId) => markConnectionExpired(supabase, connectionId),
    markConnectionRejected: (connectionId) => markConnectionRejected(supabase, connectionId),
    claimConnectionAccess: (connectionId) => claimConnectionAccess(supabase, connectionId),
    fetchBalances: (params) => fetchBalances(token, params),
    storeAccountBalances: (params) => storeAccountBalances(supabase, params),
    fetchPage: (params) => fetchPage(token, params),
    storeRawPayload: async (params) => {
      const result = await storeRawPayload(supabase, params, institutionNameByConnectionId, notifyTrack);
      withoutMerchantCount += result.withoutMerchantCount ?? 0;
      return result;
    },
    updateAccountResumeState: (params) => updateAccountResumeState(supabase, params),
    holdsEnabled,
    readHoldPools: (params) => readHoldPools(supabase, params),
    pairHold: async (params) => {
      await pairHold(supabase, params);
      // #149 P3: recorded only once `pair_hold` returned without error — a take-over this run made.
      notifyTrack.takeOvers.push({ holdId: params.holdId, bookedId: params.bookedId });
    },
    readPendingHolds: (params) => readPendingHolds(supabase, params),
    expireHolds: (params) => expireHolds(supabase, params),
    recordConnectionFailure: (params) => recordConnectionFailure(supabase, params),
    createRun: (startedAt) => createRun(supabase, startedAt),
    finishRun: (params) => finishRun(supabase, params),
  };

  // #154 D6: each post-run step below starts only while at least 15 s
  // remain before 140 s of this request's clock (`postRunStepMayStart`), so
  // nothing is still running when the platform kills the function at 150 s.
  // A step skipped for time is logged by name and changes nothing about the
  // run, exactly like a step that failed: the next run repeats it.
  const postRunStepMayStartNow = (step: string): boolean => {
    if (postRunStepMayStart(elapsedMs())) return true;
    console.log(JSON.stringify({ event: "sync post-run step skipped for time", step }));
    return false;
  };

  // Sync errors told apart (SE3, spec §4.9, AC20–AC22, AC31): the push after a failed run. It reads
  // only what the run has recorded, so it needs `runId` and nothing else of the run; `recordedRunId`
  // is set the moment `runSync` returns, which is how the catch below reaches the step too when a
  // write after the run (`recordSuccessfulSync`) throws on a run that is already recorded. Never
  // throws, never retries (push spec AC20). Runs once.
  let recordedRunId: string | null = null;
  let failurePushesTried = false;
  const sendFailurePushes = async (runId: string): Promise<void> => {
    if (failurePushesTried) return;
    failurePushesTried = true;
    if (!postRunStepMayStartNow("sync_failure_notifications")) return;
    try {
      const summary = await notifyAfterSyncFailure(
        { runId, runAt: now },
        failurePorts(supabase, elapsedMs),
      );
      if (summary.outcome !== "nothing_to_send") {
        console.log(JSON.stringify({ event: "sync failure notify", outcome: summary.outcome }));
      }
    } catch {
      console.error("sync failure notifications failed; the run is unaffected");
    }
  };

  try {
    // D1.7-B: before this run's own sync_runs row exists, close out any
    // earlier row a worker never got the chance to finish itself. See
    // supabase/functions/_shared/eb/syncRun.ts's RUN_ABANDON_THRESHOLD_MS
    // and abandonCutoff for the boundary (five minutes, from the measured
    // 150 s kill, #154 D8). Deliberately not folded into SyncRunPorts: this is
    // bookkeeping over rows outside any one run, not a step inside one,
    // and a new required port would break every existing fixture built
    // against the current SyncRunPorts shape for a change this step does
    // not own (see the implementer's report).
    await abandonStaleRuns(supabase, abandonCutoff(now));

    const result = await runSync(ports);
    // The run is recorded (`finishRun` ran inside `runSync`): from here the failure push can be sent.
    recordedRunId = result.runId;

    // #154 round 2: everything that records this run's own result is written
    // here, straight after runSync — before any post-run step — so a step that
    // runs into the platform's 150 s kill can never lose it. `finishRun` (the
    // sync_runs row's status, counts and outcomes) already ran inside runSync,
    // before it returned; what follows are the two writes runSync leaves to
    // this file: AC16's per-connection timestamps (which also clear
    // `last_error`, AC45) and AC11's without-merchant total. None of the
    // post-run steps below reads either.
    //
    // AC16: exactly the connections runSync reported as successful this
    // run (result.successfulConnectionIds — see syncRun.ts) get
    // last_successful_sync_at moved forward, to `now`: the same frozen
    // instant this whole run used throughout (ports.now()), not a fresh
    // read of the clock at this later point, so the *next* run's window
    // is anchored to when this run started. A connection that failed —
    // even after fetching some pages — or was skipped by the access
    // budget is absent from that list and keeps whatever timestamp it
    // already had; moving it would silently shrink that connection's next
    // window and lose transactions that were never fetched (the trap
    // AC16's second half exists to prevent).
    for (const connectionId of result.successfulConnectionIds) {
      await recordSuccessfulSync(supabase, connectionId, now);
    }

    // Best-effort: the run itself already completed and was recorded by
    // finishRun (inside runSync). If this second write fails, the run's own outcome is
    // still correct; only AC11's total would read as its default of 0.
    await supabase
      .from("sync_runs")
      .update({ without_merchant_count: withoutMerchantCount })
      .eq("id", result.runId);

    // Sync errors told apart (SE3, §4.9): the first post-run step, before the optional ones below, so
    // that time rarely skips it. Its sends are bounded by `mayStartSend` (no new send past 140 s) and
    // each push request by SYNC_PUSH_TIMEOUT_MS.
    await sendFailurePushes(result.runId);

    // Soft-close AC11: after every fetch, so it can never block one, and
    // outside runSync's per-connection accounting, so a failure here marks
    // no account and not the run as failed. No marker is written on failure
    // and the next run retries.
    if (postRunStepMayStartNow("closed_month_categorisation")) {
      try {
        await categoriseSkippedClosedMonthRows(supabase);
      } catch {
        console.error("one-time closed-month categorisation pass failed; it will be retried");
      }
    }

    // Sosna spec AC26/AC27: own-transfer pairing over every unpaired candidate, after this run's
    // writes. Its own try/catch and a fixed message: it has no way to fail the run, which has
    // already spent a PSD2 access, and the next run pairs what this one missed. Reads the switch
    // first and does nothing while pairing is off.
    if (postRunStepMayStartNow("own_transfer_pairing")) {
      try {
        await runOwnTransferPairing(supabase);
      } catch {
        console.error("own-transfer pairing failed; the next run will retry");
      }
    }

    // Budżet B3b: expired holds keep marks while they remain pairing candidates. The
    // database owns the drop rule; use the pairing pool's boundary and frozen run instant.
    // A failed cleanup never changes this run's result; the next enabled run retries it.
    if (holdsEnabled && postRunStepMayStartNow("budget_drop_stale_hold_marks")) {
      try {
        const { error } = await supabase.rpc("budget_drop_stale_hold_marks", {
          p_expired_before: holdPairingWindows(now).expiredHoldsFrom,
        });
        if (error) throw new Error("stale hold budget mark cleanup failed");
      } catch {
        console.error("stale hold budget mark cleanup failed; the next run will retry");
      }
    }

    // #149 P3 (push spec §4.2 (a) per sync and (e), §7, AC20, AC21): the notifications, last — after
    // the run's writes, the hold carry and pairing, the stale-mark cleanup, the successful-sync
    // timestamps and the run's own counts above — so nothing a send does, or fails to do, or how long
    // it takes, can change what the run recorded. `notifyAfterSync` never throws; the catch covers
    // building its ports. The response below is the run's result, whatever happened here.
    //
    // #154 D6: the step starts only under the same rule as the steps above;
    // inside it, no new send starts past 140 s (`mayStartSend` in notifyPorts).
    if (postRunStepMayStartNow("sync_notifications")) {
      try {
        const summary = await notifyAfterSync(
          { runId: result.runId, runAt: now, track: notifyTrack },
          notifyPorts(supabase, elapsedMs),
        );
        if (summary.outcome !== "nothing_inserted") {
          console.log(JSON.stringify({ event: "sync notify", outcome: summary.outcome }));
        }
      } catch {
        console.error("sync notifications failed; the run is unaffected");
      }
    }

    return new Response(
      JSON.stringify({
        status: result.status,
        pagesFetched: result.pagesFetched,
        connectionOutcomes: result.connectionOutcomes,
        accessesClaimed: result.accessesClaimed,
      }),
      { headers: { "content-type": "application/json" } },
    );
  } catch {
    // Never surface the underlying error's message here: it could be a
    // Postgres error carrying query text, or anything else unanticipated.
    // AC28's restriction applies to anything this function ever emits.
    //
    // Step 1.7 (D1.7-C) closed the gap this comment used to describe: a
    // throw inside runSync's own per-connection processing — including a
    // malformed-amount parse failure (D1.5-B) surfacing from
    // normaliseAndUpsertPage below — is now caught inside runSync itself,
    // which still calls finishRun with status 'failed' before returning
    // normally, rather than escaping here with the row never finished.
    // What remains uncovered, and lands here: abandonStaleRuns failing
    // before this run's own row exists, a JWT-signing failure before
    // runSync is even called, or the best-effort without_merchant_count
    // update above throwing after a run that already finished
    // successfully and was already recorded.
    //
    // SE3: when the run itself was recorded (`runSync` returned) and a write after it threw
    // (`recordSuccessfulSync`), the failure push for that run is still owed: the banner shows
    // that failure, and so must the phone. A throw before `runSync` returned leaves no recorded run
    // to read — no row at all (`createRun`, the abandon sweep, the JWT), or a row left `running`
    // (`finishRun` threw), which is not read until the next run marks it `abandoned`.
    if (recordedRunId !== null) await sendFailurePushes(recordedRunId);
    return new Response("Sync run failed unexpectedly", { status: 500 });
  }
});

// ---------------------------------------------------------------------------
// #149 P3: the notification ports (`_shared/notify/fromSync.ts`)
// ---------------------------------------------------------------------------

// A push service that does not answer within this is counted as "no answer" and the next send goes
// on. Shorter than notify-checks' 15 s: the sync is called by pg_net with a 60 s timeout
// (20260923110000), and although every record of the run is written before the first send, a
// slow push service should not keep the function alive for long.
const SYNC_PUSH_TIMEOUT_MS = 5_000;

// PostgREST answers at most 1000 rows (known-traps 4): reads that could exceed it page.
const NOTIFY_PAGE = 1000;
// Ids per `in (…)` filter, so a request line stays short.
const NOTIFY_IN_CHUNK = 100;

async function readAllNotify<T>(
  what: string,
  query: (from: number, to: number) => PromiseLike<{ data: unknown; error: { code?: string } | null }>,
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += NOTIFY_PAGE) {
    const { data, error } = await query(from, from + NOTIFY_PAGE - 1);
    if (error) throw new Error(`${what}: ${error.code ?? "error"}`);
    const page = (data ?? []) as T[];
    rows.push(...page);
    if (page.length < NOTIFY_PAGE) return rows;
  }
}

function notifyFail(what: string, error: { code?: string }): never {
  throw new Error(`${what}: ${error.code ?? "error"}`);
}

/**
 * The supabase-js (service_role), `fetch` and clock behind `notifyAfterSync`. The delivery ports
 * are notify-checks' (`supabase/functions/notify-checks/index.ts`), restated: an Edge Function's
 * index.ts cannot import another's, and `_shared` holds no supabase-js. Logs carry an event, a kind,
 * a status and counts only (`deliver.ts`).
 */
function notifyPorts(supabase: SupabaseClient, elapsedMs: () => number): SyncNotifyPorts {
  return {
    now: () => new Date(),
    // #154 D6: no new send starts past 140 s of the run's clock.
    mayStartSend: () => sendMayStart(elapsedMs()),
    log: (event, detail) => console.log(JSON.stringify({ event, ...(detail ?? {}) })),

    deliveryConfig: () =>
      deliveryConfigFrom({
        vapidPrivateJwk: Deno.env.get("VAPID_PRIVATE_JWK"),
        vapidSubject: Deno.env.get("VAPID_SUBJECT"),
        extraOrigins: Deno.env.get("NOTIFY_EXTRA_PUSH_ORIGINS"),
      }),

    notificationsEnabled: async () => {
      const { data, error } = await supabase.rpc("notifications_enabled");
      if (error) notifyFail("notifications_enabled", error);
      return data === true;
    },

    readMembers: async () => {
      const { data, error } = await supabase.rpc("notification_settings_effective");
      if (error) notifyFail("notification_settings_effective", error);
      return ((data ?? []) as unknown[]).map(memberFromEffectiveRow);
    },

    readTransactions: async (ids) => {
      const records: InsertedRecord[] = [];
      const takenOverBy = new Map<string, { id: string; insertedAt: string }>();
      for (const part of chunk(ids, NOTIFY_IN_CHUNK)) {
        const { data, error } = await supabase
          .from("transactions")
          .select(
            "id, inserted_at, direction, amount_minor, currency, transaction_date_resolved, merchant_display, description_raw, category_id, excluded_from_totals, counterparty_number, hold_state, paired_with, transaction_pair_members(pair_id), transaction_split_parts(category_id, amount_minor)",
          )
          .in("id", part)
          .order("id", { ascending: true });
        if (error) notifyFail("transactions", error);
        records.push(...((data ?? []) as InsertedRecord[]));
        // The holds pointing at these rows (`paired_with` is unique, 20261001130000): a booked row's
        // take-over, whichever run made it, with the hold's `inserted_at` — the purchase's arrival (AC17c).
        const holds = await supabase
          .from("transactions")
          .select("id, paired_with, inserted_at")
          .in("paired_with", part)
          .order("id", { ascending: true });
        if (holds.error) notifyFail("transactions", holds.error);
        for (const hold of (holds.data ?? []) as { id: string; paired_with: string; inserted_at: string }[]) {
          takenOverBy.set(hold.paired_with, { id: hold.id, insertedAt: hold.inserted_at });
        }
      }
      return records.map((record) => {
        const hold = takenOverBy.get(record.id);
        return { ...record, taken_over_by: hold?.id ?? null, taken_over_inserted_at: hold?.insertedAt ?? null };
      });
    },

    readCategories: () =>
      readAllNotify<CategoryRecord>("categories", (from, to) =>
        supabase
          .from("categories")
          .select("id, is_own_transfer, counts_in_totals")
          .order("id", { ascending: true })
          .range(from, to),
      ),

    readHouseholdAccountNumbers: async () => {
      const rows = await readAllNotify<{ own_number: string }>("accounts", (from, to) =>
        supabase
          .from("accounts")
          .select("own_number")
          .not("own_number", "is", null)
          .order("id", { ascending: true })
          .range(from, to),
      );
      return rows.map((row) => row.own_number);
    },

    claimOccurrence: async ({ userId, kind, occurrenceKey }) => {
      const { data, error } = await supabase
        .from("notification_sent")
        .upsert(
          { user_id: userId, kind, occurrence_key: occurrenceKey },
          { onConflict: "user_id,kind,occurrence_key", ignoreDuplicates: true },
        )
        .select("user_id");
      if (error) notifyFail("notification_sent", error);
      return ((data ?? []) as unknown[]).length === 1;
    },

    listSubscriptions: async (userId) => {
      const { data, error } = await supabase
        .from("push_subscriptions")
        .select("id, endpoint, p256dh, auth")
        .eq("user_id", userId)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true });
      if (error) notifyFail("push_subscriptions", error);
      return (data ?? []) as { id: string; endpoint: string; p256dh: string; auth: string }[];
    },

    subscriptionExists: async (subscriptionId) => {
      const { data, error } = await supabase.from("push_subscriptions").select("id").eq("id", subscriptionId);
      if (error) notifyFail("push_subscriptions", error);
      return ((data ?? []) as unknown[]).length === 1;
    },

    post: async (request) => {
      try {
        const response = await fetch(request.url, {
          method: request.method,
          headers: request.headers,
          body: request.body,
          redirect: "manual",
          signal: AbortSignal.timeout(SYNC_PUSH_TIMEOUT_MS),
        });
        await response.body?.cancel();
        return response.status;
      } catch {
        return null;
      }
    },

    deleteSubscription: async (subscriptionId) => {
      const { error } = await supabase.from("push_subscriptions").delete().eq("id", subscriptionId);
      if (error) notifyFail("push_subscriptions", error);
    },

    stampSuccess: async (subscriptionId) => {
      const { error } = await supabase
        .from("push_subscriptions")
        .update({ last_success_at: new Date().toISOString() })
        .eq("id", subscriptionId);
      if (error) notifyFail("push_subscriptions", error);
    },
  };
}

/**
 * SE3: the ports of `notifyAfterSyncFailure` (`_shared/notify/syncFailure.ts`) — `notifyPorts`'
 * delivery ports and members read, plus the reads the sync banners are computed from, as the
 * screens read them (`src/lib/health/data.ts`): the newest 60 runs with their outcomes, the
 * connections, the accounts with a connection, the accesses of the last 48 h. Every read is ordered
 * explicitly and far under PostgREST's 1000 rows, or paged (known-traps 4, 5). Service role: the
 * run just recorded is read back, like the other notification reads.
 */
function failurePorts(supabase: SupabaseClient, elapsedMs: () => number): SyncFailurePorts {
  return {
    ...notifyPorts(supabase, elapsedMs),

    readConnections: async () => {
      const rows = await readAllNotify<{
        id: string;
        institution_name: string;
        created_at: string;
        status: ConnectionRecord["status"];
        consent_valid_until: string;
        last_successful_sync_at: string | null;
        last_error: string | null;
      }>("bank_connections", (from, to) =>
        supabase
          .from("bank_connections")
          .select("id, institution_name, created_at, status, consent_valid_until, last_successful_sync_at, last_error")
          .order("id", { ascending: true })
          .range(from, to),
      );
      return rows.map((row) => ({
        id: row.id,
        institutionName: row.institution_name,
        createdAt: row.created_at,
        status: row.status,
        consentValidUntil: row.consent_valid_until,
        lastSuccessfulSyncAt: row.last_successful_sync_at,
        lastError: row.last_error,
      }));
    },

    readSyncRuns: async () => {
      const { data, error } = await supabase
        .from("sync_runs")
        .select("id, started_at, status, connection_outcomes")
        .order("started_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(SYNC_RUNS_READ);
      if (error) notifyFail("sync_runs", error);
      return ((data ?? []) as SyncRunRow[]).map(syncRunFromRow);
    },

    readConnectionAccounts: async () => {
      const rows = await readAllNotify<{
        id: string;
        connection_id: string;
        eb_account_uid: string | null;
        kind: string;
      }>("accounts", (from, to) =>
        supabase
          .from("accounts")
          .select("id, connection_id, eb_account_uid, kind")
          .not("connection_id", "is", null)
          .order("id", { ascending: true })
          .range(from, to),
      );
      // An uploaded account has no `eb_account_uid`; it also has no connection, which the read filtered out.
      return rows.flatMap((row) =>
        row.eb_account_uid === null
          ? []
          : [{ id: row.id, connectionId: row.connection_id, ebAccountUid: row.eb_account_uid, kind: row.kind }],
      );
    },

    readConnectionAccesses: async (since) => {
      const { data, error } = await supabase
        .from("connection_accesses")
        .select("connection_id, accessed_at")
        .gte("accessed_at", since.toISOString())
        .order("accessed_at", { ascending: false });
      if (error) notifyFail("connection_accesses", error);
      return ((data ?? []) as { connection_id: string; accessed_at: string }[]).map((row) => ({
        connectionId: row.connection_id,
        accessedAt: row.accessed_at,
      }));
    },
  };
}

// ---------------------------------------------------------------------------
// Ports: real I/O
// ---------------------------------------------------------------------------

interface RawAccountRow {
  id: string;
  eb_account_uid: string;
  // Step 1.6: read alongside the resume bookmarks, never written by
  // listActiveConnections — AC32's second sentence means this column is
  // read-only from the sync's point of view; only `kind` is ever written
  // here (storeAccountBalances below).
  product: string | null;
  resume_continuation_key: string | null;
  resume_date_from: string | null;
}

interface RawConnectionRow {
  id: string;
  // Step 2.1: read alongside last_successful_sync_at, never written here —
  // this function only ever selects it. See mapperFor's own doc comment
  // for why the value is expected to be exactly "Lazur" or "Orbita".
  institution_name: string;
  last_successful_sync_at: string | null;
  // Step 4.2, AC17/AC36: the consent expiry the bank actually granted,
  // read here so runSync can decide per connection whether it is already
  // expired (isConsentExpired). Never written by this function — only
  // markConnectionExpired below writes bank_connections.status.
  consent_valid_until: string;
  accounts: RawAccountRow[] | null;
}

/**
 * D1.7-E: `connectionId` is `null` for the scheduled path's own shape
 * ("every active connection") and the local trigger's own "sync
 * everything" call; a non-null value restricts to that one connection.
 *
 * A connection id that does not exist, is not active, or belongs to
 * nothing all read the same way here — the `.eq("id", ...)` filter simply
 * matches zero rows, so `connections` below is empty and the run
 * considers zero connections: status `nothing_synced` (AC44,
 * docs/decisions.md, 2026-09-23 — corrected from D1.7-A's `completed`,
 * which read a run that did nothing as indistinguishable from one that
 * succeeded), zero accesses claimed, exactly like the ordinary "no active
 * connections" case already covered at step 1.4/1.6. No separate
 * "connection not found" error path exists, and none is needed: no bank
 * is ever called and no PSD2 access is ever spent either way.
 */
async function listActiveConnections(
  supabase: SupabaseClient,
  connectionId: string | null,
  institutionNameByConnectionId: Map<string, string>,
): Promise<ConnectionToSync[]> {
  let query = supabase
    .from("bank_connections")
    .select(
      "id, institution_name, last_successful_sync_at, consent_valid_until, accounts(id, eb_account_uid, product, resume_continuation_key, resume_date_from)",
    )
    .eq("status", "active")
    // #154 D5: a defined order for runSync's oldest-success-first sort to keep
    // on ties (`orderConnectionsForRun` is stable) — creation time, then id.
    // Without it PostgREST's order is whatever the planner returns
    // (known-traps 5).
    .order("created_at", { ascending: true })
    .order("id", { ascending: true });
  if (connectionId !== null) {
    query = query.eq("id", connectionId);
  }
  const { data, error } = await query.returns<RawConnectionRow[]>();
  if (error) throw new Error("failed to list active connections");

  const rows = data ?? [];
  // Step 2.1: populate the map normaliseAndUpsertPage reads from, for
  // every connection this run is even considering — before runSync ever
  // calls a port that could need it.
  for (const row of rows) {
    institutionNameByConnectionId.set(row.id, row.institution_name);
  }

  return rows.map((row) => ({
    id: row.id,
    lastSuccessfulSyncAt: row.last_successful_sync_at ? new Date(row.last_successful_sync_at) : null,
    consentValidUntil: new Date(row.consent_valid_until),
    institutionName: row.institution_name,
    accounts: (row.accounts ?? []).map((account) => ({
      id: account.id,
      ebAccountUid: account.eb_account_uid,
      product: account.product,
      resumeContinuationKey: account.resume_continuation_key,
      resumeDateFrom: account.resume_date_from,
    })),
  }));
}

/**
 * Step 4.2, AC17: writes `status = 'expired'`, and only on a row that is
 * still `active` — the same "only when it still holds" guard the bootstrap
 * script's own re-authorisation sweep uses on this column
 * (docs/decisions.md, 2026-09-19). A row already `expired` or `rejected`
 * (by an earlier run, a concurrent one, or a human's own bookkeeping) is
 * left exactly as it is: this is a downgrade-only write, never a promotion
 * back to `active` — that is the bootstrap script's decision alone (§7.0).
 */
async function markConnectionExpired(supabase: SupabaseClient, connectionId: string): Promise<void> {
  const { error } = await supabase
    .from("bank_connections")
    .update({ status: "expired" })
    .eq("id", connectionId)
    .eq("status", "active");
  if (error) throw new Error("failed to mark connection expired");
}

/**
 * A bank request answered 401 `EXPIRED_SESSION` (`isExpiredSessionResponse`,
 * `_shared/eb/expiredSession.ts`): writes `status = 'rejected'`, and only on a
 * row that is still `active` — the guard `markConnectionExpired` has, so a row
 * already `expired` or `rejected` is left as it is and this never promotes
 * anything back to `active` (the bootstrap script's decision alone, §7.0).
 */
async function markConnectionRejected(supabase: SupabaseClient, connectionId: string): Promise<void> {
  const { error } = await supabase
    .from("bank_connections")
    .update({ status: "rejected" })
    .eq("id", connectionId)
    .eq("status", "active");
  if (error) throw new Error("failed to mark connection rejected");
}

async function claimConnectionAccess(
  supabase: SupabaseClient,
  connectionId: string,
): Promise<{ allowed: boolean }> {
  const { data, error } = await supabase.rpc("claim_connection_access", {
    p_connection_id: connectionId,
  });
  if (error) throw new Error("claim_connection_access failed");
  // D1.4-A: a `returns table` function comes back through .rpc() as an
  // array; the row is data[0].
  const rows = data as { allowed: boolean }[] | null;
  const row = Array.isArray(rows) ? rows[0] : undefined;
  if (!row) throw new Error("claim_connection_access returned no row");
  return { allowed: Boolean(row.allowed) };
}

/**
 * Step 1.6: `GET /accounts/{uid}/balances`. Mirrors `fetchPage` below
 * exactly — same timeout, same "read the body as text before deciding
 * whether it parses" ordering (AC4), same error codes — because this
 * endpoint's failure shapes are the same ones D1.4-F already named for
 * transactions. Not refactored into a shared helper with `fetchPage`: out
 * of this step's scope (see the implementer's report).
 */
async function fetchBalances(
  token: string,
  params: { accountUid: string; timeoutMs: number },
): Promise<FetchBalancesResult> {
  const url = new URL(`${EB_BASE_URL}${balancesEndpoint(params.accountUid)}`);

  let response: Response;
  try {
    response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      // #154 D1: runSync's `min(REQUEST_TIMEOUT_MS, deadline − now)`.
      signal: AbortSignal.timeout(params.timeoutMs),
    });
  } catch {
    return { ok: false, errorCode: "network_error" };
  }

  const httpStatus = response.status;
  let rawText: string;
  try {
    rawText = await response.text();
  } catch {
    return { ok: false, errorCode: "body_read_failed", httpStatus };
  }

  let body: unknown;
  let parsedAsJson = true;
  try {
    body = JSON.parse(rawText);
  } catch {
    parsedAsJson = false;
    body = toRawTextPayload(rawText);
  }

  if (!response.ok) {
    return { ok: false, errorCode: `http_${httpStatus}`, body, httpStatus };
  }
  if (!parsedAsJson) {
    return { ok: false, errorCode: "invalid_json", body, httpStatus };
  }
  return { ok: true, body, httpStatus };
}

/**
 * Step 1.6, D1.6-H: writes exactly what `parseBalancesResponse` (called in
 * `syncRun.ts`, before this port is invoked) already derived — this
 * function does no parsing and no deriving of its own, only I/O.
 *
 * The `balances` upsert is keyed on `(account_id, balance_type)` (AC33 —
 * "the latest value per account per type"): a second run with different
 * amounts leaves one row per pair, carrying the new amount. `kind` is
 * written unconditionally, even when `balances` is empty, because AC34's
 * rule ("every other account is a current account") and D1.6-C
 * ("re-evaluated every run; not sticky") both require every run to state
 * an account's kind, not only a run that found both balance types.
 *
 * `fetched_at` is set explicitly to this call's own real time on every
 * upsert (matching `recordConnectionFailure`'s and `finishRun`'s own use of
 * `new Date()` below, not `ports.now()` — the same "real I/O uses the real
 * clock" pattern step 1.4 already established), because a PostgREST
 * merge-duplicates upsert only refreshes a column present in the request
 * body: without this, a second run's row would keep the first run's
 * `fetched_at` even though the amount changed, which contradicts the
 * column's own purpose (D1.6-A: "when did we ask").
 */
async function storeAccountBalances(
  supabase: SupabaseClient,
  params: { accountId: string; balances: ParsedBalance[]; kind: "card" | "current" },
): Promise<void> {
  if (params.balances.length > 0) {
    const fetchedAt = new Date().toISOString();
    const { error: balancesError } = await supabase
      .from("balances")
      .upsert(
        params.balances.map((balance) => ({
          account_id: params.accountId,
          balance_type: balance.balanceType,
          amount_minor: balance.amountMinor,
          currency: balance.currency,
          reference_date: balance.referenceDate,
          fetched_at: fetchedAt,
        })),
        { onConflict: "account_id,balance_type" },
      );
    if (balancesError) throw new Error("balances upsert failed");
  }

  // AC32's second sentence: eb_account_uid/name/product/currency are never
  // written here — `kind` is the only column this step ever sets on
  // `accounts`.
  const { error: kindError } = await supabase
    .from("accounts")
    .update({ kind: params.kind })
    .eq("id", params.accountId);
  if (kindError) throw new Error("failed to update account kind");
}

async function fetchPage(
  token: string,
  params: {
    accountUid: string;
    dateFrom: string;
    continuationKey: string | null;
    transactionStatus: "HOLD" | null;
    timeoutMs: number;
  },
): Promise<FetchPageResult> {
  const url = new URL(`${EB_BASE_URL}${transactionsEndpoint(params.accountUid)}`);
  url.searchParams.set("date_from", params.dateFrom);
  // Job 5 §4.1: `null` sends exactly the booked request, with no
  // `transaction_status` at all (the bank then serves BOOK only,
  // docs/bank-behaviour.md); `HOLD` asks for pending card operations.
  if (params.transactionStatus !== null) url.searchParams.set("transaction_status", params.transactionStatus);
  if (params.continuationKey) url.searchParams.set("continuation_key", params.continuationKey);

  let response: Response;
  try {
    response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      // #154 D1: runSync's `min(REQUEST_TIMEOUT_MS, deadline − now)`.
      signal: AbortSignal.timeout(params.timeoutMs),
    });
  } catch {
    // AC28/D1.4-F: no request detail, no header, no token — a fixed code
    // only. This is also the one case with genuinely nothing to store
    // (AC4): no response ever reached this process.
    return { ok: false, errorCode: "network_error" };
  }

  const httpStatus = response.status;
  let rawText: string;
  try {
    rawText = await response.text();
  } catch {
    // The response arrived but its body could not be read at all. Still
    // nothing to store — there is no body — but the status is known.
    return { ok: false, errorCode: "body_read_failed", httpStatus };
  }

  // AC4: read the body as text before deciding whether it parses, so a
  // non-2xx or a non-JSON reply is still captured rather than discarded —
  // "any response", not only a successful one.
  let body: unknown;
  let parsedAsJson = true;
  try {
    body = JSON.parse(rawText);
  } catch {
    parsedAsJson = false;
    body = toRawTextPayload(rawText);
  }

  if (!response.ok) {
    // The response itself (parsed JSON, or the capped raw_text wrapper) is
    // returned for AC4's sake. What ends up in bank_connections.last_error
    // stays exactly the error code and the endpoint (AC28) — never this
    // body, which the caller stores in raw_payloads and nowhere else.
    return { ok: false, errorCode: `http_${httpStatus}`, body, httpStatus };
  }
  if (!parsedAsJson) {
    return { ok: false, errorCode: "invalid_json", body, httpStatus };
  }
  return { ok: true, body, httpStatus };
}

async function storeRawPayload(
  supabase: SupabaseClient,
  params: {
    connectionId: string;
    endpoint: string;
    pageIndex: number;
    payload: unknown;
    httpStatus: number;
  },
  institutionNameByConnectionId: Map<string, string>,
  notifyTrack: SyncNotifyTrack,
): Promise<StorePageResult & { withoutMerchantCount?: number; droppedHolds?: number }> {
  // AC4/AC5: verbatim, append-only — the row this function's caller has
  // already awaited before reading this page's continuation key. Stored
  // for a failed page too (a refusal is a response), tagged with the real
  // HTTP status so step 1.5 never has to guess a stored row's kind by
  // sniffing its payload shape.
  const { data, error } = await supabase
    .from("raw_payloads")
    .insert({
      connection_id: params.connectionId,
      endpoint: params.endpoint,
      page_index: params.pageIndex,
      payload: params.payload,
      http_status: params.httpStatus,
    })
    // #149 P3: `fetched_at` (the database's `now()` for this insert) tells the rows the upsert below
    // inserts from those it only updates (`pageUpsert`).
    .select("id, fetched_at")
    .single();
  if (error || !data) return { ok: false, errorCode: "raw_payload_write_failed" };

  // Step 1.5, D1.5-A: normalise and upsert THIS page's transactions only
  // now that its raw row is durable — AC4's ordering ("persist verbatim
  // before deriving anything") holds because everything below this line
  // runs strictly after the insert above has resolved. Only a genuine 2xx
  // page is worth the attempt; a stored refusal (AC4 stores those too)
  // never carries a real transactions array, so the selected mapper
  // (step 2.1, mapperFor) would just return nothing for it anyway, but
  // skipping the attempt outright is cheaper and clearer about intent.
  const rawPayloadId = (data as { id: string }).id;
  const pageStoredAt = (data as { fetched_at?: unknown }).fetched_at;
  let withoutMerchantCount = 0;
  let droppedHolds = 0;
  if (params.httpStatus >= 200 && params.httpStatus < 300) {
    // Step 2.1 round 1, AC30: the insert above has already committed, so
    // this page is durably stored regardless of what happens next. A
    // throw from normaliseAndUpsertPage (mapperFor's unknown-institution
    // failure, or the transactions upsert itself failing) is wrapped as
    // RawPageStoredError rather than left bare, so syncRun.ts's own
    // wrapping of this port (the only thing that inspects it) can count
    // this page as fetched before letting the same underlying failure
    // propagate and fail the connection exactly as it already did.
    //
    // Step 3.5b, AC12–AC14: categorisation on arrival runs inside the same
    // `try`, strictly after the upsert has resolved — a failure in it (a
    // query error) is therefore wrapped exactly like an upsert failure, the
    // page is counted, and the connection fails. It is not swallowed: a
    // page whose new rows silently stayed uncategorised would look the same
    // as a page with nothing to categorise. Only a transactions page has
    // rows to categorise (a balances page is stored through this same path).
    try {
      const normalised = await normaliseAndUpsertPage(supabase, {
        connectionId: params.connectionId,
        endpoint: params.endpoint,
        payload: params.payload,
        rawPayloadId,
        institutionName: institutionNameByConnectionId.get(params.connectionId),
        pageStoredAt,
        notifyTrack,
      });
      withoutMerchantCount = normalised.withoutMerchantCount;
      droppedHolds = normalised.droppedHolds;
      if (isTransactionsEndpoint(params.endpoint)) {
        await categoriseArrivedPage(supabase, rawPayloadId);
      }
    } catch (err) {
      throw new RawPageStoredError(err);
    }
  }
  return { ok: true, withoutMerchantCount, droppedHolds };
}

/**
 * Step 1.5, extended at step 2.1: resolves this page's endpoint back to
 * the internal account it belongs to, picks that page's bank mapper by
 * its connection's institution_name (`mapperFor`, D2.1-A — Lazur's and
 * Orbita's mappers are otherwise identical to call: AC6, AC7, AC9/AC8,
 * AC10, AC11, AC42), and upserts the result on `(account_id,
 * entry_reference)` — the dedup key (AC3) — writing only payload-derived
 * columns (AC31, D1.5-H): `toUpsertRow` never produces a `category_id` or
 * `category_source` key, so PostgREST's merge-duplicates upsert can never
 * set either column on a conflict.
 *
 * Returns this page's count of normalised transactions with no merchant
 * (AC11), for the caller to add to the run's running total.
 *
 * A `mapperFor` throw (unknown institution_name) propagates out of this
 * function exactly like the transactions-upsert throw below already does:
 * caught by runSync's per-connection isolation (AC19/D1.7-D, step 1.7),
 * which records that connection's failure and moves on to the next
 * connection. The raw page that triggered it is unaffected — its row in
 * `raw_payloads` was already committed by storeRawPayload before this
 * function was ever called (AC4).
 */
async function normaliseAndUpsertPage(
  supabase: SupabaseClient,
  params: {
    connectionId: string;
    endpoint: string;
    payload: unknown;
    rawPayloadId: string;
    institutionName: string | undefined;
    /** #149 P3: the page's `raw_payloads.fetched_at`, and the run's notification tracking. */
    pageStoredAt: unknown;
    notifyTrack: SyncNotifyTrack;
  },
): Promise<{ withoutMerchantCount: number; droppedHolds: number }> {
  if (!isTransactionsEndpoint(params.endpoint)) {
    // Step 4.4: storeRawPayload (below) routes every 2xx page through this
    // function regardless of which endpoint it came from — the balances
    // endpoint included (syncRun.ts's own storeRawPayload call for
    // balancesEndpoint). AC61 is scoped to "a stored transactions page";
    // anything not shaped like one has nothing to normalise here and
    // nothing wrong either, exactly as before this step.
    return { withoutMerchantCount: 0, droppedHolds: 0 };
  }

  const accountUid = accountUidFromTransactionsEndpoint(params.endpoint);
  if (!accountUid) {
    // Step 4.4, AC61: a genuine transactions-shaped endpoint
    // (isTransactionsEndpoint above already confirmed that) whose account
    // uid segment still could not be extracted — before this step this
    // silently returned 0, a page durably stored (AC4) but never explained
    // as wrong. Throwing reaches storeRawPayload's existing
    // RawPageStoredError wrapping below, which still counts the page as
    // fetched and fails this connection with a distinct error code
    // (UnresolvableAccountError, pageChain.ts).
    throw new UnresolvableAccountError(
      `normalise: endpoint does not parse to an account uid: ${params.endpoint}`,
      params.endpoint,
    );
  }

  const { data: account, error: accountError } = await supabase
    .from("accounts")
    .select("id")
    .eq("connection_id", params.connectionId)
    .eq("eb_account_uid", accountUid)
    .maybeSingle();
  // Step 4.4, AC61: should not happen in practice — every page's endpoint
  // is built from an account row the sync already loaded
  // (supabase/functions/_shared/eb/syncRun.ts) — but a lookup error or a
  // genuinely missing row throws (not "return 0" as before), for the same
  // reason as the endpoint-parse case just above.
  if (accountError || !account) {
    throw new UnresolvableAccountError(
      `normalise: no account row for account uid ${accountUid} on connection ${params.connectionId}`,
      params.endpoint,
    );
  }

  // Should not happen either: institutionNameByConnectionId is populated
  // for every connection listActiveConnections returns, before runSync
  // ever calls a port for that connection's pages. Fail loudly rather than
  // guess a bank if it ever does.
  if (params.institutionName === undefined) {
    throw new Error("normalise: institution_name unknown for connection");
  }

  const mapper = mapperFor(params.institutionName);
  const { transactions, withoutMerchantCount } = mapper(params.payload, {
    accountId: (account as { id: string }).id,
    rawPayloadId: params.rawPayloadId,
  });

  const accountId = (account as { id: string }).id;

  // Job 5 step 1.4, decision 3: a HOLD row whose (account, entry_reference)
  // is already stored as a BOOK row is dropped before the upsert and counted.
  // Upserting it would try to demote a booked row, which the
  // `transactions_hold_shape` check refuses (migration 20261001130000: "a
  // booked row is never demoted"), failing the whole page's upsert. The
  // reverse — a stored HOLD re-sent as BOOK — needs nothing here: the
  // before-update trigger turns it into a booked row.
  let rows = transactions;
  let droppedHolds = 0;
  const holdReferences = transactions.filter((row) => row.status === "HOLD").map((row) => row.entryReference);
  if (holdReferences.length > 0) {
    const booked = new Set<string>();
    for (const references of chunk(holdReferences, MERCHANT_KEYS_PER_QUERY)) {
      const { data: bookedData, error: bookedError } = await supabase
        .from("transactions")
        .select("entry_reference")
        .eq("account_id", accountId)
        .eq("status", "BOOK")
        .filter("entry_reference", "in", postgrestInList(references))
        .returns<{ entry_reference: string }[]>();
      if (bookedError) throw new Error("failed to read booked entry references");
      for (const row of bookedData ?? []) booked.add(row.entry_reference);
    }
    rows = transactions.filter((row) => !(row.status === "HOLD" && booked.has(row.entryReference)));
    droppedHolds = transactions.length - rows.length;
  }

  if (rows.length > 0) {
    const { data: upserted, error: upsertError } = await supabase
      .from("transactions")
      .upsert(rows.map(toUpsertRow), { onConflict: "account_id,entry_reference" })
      // #149 P3: which rows the upsert wrote, and which of those it inserted (`pageUpsert`). Read
      // only for the notifications; a surprise in the answer marks the run's tracking incomplete
      // and never fails the page.
      .select("id, entry_reference, inserted_at");
    if (upsertError) throw new Error("transactions upsert failed");
    try {
      trackUpsert(
        params.notifyTrack,
        pageUpsert(rows.map((row) => row.entryReference), upserted, params.pageStoredAt),
      );
    } catch {
      params.notifyTrack.complete = false;
    }
  }

  // AC11's run-wide total is about booked rows: a hold is counted when it
  // books, so counting it here too would count one purchase twice.
  return {
    withoutMerchantCount: isHoldTransactionsEndpoint(params.endpoint) ? 0 : withoutMerchantCount,
    droppedHolds,
  };
}

// How many merchant keys, and how many transaction ids, go into one
// PostgREST `in (...)` filter. Those filters travel in the request URL, and a
// page holds up to 100 rows whose merchant keys are free bank text; a
// hundred of them, percent-encoded, is a URL a proxy may refuse.
const MERCHANT_KEYS_PER_QUERY = 20;
const TRANSACTION_IDS_PER_UPDATE = 50;

interface ArrivedTransactionRow {
  id: string;
  merchant_key: string;
  // `transactions_merchant_source_check` (migration 20260929180000) admits
  // exactly these two values and null.
  merchant_source: MerchantSource | null;
  description_raw: string | null;
}

/**
 * Step 3.5b, AC12–AC14: fills the empty category of this page's
 * transactions from the merchant→category table. Runs after
 * `normaliseAndUpsertPage` has upserted the page, so it reads what the
 * database holds now, not what the mapper produced: a transaction the
 * overlapping window re-delivered may already carry a category, and only
 * the database knows.
 *
 * Reads, in bulk: this page's rows that have a merchant key and no category
 * (`raw_payload_id` names the page — the upsert re-points every row it
 * writes at the page it came from), then the `merchant_settings` and
 * `merchant_categories` rows for those rows' merchant keys, a few keys per
 * query rather than one query per transaction. The decision itself —
 * `planMerchantCategories` in `_shared/categorise/lookup.ts` — is pure.
 *
 * Writes, one statement per category: `category_id` and
 * `category_source = 'merchant'` on the hits, **guarded by `category_id is
 * null` in the same statement** (AC14). A person, or the import, may have set a
 * category between the read above and this write; the guard makes that row
 * a no-op instead of an overwrite, which a check-then-write could not.
 * Nothing is written for a miss (AC13): no category and no source.
 *
 * `merchant_settings` is only read — AC64: neither flag is ever changed by
 * a sync. Any query error throws; the caller wraps it (RawPageStoredError).
 *
 * Job 1 sync AC66 skipped a row dated in a closed month, because the month
 * lock rejected the write. The soft-close spec
 * (`.ai/specs/2026-10-03-soft-month-close.md`, AC3) removed both the lock and
 * the skip: a closed month's late rows are categorised like any other. The
 * rows the skip left alone are handled once by `categoriseSkippedClosedMonthRows`.
 */
async function categoriseArrivedPage(supabase: SupabaseClient, rawPayloadId: string): Promise<void> {
  const { data, error } = await supabase
    .from("transactions")
    .select("id, merchant_key, merchant_source, description_raw")
    .eq("raw_payload_id", rawPayloadId)
    // Job 5: a hold is categorised from merchant memory on arrival like any
    // row (/cto, 2026-10-02: a hold is listed "like a booked row", §4.2), and
    // its booked row is categorised again on its own arrival while the
    // carries are off.
    .is("category_id", null)
    .not("merchant_key", "is", null)
    .returns<ArrivedTransactionRow[]>();
  if (error) throw new Error("failed to read the page's uncategorised transactions");

  const uncategorised = data ?? [];
  if (uncategorised.length === 0) return;

  await categoriseByMerchantMemory(supabase, uncategorised);
}

/**
 * The merchant-memory rule's I/O, shared by the arrival path and the one-time
 * pass: reads `merchant_settings` and `merchant_categories` for the rows' keys,
 * plans with `planMerchantCategories` and writes one guarded statement per
 * category (see `categoriseArrivedPage` for the guard).
 */
async function categoriseByMerchantMemory(supabase: SupabaseClient, rows: ArrivedTransactionRow[]): Promise<void> {
  if (rows.length === 0) return;

  const transactions: ArrivedTransaction[] = rows.map((row) => ({
    id: row.id,
    merchantKey: row.merchant_key,
    merchantSource: row.merchant_source,
    descriptionRaw: row.description_raw,
  }));

  const settingsRows: MerchantSettingsRow[] = [];
  const pairRows: MerchantPairRow[] = [];
  const merchantKeys = [...new Set(rows.map((row) => row.merchant_key))];
  for (const keys of chunk(merchantKeys, MERCHANT_KEYS_PER_QUERY)) {
    const inList = postgrestInList(keys);

    const { data: settingsData, error: settingsError } = await supabase
      .from("merchant_settings")
      .select("merchant_key, is_mixed, always_ask")
      .filter("merchant_key", "in", inList)
      .returns<{ merchant_key: string; is_mixed: boolean; always_ask: boolean }[]>();
    if (settingsError) throw new Error("failed to read merchant_settings");
    for (const row of settingsData ?? []) {
      settingsRows.push({ merchantKey: row.merchant_key, isMixed: row.is_mixed, alwaysAsk: row.always_ask });
    }

    const { data: pairData, error: pairError } = await supabase
      .from("merchant_categories")
      .select("merchant_key, title_key, category_id")
      .filter("merchant_key", "in", inList)
      .returns<{ merchant_key: string; title_key: string | null; category_id: string }[]>();
    if (pairError) throw new Error("failed to read merchant_categories");
    for (const row of pairData ?? []) {
      pairRows.push({ merchantKey: row.merchant_key, titleKey: row.title_key, categoryId: row.category_id });
    }
  }

  for (const assignment of planMerchantCategories(transactions, settingsRows, pairRows)) {
    for (const ids of chunk(assignment.transactionIds, TRANSACTION_IDS_PER_UPDATE)) {
      const { error: updateError } = await supabase
        .from("transactions")
        .update({ category_id: assignment.categoryId, category_source: "merchant" })
        .in("id", ids)
        .is("category_id", null);
      if (updateError) throw new Error("failed to categorise transactions");
    }
  }
}

const CLOSED_MONTH_PASS = "soft_close_categorise_skipped_rows";

/**
 * Soft-close spec AC11: a one-time merchant-memory pass over the rows the old
 * closed-month skip (sync AC66) left uncategorised: no category, a merchant
 * key, dated in a month that has a `closed_months` row, and inserted after
 * that row's `closed_at` (a row inserted before the close was offered to
 * merchant memory on arrival). Runs once: `private.one_time_passes` is read
 * first and written after the pass succeeded, so a failed pass is retried by
 * the next run. It writes through the same guarded update as arrival, so the
 * activity log records it as an arrival categorisation.
 */
async function categoriseSkippedClosedMonthRows(supabase: SupabaseClient): Promise<void> {
  const { data: done, error: doneError } = await supabase.rpc("one_time_pass_done", { p_name: CLOSED_MONTH_PASS });
  if (doneError) throw new Error("failed to read the one-time pass marker");
  if (done === true) return;

  const { data: closedData, error: closedError } = await supabase
    .from("closed_months")
    .select("month, closed_at")
    .returns<{ month: string; closed_at: string }[]>();
  if (closedError) throw new Error("failed to read closed_months");

  // Everything is read before anything is written, so the offset paging is
  // not disturbed by rows leaving the filter.
  const rows: ArrivedTransactionRow[] = [];
  for (const closed of closedData ?? []) {
    const [year, month] = closed.month.split("-").map(Number);
    const nextMonth = month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, "0")}-01`;
    rows.push(
      ...(await readAllPages<ArrivedTransactionRow>("failed to read skipped closed-month rows", (from, to) =>
        supabase
          .from("transactions")
          .select("id, merchant_key, merchant_source, description_raw")
          .is("category_id", null)
          .not("merchant_key", "is", null)
          .gte("transaction_date_resolved", closed.month)
          .lt("transaction_date_resolved", nextMonth)
          .gt("inserted_at", closed.closed_at)
          .order("id", { ascending: true })
          .range(from, to)
          .returns<ArrivedTransactionRow[]>(),
      )),
    );
  }

  await categoriseByMerchantMemory(supabase, rows);

  const { error: markError } = await supabase.rpc("mark_one_time_pass_done", { p_name: CLOSED_MONTH_PASS });
  if (markError) throw new Error("failed to record the one-time pass");
}

/** `transactions.id`-keyed rows the hold I/O reads, as PostgREST returns them. */
interface HoldPoolRow {
  id: string;
  account_id: string;
  direction: "DBIT" | "CRDT";
  currency: string;
  amount_minor: number;
  booking_date: string | null;
  transaction_date_resolved: string;
  merchant_key: string | null;
  inserted_at?: string;
  /** #101: a booked row with one is a transfer, never a hold's candidate
   * (`_shared/holds/match.ts`). Read for holds too, unused there. */
  counterparty_number: string | null;
}

const HOLD_POOL_COLUMNS =
  "id, account_id, direction, currency, amount_minor, booking_date, transaction_date_resolved, inserted_at, counterparty_number, merchant_key";

/** Rows per page of a paginated read. Deliberately below PostgREST's
 * `max_rows` (1000 in `supabase/config.toml`, the platform default in
 * production) so a full page is never mistaken for a capped one. */
const HOLD_READ_PAGE = 500;

/**
 * Reads every row of a query, page by page, in `id` order (a total order, so
 * a page boundary cannot fall between rows or repeat one), until a page comes
 * back shorter than `HOLD_READ_PAGE`. Job 5 AC5: the matcher's uniqueness rule
 * and the expiry rule are only right when they see the whole pool, so no read
 * that feeds them may be silently capped. `page` builds the query for one
 * range; an error throws, as every hold read does.
 */
async function readAllPages<T>(
  failure: string,
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += HOLD_READ_PAGE) {
    const { data, error } = await page(from, from + HOLD_READ_PAGE - 1);
    if (error) throw new Error(failure);
    const got = data ?? [];
    rows.push(...got);
    if (got.length < HOLD_READ_PAGE) return rows;
  }
}

/**
 * Job 5 §4.1 "Pair, then expire": reads the two pools `matchHoldsToBookedRows`
 * takes, for one account. The scoping is here (it is a query); the rule is
 * `_shared/holds/match.ts`.
 *
 *  - holds: `status = 'HOLD'` and `hold_state = 'pending'`, or `'expired'`
 *    with a purchase date on or after `expiredHoldsFrom` (S10);
 *  - booked: `status = 'BOOK'`, `booking_date` on or after `bookedPoolFrom`,
 *    and not named by any hold's `paired_with` (read from the paired holds
 *    dated on or after `pairedHoldsFrom`). A row whose `inserted_at` is at or
 *    after `eligibleInsertedFrom` is `eligibleForPairing` (AC3: insertion
 *    time, not booking date).
 *
 * Every query is paginated in `id` order until a short page (`readAllPages`):
 * none is capped (AC5). An error throws and the caller records a hold
 * failure.
 */
async function readHoldPools(
  supabase: SupabaseClient,
  params: { accountId: string } & HoldPairingWindows,
): Promise<{ holds: HoldCandidate[]; booked: BookedCandidate[] }> {
  const holdData = await readAllPages<HoldPoolRow>("failed to read candidate holds", (from, to) =>
    supabase
      .from("transactions")
      .select(HOLD_POOL_COLUMNS)
      .eq("account_id", params.accountId)
      .eq("status", "HOLD")
      .or(
        `hold_state.eq.pending,and(hold_state.eq.expired,transaction_date_resolved.gte.${params.expiredHoldsFrom})`,
      )
      .order("id", { ascending: true })
      .range(from, to)
      .returns<HoldPoolRow[]>(),
  );

  const pairedData = await readAllPages<{ paired_with: string | null }>("failed to read paired holds", (from, to) =>
    supabase
      .from("transactions")
      .select("id, paired_with")
      .eq("account_id", params.accountId)
      .eq("status", "HOLD")
      .eq("hold_state", "paired")
      .gte("transaction_date_resolved", params.pairedHoldsFrom)
      .order("id", { ascending: true })
      .range(from, to)
      .returns<{ paired_with: string | null }[]>(),
  );
  const alreadyPaired = new Set<string>();
  for (const row of pairedData) {
    if (row.paired_with !== null) alreadyPaired.add(row.paired_with);
  }

  const bookedData = await readAllPages<HoldPoolRow>("failed to read booked rows", (from, to) =>
    supabase
      .from("transactions")
      .select(HOLD_POOL_COLUMNS)
      .eq("account_id", params.accountId)
      .eq("status", "BOOK")
      .gte("booking_date", params.bookedPoolFrom)
      .order("id", { ascending: true })
      .range(from, to)
      .returns<HoldPoolRow[]>(),
  );

  const eligibleFromMs = Date.parse(params.eligibleInsertedFrom);
  return {
    holds: holdData.map((row) => ({
      id: row.id,
      accountId: row.account_id,
      direction: row.direction,
      currency: row.currency,
      amountMinor: Number(row.amount_minor),
      transactionDateResolved: row.transaction_date_resolved,
      merchantKey: row.merchant_key,
    })),
    booked: bookedData
      .filter((row) => !alreadyPaired.has(row.id) && row.booking_date !== null)
      .map((row) => ({
        id: row.id,
        accountId: row.account_id,
        direction: row.direction,
        currency: row.currency,
        amountMinor: Number(row.amount_minor),
        bookingDate: row.booking_date as string,
        merchantKey: row.merchant_key,
        counterpartyNumber: row.counterparty_number,
        eligibleForPairing: Date.parse(row.inserted_at as string) >= eligibleFromMs,
      })),
  };
}

/** `pair_hold(hold_id, booked_id)` (migration 20261001130000, section 5):
 * `service_role` only; budget marks always move. With the carries off,
 * category, exclusion, date, cleared state, comment and split stay put. */
async function pairHold(
  supabase: SupabaseClient,
  params: { holdId: string; bookedId: string },
): Promise<void> {
  const { error } = await supabase.rpc("pair_hold", { hold_id: params.holdId, booked_id: params.bookedId });
  if (error) throw new Error("pair_hold failed");
}

async function readPendingHolds(
  supabase: SupabaseClient,
  params: { accountId: string },
): Promise<PendingHold[]> {
  type Row = { id: string; entry_reference: string; transaction_date_resolved: string };
  const data = await readAllPages<Row>("failed to read pending holds", (from, to) =>
    supabase
      .from("transactions")
      .select("id, entry_reference, transaction_date_resolved")
      .eq("account_id", params.accountId)
      .eq("status", "HOLD")
      .eq("hold_state", "pending")
      .order("id", { ascending: true })
      .range(from, to)
      .returns<Row[]>(),
  );
  return data.map((row) => ({
    id: row.id,
    entryReference: row.entry_reference,
    transactionDateResolved: row.transaction_date_resolved,
  }));
}

/** pending -> expired, a plain update by `service_role` (the before-update
 * trigger allows exactly that transition). `hold_state = 'pending'` is in the
 * statement so a hold that was paired between the read and this write is left
 * alone. */
async function expireHolds(supabase: SupabaseClient, params: { holdIds: string[] }): Promise<void> {
  for (const ids of chunk(params.holdIds, TRANSACTION_IDS_PER_UPDATE)) {
    const { error } = await supabase
      .from("transactions")
      .update({ hold_state: "expired" })
      .in("id", ids)
      .eq("status", "HOLD")
      .eq("hold_state", "pending");
    if (error) throw new Error("failed to expire holds");
  }
}

async function updateAccountResumeState(
  supabase: SupabaseClient,
  params: { accountId: string; resumeContinuationKey: string | null; resumeDateFrom: string | null },
): Promise<void> {
  const { error } = await supabase
    .from("accounts")
    .update({
      resume_continuation_key: params.resumeContinuationKey,
      resume_date_from: params.resumeDateFrom,
    })
    .eq("id", params.accountId);
  if (error) throw new Error("failed to update account resume state");
}

async function recordConnectionFailure(
  supabase: SupabaseClient,
  params: { connectionId: string; errorCode: string; endpoint: string },
): Promise<void> {
  // AC28: only an error code, the connection id (the row this update
  // targets) and the endpoint — nothing else goes into last_error.
  const { error } = await supabase
    .from("bank_connections")
    .update({
      last_error: `${params.errorCode} ${params.endpoint}`,
      last_error_at: new Date().toISOString(),
    })
    .eq("id", params.connectionId);
  if (error) throw new Error("failed to record connection failure");
}

/**
 * AC16: moves this connection's `last_successful_sync_at` forward to
 * `syncedAt`. Called only for a connection `runSync` reported as
 * successful this run (`result.successfulConnectionIds`) — never for one
 * that failed, was skipped by the access budget, or was never considered
 * at all, which is what keeps a partial success from ever looking like a
 * full one here.
 *
 * AC45 (2026-09-23, docs/decisions.md): also clears `last_error` and
 * `last_error_at` back to `null`, in this same `.update(...)` call — one
 * write, not two — so a connection that just recovered stops showing an
 * error `recordConnectionFailure` set on an earlier, since-fixed run. A
 * connection this function is never called for (failed, skipped, or not
 * considered) keeps whatever `last_error` it already had.
 */
async function recordSuccessfulSync(
  supabase: SupabaseClient,
  connectionId: string,
  syncedAt: Date,
): Promise<void> {
  const { error } = await supabase
    .from("bank_connections")
    .update({
      last_successful_sync_at: syncedAt.toISOString(),
      last_error: null,
      last_error_at: null,
    })
    .eq("id", connectionId);
  if (error) throw new Error("failed to record last_successful_sync_at");
}

/**
 * D1.7-B: marks `abandoned` every `sync_runs` row still `running` whose
 * `started_at` is strictly older than `cutoff`
 * (supabase/functions/_shared/eb/syncRun.ts's `abandonCutoff`), and
 * leaves a younger one untouched — it may be a run genuinely still going.
 *
 * `finished_at` is set to this call's own real time, matching
 * `recordConnectionFailure`'s and `finishRun`'s own use of `new Date()`
 * elsewhere in this file: it records when this row was *recognised* as
 * abandoned, not the instant its own worker actually stopped — nothing
 * observed that instant, so nothing could honestly write it down.
 */
async function abandonStaleRuns(supabase: SupabaseClient, cutoff: Date): Promise<void> {
  const { error } = await supabase
    .from("sync_runs")
    .update({ status: "abandoned", finished_at: new Date().toISOString() })
    .eq("status", "running")
    .lt("started_at", cutoff.toISOString());
  if (error) throw new Error("failed to abandon stale sync_runs rows");
}

async function createRun(supabase: SupabaseClient, startedAt: Date): Promise<string> {
  const { data, error } = await supabase
    .from("sync_runs")
    .insert({ started_at: startedAt.toISOString(), status: "running" })
    .select("id")
    .single();
  if (error || !data) throw new Error("failed to create sync_runs row");
  return (data as { id: string }).id;
}

async function finishRun(
  supabase: SupabaseClient,
  params: {
    runId: string;
    status: "completed" | "failed" | "nothing_synced";
    pagesFetched: number;
    connectionOutcomes: ConnectionOutcome[];
    accessCount: number;
  },
): Promise<void> {
  const { error } = await supabase
    .from("sync_runs")
    .update({
      status: params.status,
      finished_at: new Date().toISOString(),
      pages_fetched: params.pagesFetched,
      connection_outcomes: params.connectionOutcomes,
      access_count: params.accessCount,
    })
    .eq("id", params.runId);
  if (error) throw new Error("failed to finish sync_runs row");
}

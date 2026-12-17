// #150 P4: the scheduled notification checks (spec .ai/specs/2026-10-24-push-notifications.md §4.2,
// §7; brief .ai/review/push-p4-impl.md). Called by the pg_cron job `finhub-notify-checks`
// (20261025160000) a few minutes after each scheduled sync, with `{"evening": true}` after the 20:00
// one.
//
// Thin wrapper: I/O only (AGENTS.md, Conventions). It supplies the real supabase-js client, `fetch`
// and the clock as the ports of `../_shared/notify/checks.ts`, which puts the switch check, the reads,
// the decisions (`decide.ts`) and the sends (`deliver.ts`) in order. No rule lives here.
//
// Excluded from tsconfig.json (`supabase/functions/*/index.ts`), like the sync's index.ts: everything
// with a branch worth testing is in `_shared`.
//
// Gates (as the sync's, docs/production.md "Two independent gates"): the platform's `verify_jwt`
// (the caller presents the publishable key) and this deployment's SYNC_TRIGGER_SECRET in the
// X-Finhub-Sync-Trigger header (`_shared/eb/callerAuth.ts`). A refused caller gets 403 (500 when the
// secret is not configured) and nothing is read. After the gates the function always answers 200 —
// with a summary of counts — whatever happened: a failure is logged, never thrown at the schedule.
//
// Environment: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (injected by the platform), VAPID_PRIVATE_JWK
// and VAPID_SUBJECT (function secrets the owner sets), and NOTIFY_EXTRA_PUSH_ORIGINS — exact origins of
// a local test listener, written only by scripts/test-env into the local stack. Production never has
// it, so there the only endpoints called are https `*.push.apple.com` (`_shared/notify/hosts.ts`).
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.116.0";

import { checkSyncTrigger, SYNC_TRIGGER_ENV_VAR, SYNC_TRIGGER_HEADER } from "../_shared/eb/callerAuth.ts";
import { chunk } from "../_shared/categorise/postgrest.ts";
import { monthRange } from "../_shared/calendar.ts";
import type { ConnectionRecord } from "../_shared/health/freshness.ts";
import { SYNC_RUNS_READ, syncRunFromRow, type SyncRunRow } from "../_shared/health/syncReadings.ts";
import { parseCheckRequestBody, runScheduledChecks, type ScheduledCheckPorts } from "../_shared/notify/checks.ts";
import { deliveryConfigFrom } from "../_shared/notify/deliver.ts";
import { memberFromEffectiveRow } from "../_shared/notify/settings.ts";
import { compareNames } from "../_shared/text/names.ts";
import { accountCoverage } from "../_shared/pairs/gaps.ts";
import { PAIRING_EARLIEST_DAY } from "../_shared/pairs/match.ts";
import { readOutsideTotalsCategoryIds, SPLIT_EMBED, type TransactionRow } from "../_shared/pairs/run.ts";
import { dataThroughOf, UPLOADED_ACCOUNT_DEFAULT_NAME } from "../_shared/sosna/uploads.ts";

// PostgREST answers at most 1000 rows (known-traps 4): every read that could exceed it pages.
const PAGE = 1000;
// Ids per `in (…)` filter, so a request line stays short.
const IN_CHUNK = 100;
// A push service that does not answer within this is counted as "no answer" (as the test send).
const PUSH_TIMEOUT_MS = 15_000;

// `src/lib/transakcje/visibility.ts` (`visibleTransactions`): a booked row, or a card hold still
// pending. That module cannot be imported here (it is the app's); the filter is the same string.
const VISIBLE_FILTER = "status.eq.BOOK,hold_state.eq.pending";

type Page = PromiseLike<{ data: unknown; error: { code?: string } | null }>;

async function readAll<T>(what: string, query: (from: number, to: number) => Page): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await query(from, from + PAGE - 1);
    if (error) throw new Error(`${what}: ${error.code ?? "error"}`);
    const page = (data ?? []) as T[];
    rows.push(...page);
    if (page.length < PAGE) return rows;
  }
}

function fail(what: string, error: { code?: string }): never {
  throw new Error(`${what}: ${error.code ?? "error"}`);
}

function ports(supabase: SupabaseClient): ScheduledCheckPorts {
  return {
    now: () => new Date(),
    log: (event, detail) => console.log(JSON.stringify({ event, ...(detail ?? {}) })),

    deliveryConfig: () =>
      deliveryConfigFrom({
        vapidPrivateJwk: Deno.env.get("VAPID_PRIVATE_JWK"),
        vapidSubject: Deno.env.get("VAPID_SUBJECT"),
        extraOrigins: Deno.env.get("NOTIFY_EXTRA_PUSH_ORIGINS"),
      }),

    notificationsEnabled: async () => {
      const { data, error } = await supabase.rpc("notifications_enabled");
      if (error) fail("notifications_enabled", error);
      return data === true;
    },

    readMembers: async () => {
      const { data, error } = await supabase.rpc("notification_settings_effective");
      if (error) fail("notification_settings_effective", error);
      return ((data ?? []) as unknown[]).map(memberFromEffectiveRow);
    },

    readConnections: async () => {
      const rows = await readAll<{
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

    readNewestRun: async () => {
      const { data, error } = await supabase
        .from("sync_runs")
        .select("started_at")
        .order("started_at", { ascending: false })
        .limit(1);
      if (error) fail("sync_runs", error);
      return ((data ?? []) as { started_at: string }[]).map((row) => ({ startedAt: row.started_at }));
    },

    // Sync errors told apart (SE3, AC23): what `evaluateBankSync` is read from, as the screens read it
    // (`src/lib/health/data.ts`) — the newest 60 runs with their outcomes, the accounts with a
    // connection, the accesses since `accessesSince`. Each read is ordered explicitly and far under
    // PostgREST's 1000 rows (known-traps 4, 5).
    readSyncReadingRows: async (accessesSince) => {
      const [runs, accounts, accesses] = await Promise.all([
        supabase
          .from("sync_runs")
          .select("id, started_at, status, connection_outcomes")
          .order("started_at", { ascending: false })
          .order("id", { ascending: false })
          .limit(SYNC_RUNS_READ),
        readAll<{ id: string; connection_id: string; eb_account_uid: string | null; kind: string }>(
          "accounts",
          (from, to) =>
            supabase
              .from("accounts")
              .select("id, connection_id, eb_account_uid, kind")
              .not("connection_id", "is", null)
              .order("id", { ascending: true })
              .range(from, to),
        ),
        supabase
          .from("connection_accesses")
          .select("connection_id, accessed_at")
          .gte("accessed_at", accessesSince.toISOString())
          .order("accessed_at", { ascending: false }),
      ]);
      if (runs.error) fail("sync_runs", runs.error);
      if (accesses.error) fail("connection_accesses", accesses.error);
      return {
        runs: ((runs.data ?? []) as SyncRunRow[]).map(syncRunFromRow),
        // An uploaded account has no `eb_account_uid`; it also has no connection, which the read filtered out.
        accounts: accounts.flatMap((account) =>
          account.eb_account_uid === null
            ? []
            : [{ id: account.id, connectionId: account.connection_id, ebAccountUid: account.eb_account_uid, kind: account.kind }],
        ),
        accesses: ((accesses.data ?? []) as { connection_id: string; accessed_at: string }[]).map((access) => ({
          connectionId: access.connection_id,
          accessedAt: access.accessed_at,
        })),
      };
    },

    // #181: bounds are Warsaw calendar instants from the pure `previousEveningRunRange`.
    // Do not filter out unfinished runs: if the latest start never finished, use the fallback.
    // Columns: 20260918210515_initial_schema.sql, public.sync_runs.
    readLatestEveningRun: async (since, toExclusive) => {
      const { data, error } = await supabase
        .from("sync_runs")
        .select("finished_at")
        .gte("started_at", since.toISOString())
        .lt("started_at", toExclusive.toISOString())
        .order("started_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(1);
      if (error) fail("sync_runs", error);
      const row = ((data ?? []) as { finished_at: string | null }[])[0];
      return row === undefined ? null : { finishedAt: row.finished_at };
    },

    readNewestBackup: async () => {
      const { data, error } = await supabase
        .from("backups")
        .select("id, ran_at")
        .order("ran_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(1);
      if (error) fail("backups", error);
      return ((data ?? []) as { id: string; ran_at: string }[]).map((row) => ({ id: row.id, ranAt: row.ran_at }));
    },

    // #149 P3 round 2: with what `isUncategorised` reads (the „bez kategorii” number, decide.ts).
    readBankRowsInsertedSince: async (since) => {
      const rows = await readAll<{
        id: string;
        category_id: string | null;
        inserted_at: string;
        transaction_date_resolved: string;
        excluded_from_totals: boolean;
        transaction_pair_members: unknown;
      }>("transactions", (from, to) =>
        supabase
          .from("transactions")
          .select("id, category_id, inserted_at, transaction_date_resolved, excluded_from_totals, transaction_pair_members(transaction_id)")
          .eq("origin", "bank")
          .gte("inserted_at", since.toISOString())
          .order("inserted_at", { ascending: true })
          .order("id", { ascending: true })
          .range(from, to),
      );
      return rows.map((row) => {
        const pair = row.transaction_pair_members;
        return {
          id: row.id,
          categoryId: row.category_id,
          insertedAt: row.inserted_at,
          transactionDateResolved: row.transaction_date_resolved,
          // Read by `isUncategorised` only for a row with no category, which has no own-transfer
          // flag (as `readMonthRows` below).
          categoryIsOwnTransfer: false,
          excludedFromTotals: row.excluded_from_totals,
          paired: Array.isArray(pair) ? pair.length > 0 : pair != null,
        };
      });
    },

    readTakeOvers: async (bookedIds) => {
      const matches: { holdId: string; bookedId: string }[] = [];
      for (const ids of chunk(bookedIds, IN_CHUNK)) {
        const { data, error } = await supabase
          .from("transactions")
          .select("id, paired_with")
          .in("paired_with", ids)
          .order("id", { ascending: true });
        if (error) fail("transactions", error);
        for (const row of (data ?? []) as { id: string; paired_with: string }[]) {
          matches.push({ holdId: row.id, bookedId: row.paired_with });
        }
      }
      return matches;
    },

    // Miesiąc's listed rows (`loadMonth`): visible, dated in the month; every origin.
    readMonthRows: async (month) => {
      const { from: firstDay, toExclusive } = monthRange(month);
      const rows = await readAll<{
        id: string;
        category_id: string | null;
        excluded_from_totals: boolean;
        hold_state: string | null;
        transaction_pair_members: unknown;
      }>("transactions", (from, to) =>
        supabase
          .from("transactions")
          .select("id, category_id, excluded_from_totals, hold_state, transaction_pair_members(transaction_id)")
          .or(VISIBLE_FILTER)
          .gte("transaction_date_resolved", firstDay)
          .lt("transaction_date_resolved", toExclusive)
          .order("id", { ascending: true })
          .range(from, to),
      );
      return rows.map((row) => {
        const pair = row.transaction_pair_members;
        return {
          id: row.id,
          categoryId: row.category_id,
          // Read by `isUncategorised` only for a row with no category, which has neither flag
          // (`toListRow` reads both from the category).
          categoryIsOwnTransfer: false,
          categoryOutsideTotals: false,
          excludedFromTotals: row.excluded_from_totals,
          paired: Array.isArray(pair) ? pair.length > 0 : pair != null,
          pending: row.hold_state === "pending",
        };
      });
    },

    // As `readManualItems` in src/lib/miesiac/data.ts: active items by position, each with its newest
    // entry's date — through a service_role-only definer function (20261025170000), so the manual
    // tables stay `authenticated`-only.
    readManualItems: async () => {
      // Paged like a table read: a set-returning RPC is capped at 1000 rows too (known-traps 4).
      const rows = await readAll<{ name: string; latest_as_of: string | null }>("notify_checklist_manual_items", (from, to) =>
        supabase.rpc("notify_checklist_manual_items").range(from, to),
      );
      return rows.map((row) => ({
        name: row.name,
        latestAsOf: row.latest_as_of,
      }));
    },

    // As `uploadedAccountsFrom` in src/lib/sosna/accounts.ts: savings accounts with no connection
    // that have uploads, by name (Polish collation), then id. The upload dates come through a
    // service_role-only definer function (20261030180000), including the latest upload instant
    // per account (#200); „dane do” is `dataThroughOf`.
    readUploadedAccounts: async () => {
      const accounts = await supabase
        .from("accounts")
        .select("id, display_name")
        .eq("kind", "savings")
        .is("connection_id", null)
        .order("id", { ascending: true });
      if (accounts.error) fail("accounts", accounts.error);
      const rows = (accounts.data ?? []) as { id: string; display_name: string | null }[];
      if (rows.length === 0) return [];
      const uploads = await readAll<{ account_id: string; newest_booking_date: string; last_uploaded_at: string }>(
        "notify_checklist_upload_dates",
        (from, to) => supabase.rpc("notify_checklist_upload_dates").range(from, to),
      );
      const views: { accountId: string; name: string; dataThrough: string; lastUploadedAt: string }[] = [];
      for (const row of rows) {
        const accountUploads = uploads.filter((upload) => upload.account_id === row.id);
        const dataThrough = dataThroughOf(accountUploads);
        if (dataThrough === null) continue;
        views.push({
          accountId: row.id,
          name: row.display_name ?? UPLOADED_ACCOUNT_DEFAULT_NAME,
          dataThrough,
          // The definer returns the same per-account maximum on every upload row.
          lastUploadedAt: accountUploads[0]!.last_uploaded_at,
        });
      }
      views.sort((a, b) => compareNames(a.name, b.name) || a.accountId.localeCompare(b.accountId));
      return views.map(({ name, dataThrough, lastUploadedAt }) => ({ name, dataThrough, lastUploadedAt }));
    },

    // As `readGapIds` in src/lib/pairs/gaps.ts gathers them; the rule is `gapIdsFrom`'s.
    readGapInputs: async () => {
      const none = {
        windowDays: null,
        accounts: [],
        rows: [],
        pairedIds: new Set<string>(),
        brokenIds: new Set<string>(),
        outsideTotalsCategoryIds: new Set<string>(),
      };
      const settings = await supabase.from("pairing_settings").select("window_days");
      if (settings.error) fail("pairing_settings", settings.error);
      const windowDays = ((settings.data ?? []) as { window_days: number | null }[])[0]?.window_days ?? null;
      if (windowDays === null) return none;

      const accountRows = await supabase
        .from("accounts")
        .select("id, own_number, connection_id, bank_connections(last_successful_sync_at)")
        .order("id", { ascending: true });
      if (accountRows.error) fail("accounts", accountRows.error);
      const records = ((accountRows.data ?? []) as {
        id: string;
        own_number: string | null;
        connection_id: string | null;
        bank_connections: { last_successful_sync_at: string | null } | null;
      }[]).filter((record) => record.own_number !== null);
      if (records.length < 2) return { ...none, windowDays };

      const edgeDay = async (accountId: string, newest: boolean, bookedOnly: boolean): Promise<string | null> => {
        let query = supabase.from("transactions").select("transaction_date_resolved").eq("account_id", accountId);
        if (bookedOnly) query = query.eq("status", "BOOK");
        const { data, error } = await query.order("transaction_date_resolved", { ascending: !newest }).limit(1);
        if (error) fail("transactions", error);
        return ((data ?? []) as { transaction_date_resolved: string }[])[0]?.transaction_date_resolved ?? null;
      };

      const [accounts, rows, members, breaks, outsideTotalsCategoryIds] = await Promise.all([
        Promise.all(
          records.map(async (record) => {
            const uploaded = record.connection_id === null;
            const [oldestDay, newestBookedDay] = await Promise.all([
              edgeDay(record.id, false, false),
              uploaded ? edgeDay(record.id, true, true) : null,
            ]);
            return {
              id: record.id,
              ownNumber: record.own_number,
              coverage: accountCoverage({
                uploaded,
                oldestDay,
                newestBookedDay,
                lastSuccessfulSyncAt: record.bank_connections?.last_successful_sync_at ?? null,
              }),
            };
          }),
        ),
        readAll<TransactionRow>("transactions", (from, to) =>
          supabase
            .from("transactions")
            .select(
              `id, account_id, status, direction, amount_minor, currency, transaction_date_resolved, category_id, counterparty_number, ${SPLIT_EMBED}`,
            )
            .eq("status", "BOOK")
            .not("account_id", "is", null)
            .not("counterparty_number", "is", null)
            .gte("transaction_date_resolved", PAIRING_EARLIEST_DAY)
            .order("id", { ascending: true })
            .range(from, to),
        ),
        readAll<{ transaction_id: string }>("transaction_pair_members", (from, to) =>
          supabase.from("transaction_pair_members").select("transaction_id").order("transaction_id").range(from, to),
        ),
        readAll<{ transaction_id: string }>("transaction_pair_breaks", (from, to) =>
          supabase.from("transaction_pair_breaks").select("transaction_id").order("transaction_id").range(from, to),
        ),
        readOutsideTotalsCategoryIds(supabase),
      ]);
      return {
        windowDays,
        accounts,
        rows,
        pairedIds: new Set(members.map((m) => m.transaction_id)),
        brokenIds: new Set(breaks.map((b) => b.transaction_id)),
        outsideTotalsCategoryIds,
      };
    },

    isMonthClosed: async (month) => {
      const { data, error } = await supabase
        .from("closed_months")
        .select("month")
        .eq("month", `${month}-01`)
        .limit(1);
      if (error) fail("closed_months", error);
      return ((data ?? []) as unknown[]).length > 0;
    },

    claimOccurrence: async ({ userId, kind, occurrenceKey }) => {
      const { data, error } = await supabase
        .from("notification_sent")
        .upsert(
          { user_id: userId, kind, occurrence_key: occurrenceKey },
          { onConflict: "user_id,kind,occurrence_key", ignoreDuplicates: true },
        )
        .select("user_id");
      if (error) fail("notification_sent", error);
      return ((data ?? []) as unknown[]).length === 1;
    },

    listSubscriptions: async (userId) => {
      const { data, error } = await supabase
        .from("push_subscriptions")
        .select("id, endpoint, p256dh, auth")
        .eq("user_id", userId)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true });
      if (error) fail("push_subscriptions", error);
      return (data ?? []) as { id: string; endpoint: string; p256dh: string; auth: string }[];
    },

    subscriptionExists: async (subscriptionId) => {
      const { data, error } = await supabase.from("push_subscriptions").select("id").eq("id", subscriptionId);
      if (error) fail("push_subscriptions", error);
      return ((data ?? []) as unknown[]).length === 1;
    },

    post: async (request) => {
      try {
        const response = await fetch(request.url, {
          method: request.method,
          headers: request.headers,
          body: request.body,
          redirect: "manual",
          signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
        });
        await response.body?.cancel();
        return response.status;
      } catch {
        return null;
      }
    },

    deleteSubscription: async (subscriptionId) => {
      const { error } = await supabase.from("push_subscriptions").delete().eq("id", subscriptionId);
      if (error) fail("push_subscriptions", error);
    },

    stampSuccess: async (subscriptionId) => {
      const { error } = await supabase
        .from("push_subscriptions")
        .update({ last_success_at: new Date().toISOString() })
        .eq("id", subscriptionId);
      if (error) fail("push_subscriptions", error);
    },
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

Deno.serve(async (req) => {
  const trigger = checkSyncTrigger(req.headers.get(SYNC_TRIGGER_HEADER), Deno.env.get(SYNC_TRIGGER_ENV_VAR));
  if (trigger === "misconfigured") return new Response("Server misconfigured", { status: 500 });
  if (trigger === "refused") return new Response("Forbidden", { status: 403 });

  let text: string;
  try {
    text = await req.text();
  } catch {
    return new Response("Bad Request", { status: 400 });
  }
  const request = parseCheckRequestBody(text);
  if (!request.ok) return new Response("Bad Request", { status: 400 });

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    console.log(JSON.stringify({ event: "notify-checks: misconfigured", reason: "supabase environment" }));
    return json({ outcome: "misconfigured" });
  }

  try {
    const supabase = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } });
    return json(await runScheduledChecks({ evening: request.evening }, ports(supabase)));
  } catch {
    // runScheduledChecks never throws; this only covers creating the client.
    console.log(JSON.stringify({ event: "notify-checks: failed" }));
    return json({ outcome: "failed" });
  }
});

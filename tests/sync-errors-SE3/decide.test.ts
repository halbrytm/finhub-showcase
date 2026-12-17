/** Independent §4.9 / AC20–23,31 examples; all fixtures invented. No I/O. */
import { describe, expect, it } from "vitest";
import type { ConnectionRecord } from "../../supabase/functions/_shared/health/freshness.ts";
import type { ConnectionAccount, IdentifiedSyncRun } from "../../supabase/functions/_shared/health/syncReadings.ts";
import type { StoredConnectionOutcome } from "../../supabase/functions/_shared/health/syncRunParts.ts";
import { decideBroken } from "../../supabase/functions/_shared/notify/decide.ts";
import { decideSyncFailures } from "../../supabase/functions/_shared/notify/syncFailure.ts";
import { type Member } from "../../supabase/functions/_shared/notify/settings.ts";

const now = new Date("2026-11-07T06:30:00Z");
const previous = "2026-11-06T19:00:00Z";
const member = (userId: string, on = true): Member => ({
  userId, largeSpendSince: null,
  settings: { enabled: { new_rows: true, broken: on, deadline: true, large_spend: true, month_ready: true }, newRowsMode: "per_sync", largeSpendThresholdMinor: 100000 },
});
const members = [member("alice"), member("bob"), member("off", false)];
const connection = (id = "c1", institutionName = "Lazur", over: Partial<ConnectionRecord> = {}): ConnectionRecord => ({
  id, institutionName, createdAt: "2026-01-01T00:00:00Z", status: "active",
  consentValidUntil: "2035-01-01T00:00:00Z", lastSuccessfulSyncAt: previous, lastError: null, ...over,
});
const accounts: ConnectionAccount[] = ["current", "card"].map((kind, i) => ({
  id: `account-${i}`, ebAccountUid: `uid-${i}`, kind, connectionId: "c1",
}));
const outcome = (id = "c1", code: string | null = "network_error"): StoredConnectionOutcome => ({
  connection_id: id,
  windows: accounts.map((a) => ({ endpoint: `/accounts/${a.ebAccountUid}/transactions` })),
  failures: code === null ? [] : [{ error_code: code, endpoint: "/accounts/uid-0/balances" }],
});
const run = (id = "run1", startedAt = "2026-11-07T06:00:00Z", outcomes: readonly StoredConnectionOutcome[] = [outcome()], status = "failed"): IdentifiedSyncRun => ({
  id, startedAt, status, connectionOutcomes: outcomes,
});
const good = run("previous", previous, [outcome("c1", null)], "completed");
function input() {
  return { now, runId: "run1", connections: [connection()], runs: [run(), good], accounts, accesses: [], members };
}

describe("SE3 AC20–22: finished runs and exact words", () => {
  it("§4.9 verbatim example, one per enabled member, kind/title/target/key", () => {
    const ns = decideSyncFailures(input());
    expect(ns).toEqual(["alice", "bob"].map((userId) => ({
      userId, kind: "broken", occurrenceKey: "run1:c1", payload: {
        title: "FinHub", kind: "broken", path: "/wiecej/polaczenia",
        body: "Lazur: saldo jednego konta nieaktualne od wczoraj od 20:00. Bank nie odpowiedział. Nic nie musisz robić.",
      },
    })));
  });
  it.each([
    ["http_400", "Bank zgłosił błąd", "Nic nie musisz robić."],
    ["http_599", "Bank zgłosił błąd", "Nic nie musisz robić."],
    ["http_429", "Dzienny limit zapytań do banku wyczerpany", "Nic nie musisz robić."],
    ["time_budget", "Synchronizacja nie zdążyła się zakończyć", "Nic nie musisz robić."],
    ["http_403", "Nieznany błąd", "Zgłoś do sprawdzenia."],
  ])("failure code %s uses §4.4/§4.5 words (a bank 429 is not a budget skip)", (code, cause, action) => {
    const x = input();
    x.runs[0] = run("run1", undefined, [outcome("c1", code)]);
    const ns = decideSyncFailures(x);
    expect(ns).toHaveLength(2);
    expect(ns[0]!.payload.body).toContain(`. ${cause}. ${action}`);
    expect(ns[0]!.payload.body).not.toContain("Kolejna próba");
  });
  it("a manual failure still sends; it does not add to the scheduled streak", () => {
    const x = input();
    x.runs.unshift(run("manual", "2026-11-07T06:20:00Z"));
    x.runId = "manual";
    const ns = decideSyncFailures(x);
    expect(ns).toHaveLength(2);
    expect(ns[0]!.occurrenceKey).toBe("manual:c1");
    expect(ns[0]!.payload.body).not.toContain("nieudana próba");
  });
  it.each([
    [2, "2026-11-07T12:30:00Z", ["2026-11-07T06:00:00Z", "2026-11-07T12:00:00Z"], "Nic nie musisz robić."],
    [3, "2026-11-07T19:30:00Z", ["2026-11-07T06:00:00Z", "2026-11-07T12:00:00Z", "2026-11-07T19:00:00Z"], "Zgłoś do sprawdzenia."],
  ] as const)("streak %i has the spec punctuation and severity, no next-attempt sentence", (n, at, times, action) => {
    const x = input();
    x.now = new Date(at);
    x.runs = times.map((t, i) => run(`r${i}`, t)).concat([good]);
    x.runId = `r${n - 1}`;
    const ns = decideSyncFailures(x);
    expect(ns).toHaveLength(2);
    expect(ns[0]!.payload.body).toBe(`Lazur: saldo jednego konta nieaktualne od wczoraj od 20:00. Bank nie odpowiedział, ${n}. nieudana próba z rzędu. ${action}`);
    expect(ns[0]!.payload.body).not.toContain("Kolejna próba");
  });
  it("two failed banks → two per member; a new run has new occurrence keys", () => {
    const x = input();
    x.connections.push(connection("c2", "Iskra Bank"));
    x.runs[0]!.connectionOutcomes = [outcome(), { connection_id: "c2", failures: [{ error_code: "no_accounts", endpoint: "unknown" }] }];
    const first = decideSyncFailures(x);
    expect(first.map((n) => n.occurrenceKey)).toEqual(["run1:c1", "run1:c1", "run1:c2", "run1:c2"]);
    expect(first[2]!.payload.body).toContain("Iskra: brak nowych danych");
    expect(first[2]!.payload.body).toContain("Połącz konta w panelu Enable Banking, potem odnów zgodę na laptopie.");
    x.runs.unshift(run("run2", "2026-11-07T06:20:00Z", [...x.runs[0]!.connectionOutcomes]));
    x.runId = "run2";
    expect(decideSyncFailures(x).map((n) => n.occurrenceKey)).toEqual(["run2:c1", "run2:c1", "run2:c2", "run2:c2"]);
  });
  it("AC21: nobody enabled / no members → none", () => {
    expect(decideSyncFailures({ ...input(), members: [member("off", false)] })).toEqual([]);
    expect(decideSyncFailures({ ...input(), members: [] })).toEqual([]);
  });
  it.each(["running", "missing", "unworked", "recovered", "budget-skip"])("%s produces no push for this run", (mode) => {
    const x = input();
    if (mode === "running") x.runs[0]!.status = "running";
    if (mode === "missing") x.runId = "not-in-history";
    if (mode === "unworked") x.runs[0]!.connectionOutcomes = [{ connection_id: "other", failures: [{ error_code: "no_accounts", endpoint: "unknown" }] }];
    if (mode === "recovered") x.runs = [
      run("run1", "2026-11-07T06:20:00Z", [outcome("c1", null)], "completed"),
      run("failed-before-recovery"), good,
    ];
    if (mode === "budget-skip") x.runs[0] = run("run1", undefined, [{ connection_id: "c1", windows: [], failures: [] }], "nothing_synced");
    expect(decideSyncFailures(x)).toEqual([]);
  });
  it("AC31: pre-connection failure names every active, unexpired counted bank only", () => {
    const x = input();
    x.connections = [
      connection(), connection("c2", "Orbita", { lastSuccessfulSyncAt: null }),
      connection("old", "Lazur", { createdAt: "2025-01-01", status: "active" }),
      connection("expired", "Expired", { status: "expired" }),
      connection("rejected", "Rejected", { status: "rejected" }),
      connection("consent", "Consent", { consentValidUntil: "2026-11-07T00:00:00Z" }),
    ];
    x.runs[0] = run("run1", undefined, []);
    const ns = decideSyncFailures(x);
    expect(ns.map((n) => n.occurrenceKey)).toEqual(["run1:c1", "run1:c1", "run1:c2", "run1:c2"]);
    for (const n of ns) {
      expect(n.payload.body).toContain("brak nowych danych");
      expect(n.payload.body).toContain("Nieznany błąd. Zgłoś do sprawdzenia.");
    }
  });
});

describe("SE3 AC23: suppress only the stale-bank occurrence, not the other alarms", () => {
  it.each(["failure", "limit"] as const)("%s suppresses stale; fallback, dead schedule and backup remain", (kind) => {
    const x = input();
    x.now = new Date("2026-11-08T12:30:00Z");
    x.connections.push(connection("fallback", "Iskra Bank", { status: "expired" }));
    const runs = kind === "failure" ? x.runs : [
      run("skip", "2026-11-07T19:00:00Z", [{ connection_id: "c1", failures: [], windows: [] }], "nothing_synced"), good,
    ];
    const ns = decideBroken({
      now: x.now, connections: x.connections, runs, members: [member("alice")],
      backups: [{ id: "backup", ranAt: "2026-10-01T12:00:00Z" }],
      sync: { runs, accounts, accesses: [] },
    });
    expect(ns.map((n) => n.payload.body)).toEqual([
      "Iskra: dane nieaktualne od 41 godz.",
      kind === "failure" ? "Synchronizacja nie działa od 30 godz." : "Synchronizacja nie działa od 17 godz.",
      "Kopia zapasowa: 38 dni bez kopii",
    ]);
  });
  it("failure → expired consent fallback resumes stale pushes, without a new run", () => {
    const x = input();
    x.now = new Date("2026-11-08T12:30:00Z");
    x.connections[0]!.consentValidUntil = "2026-11-07T00:00:00Z";
    const ns = decideBroken({ ...x, sync: x, backups: [] });
    expect(ns.filter((n) => n.occurrenceKey.startsWith("c1:"))).toHaveLength(2);
  });
});

/**
 * AC1 and AC14 (as rules) of .ai/specs/2026-09-29-job3-trust-the-data.md, job 3 steps 1.1 and
 * 1.1a, §4.1 as amended by the owner on 2026-10-01:
 *   - "A bank is stale when its connection (the newest for the institution, whatever its status)
 *      has a last_successful_sync_at that is null or older than 13 hours. An expired or rejected
 *      connection therefore goes stale too ... (was: active connections only)."
 *   - "The schedule is dead when no sync_runs row has started in the last 13 hours."
 *   - "A bank is failing when its connection has a last_error, and is not stale."
 *   - "A stale bank with no last_error ... gets the class 'brak udanej synchronizacji'."
 *   - "Alarm = the schedule is dead, or any bank is stale."
 *   - AC14: "For an institution with several connections, only the newest shall count in every
 *      rule ... An older expired or rejected row shall raise no banner and show no card."
 *   - §8: "A run stuck running: started, so the schedule is not dead; banks go stale after 13 h."
 * All ids, names and instants are invented.
 */
import { describe, expect, it } from "vitest";

import {
  evaluateHealth,
  isBankStale,
  newestConnectionPerInstitution,
  scheduleHealth,
  type ConnectionRecord,
} from "../../supabase/functions/_shared/health/freshness.ts";

const H = 60 * 60 * 1000;
const NOW = new Date("2026-10-01T12:00:00+02:00");
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const FAR_CONSENT = "2027-03-01T12:00:00+01:00";

function conn(over: Partial<ConnectionRecord> = {}): ConnectionRecord {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    institutionName: "Invented Bank",
    createdAt: "2026-06-01T10:00:00Z",
    status: "active",
    consentValidUntil: FAR_CONSENT,
    lastSuccessfulSyncAt: ago(1 * H),
    lastError: null,
    ...over,
  };
}
const freshRuns = [{ startedAt: ago(1 * H) }];

describe("AC1 — a bank is stale exactly per §4.1", () => {
  it("active, synced 1 h ago -> not stale", () => {
    expect(isBankStale(conn(), NOW)).toBe(false);
  });
  it("active, synced exactly 13 h ago -> not stale ('older than' is strict)", () => {
    expect(isBankStale(conn({ lastSuccessfulSyncAt: ago(13 * H) }), NOW)).toBe(false);
  });
  it("active, synced 13 h and 1 ms ago -> stale", () => {
    expect(isBankStale(conn({ lastSuccessfulSyncAt: ago(13 * H + 1) }), NOW)).toBe(true);
  });
  it("active, synced 13 h and 1 s ago -> stale", () => {
    expect(isBankStale(conn({ lastSuccessfulSyncAt: ago(13 * H + 1000) }), NOW)).toBe(true);
  });
  it("active, synced 12 h 59 min ago -> not stale", () => {
    expect(isBankStale(conn({ lastSuccessfulSyncAt: ago(13 * H - 60_000) }), NOW)).toBe(false);
  });
  it("active, never synced (null) -> stale", () => {
    expect(isBankStale(conn({ lastSuccessfulSyncAt: null }), NOW)).toBe(true);
  });
  // Step 1.1a: these two asserted the superseded rule ("only active can be stale"). §4.1 as
  // amended: "whatever its status ... An expired or rejected connection therefore goes stale too".
  it.each(["expired", "rejected"] as const)("%s, never synced -> stale (whatever its status)", (status) => {
    expect(isBankStale(conn({ status, lastSuccessfulSyncAt: null }), NOW)).toBe(true);
  });
  it.each(["expired", "rejected"] as const)("%s, synced 5 days ago -> stale (whatever its status)", (status) => {
    expect(isBankStale(conn({ status, lastSuccessfulSyncAt: ago(120 * H) }), NOW)).toBe(true);
  });
  it("13 h is elapsed time across the autumn change: 13 h after 20:00 CEST is 08:00 CET", () => {
    const now = new Date("2026-10-25T08:00:00+01:00");
    const c = conn({ lastSuccessfulSyncAt: "2026-10-24T20:00:00+02:00" }); // 13 h of elapsed time
    expect(isBankStale(c, now)).toBe(false);
    expect(isBankStale(c, new Date(now.getTime() + 1))).toBe(true);
    // wall-clock 13 h later (09:00 CET) is 14 h elapsed
    expect(isBankStale(c, new Date("2026-10-25T09:00:00+01:00"))).toBe(true);
  });
  it("across the spring change: 20:00 CET to 10:00 CEST is 13 h elapsed -> not stale", () => {
    const c = conn({ lastSuccessfulSyncAt: "2026-03-28T20:00:00+01:00" });
    expect(isBankStale(c, new Date("2026-03-29T10:00:00+02:00"))).toBe(false);
    expect(isBankStale(c, new Date("2026-03-29T10:00:00.001+02:00"))).toBe(true);
  });
});

describe("AC1 — the schedule is dead when no run started within 13 hours", () => {
  it("no sync_runs row ever -> dead, with no age (the 'jeszcze nie ruszyła' case)", () => {
    const s = scheduleHealth([], NOW);
    expect(s.dead).toBe(true);
    expect(s.ageMs).toBeNull();
  });
  it("a run started exactly 13 h ago -> not dead", () => {
    expect(scheduleHealth([{ startedAt: ago(13 * H) }], NOW).dead).toBe(false);
  });
  it("newest run started 13 h and 1 ms ago -> dead", () => {
    const s = scheduleHealth([{ startedAt: ago(13 * H + 1) }, { startedAt: ago(30 * H) }], NOW);
    expect(s.dead).toBe(true);
    expect(s.ageMs).toBe(13 * H + 1);
  });
  it("the newest run counts whatever the input order", () => {
    const runs = [{ startedAt: ago(40 * H) }, { startedAt: ago(2 * H) }, { startedAt: ago(20 * H) }];
    expect(scheduleHealth(runs, NOW).dead).toBe(false);
    expect(scheduleHealth([...runs].reverse(), NOW).dead).toBe(false);
    expect(scheduleHealth(runs, NOW).ageMs).toBe(2 * H);
  });
  it("accepts Date instances as well as strings", () => {
    expect(scheduleHealth([{ startedAt: new Date(NOW.getTime() - 14 * H) }], NOW).dead).toBe(true);
  });
});

describe("§8 — a run stuck 'running'", () => {
  it("has started, so the schedule is not dead; the bank still goes stale after 13 h", () => {
    // The run started 1 h ago and never finished; the bank's last success was 14 h ago.
    const h = evaluateHealth({
      connections: [conn({ lastSuccessfulSyncAt: ago(14 * H) })],
      runs: [{ startedAt: ago(1 * H), status: "running" } as { startedAt: string }],
      now: NOW,
    });
    expect(h.schedule.dead).toBe(false);
    expect(h.banks[0]!.stale).toBe(true);
    expect(h.alarm).toBe(true);
  });
  it("a stuck run started 13 h ago keeps the schedule alive; one more ms and it is dead", () => {
    const stuck = [{ startedAt: ago(13 * H) }];
    expect(scheduleHealth(stuck, NOW).dead).toBe(false);
    expect(scheduleHealth(stuck, new Date(NOW.getTime() + 1)).dead).toBe(true);
  });
});

describe("AC1 — a bank is failing when it has a stored error and is not stale", () => {
  it("fresh with last_error -> failing, not stale, no alarm (the §8 'Lazur fails, Orbita fine' row)", () => {
    const h = evaluateHealth({
      connections: [
        conn({ id: "a", institutionName: "Invented A", lastError: "http_400 /accounts/x/transactions" }),
        conn({ id: "b", institutionName: "Invented B" }),
      ],
      runs: freshRuns,
      now: NOW,
    });
    const a = h.banks.find((b) => b.institutionName === "Invented A")!;
    const b = h.banks.find((b) => b.institutionName === "Invented B")!;
    expect(a.failing).toBe(true);
    expect(a.stale).toBe(false);
    expect(a.errorClass).toBe("bank odrzucił zapytanie lub miał awarię");
    expect(b.failing).toBe(false);
    expect(b.errorClass).toBeNull();
    expect(h.anyFailing).toBe(true);
    expect(h.anyStale).toBe(false);
    expect(h.alarm).toBe(false);
  });
  it("stale with last_error -> stale, not failing, class from the error", () => {
    const h = evaluateHealth({
      connections: [conn({ lastSuccessfulSyncAt: ago(20 * H), lastError: "http_429 /accounts" })],
      runs: freshRuns,
      now: NOW,
    });
    expect(h.banks[0]!.stale).toBe(true);
    expect(h.banks[0]!.failing).toBe(false);
    expect(h.banks[0]!.errorClass).toBe("limit zapytań banku");
    expect(h.alarm).toBe(true);
  });
  it("stale with no last_error -> class 'brak udanej synchronizacji'", () => {
    for (const lastSuccessfulSyncAt of [null, ago(13 * H + 1)]) {
      const h = evaluateHealth({ connections: [conn({ lastSuccessfulSyncAt })], runs: freshRuns, now: NOW });
      expect(h.banks[0]!.stale).toBe(true);
      expect(h.banks[0]!.failing).toBe(false);
      expect(h.banks[0]!.errorClass).toBe("brak udanej synchronizacji");
    }
  });
  it("exactly 13 h old with last_error -> failing (not stale yet)", () => {
    const h = evaluateHealth({
      connections: [conn({ lastSuccessfulSyncAt: ago(13 * H), lastError: "network_error /balances" })],
      runs: freshRuns,
      now: NOW,
    });
    expect(h.banks[0]!.failing).toBe(true);
    expect(h.banks[0]!.errorClass).toBe("brak połączenia z bankiem");
  });
  // Step 1.1a: this asserted the superseded rule (expired never stale, so its old error made it
  // failing). §8, owner 2026-10-01: "A consent expired, last success > 13 h ago -> Stale, whatever
  // last_error holds". It is stale, so not failing; the class still comes from the stored error.
  it("reading (1), amended: an expired connection that kept its old last_error and an old sync is stale, not failing", () => {
    const h = evaluateHealth({
      connections: [conn({ status: "expired", lastSuccessfulSyncAt: ago(200 * H), lastError: "http_401 /accounts" })],
      runs: freshRuns,
      now: NOW,
    });
    expect(h.banks[0]!.stale).toBe(true);
    expect(h.banks[0]!.failing).toBe(false);
    expect(h.banks[0]!.errorClass).toBe("nieznany błąd");
    expect(h.anyFailing).toBe(false);
    expect(h.alarm).toBe(true);
  });
  it("an expired connection with a recent sync and a last_error is failing, not stale (status not in either rule)", () => {
    const h = evaluateHealth({
      connections: [conn({ status: "expired", lastSuccessfulSyncAt: ago(2 * H), lastError: "http_401 /accounts" })],
      runs: freshRuns,
      now: NOW,
    });
    expect(h.banks[0]!.stale).toBe(false);
    expect(h.banks[0]!.failing).toBe(true);
    expect(h.banks[0]!.errorClass).toBe("nieznany błąd");
    expect(h.alarm).toBe(false);
  });
  it("healthy: fresh, no error, live schedule -> nothing raised", () => {
    const h = evaluateHealth({ connections: [conn()], runs: freshRuns, now: NOW });
    expect(h).toMatchObject({ anyStale: false, anyFailing: false, alarm: false });
    expect(h.banks[0]!).toMatchObject({ stale: false, failing: false, errorClass: null, consentLevel: null });
  });
});

describe("Alarm = the schedule is dead, or any bank is stale", () => {
  it("dead schedule alone raises the alarm", () => {
    const h = evaluateHealth({ connections: [conn()], runs: [], now: NOW });
    expect(h.schedule.dead).toBe(true);
    expect(h.anyStale).toBe(false);
    expect(h.alarm).toBe(true);
  });
  it("one stale bank among fresh ones raises the alarm", () => {
    const h = evaluateHealth({
      connections: [
        conn({ id: "a", institutionName: "Invented A" }),
        conn({ id: "b", institutionName: "Invented B", lastSuccessfulSyncAt: null }),
      ],
      runs: freshRuns,
      now: NOW,
    });
    expect(h.anyStale).toBe(true);
    expect(h.alarm).toBe(true);
  });
  it("no connections and no runs -> alarm from the schedule only", () => {
    const h = evaluateHealth({ connections: [], runs: [], now: NOW });
    expect(h.banks).toEqual([]);
    expect(h.alarm).toBe(true);
  });
});

describe("AC14 — only the newest connection per institution counts", () => {
  const newerActive = conn({ id: "new", createdAt: "2026-09-01T10:00:00Z" });
  it.each(["expired", "rejected"] as const)("an older %s row with an error and a past consent raises nothing", (status) => {
    const older = conn({
      id: "old",
      createdAt: "2026-03-01T10:00:00Z",
      status,
      consentValidUntil: "2026-08-28T10:00:00Z",
      lastSuccessfulSyncAt: ago(800 * H),
      lastError: "http_500 /accounts",
    });
    for (const connections of [[older, newerActive], [newerActive, older]]) {
      const h = evaluateHealth({ connections, runs: freshRuns, now: NOW });
      expect(h.banks.map((b) => b.connectionId)).toEqual(["new"]);
      expect(h).toMatchObject({ anyStale: false, anyFailing: false, alarm: false });
      expect(h.banks[0]!.consentLevel).toBeNull();
    }
  });
  it("an older active, never-synced row does not make the institution stale", () => {
    const older = conn({ id: "old", createdAt: "2026-03-01T10:00:00Z", lastSuccessfulSyncAt: null });
    const h = evaluateHealth({ connections: [older, newerActive], runs: freshRuns, now: NOW });
    expect(h.banks.map((b) => b.connectionId)).toEqual(["new"]);
    expect(h.anyStale).toBe(false);
  });
  it("right after a renewal the new connection is stale even if the old one synced recently", () => {
    const older = conn({ id: "old", createdAt: "2026-03-01T10:00:00Z", status: "expired" });
    const renewed = conn({ id: "new", createdAt: ago(1 * H), lastSuccessfulSyncAt: null });
    const h = evaluateHealth({ connections: [older, renewed], runs: freshRuns, now: NOW });
    expect(h.banks).toHaveLength(1);
    expect(h.banks[0]!).toMatchObject({ connectionId: "new", stale: true, errorClass: "brak udanej synchronizacji" });
  });
  it("a failed renewal does not hide an older active connection that still syncs", () => {
    const olderActive = conn({ id: "old", createdAt: "2026-03-01T10:00:00Z" });
    const newerRejected = conn({ id: "new", createdAt: "2026-09-01T10:00:00Z", status: "rejected", lastSuccessfulSyncAt: null });
    for (const connections of [[olderActive, newerRejected], [newerRejected, olderActive]]) {
      const h = evaluateHealth({ connections, runs: freshRuns, now: NOW });
      expect(h.banks.map((b) => b.connectionId)).toEqual(["old"]);
      expect(h.banks[0]!).toMatchObject({
        stale: false,
        failing: false,
        consentLevel: null,
        errorClass: null,
      });
      expect(h.alarm).toBe(false);
    }
  });
  it("institutions are independent: two banks each keep their own newest", () => {
    const rows = [
      conn({ id: "a-old", institutionName: "Invented A", createdAt: "2026-01-01T00:00:00Z", status: "expired" }),
      conn({ id: "b-new", institutionName: "Invented B", createdAt: "2026-08-01T00:00:00Z" }),
      conn({ id: "a-new", institutionName: "Invented A", createdAt: "2026-07-01T00:00:00Z" }),
      conn({ id: "b-old", institutionName: "Invented B", createdAt: "2026-02-01T00:00:00Z", status: "rejected" }),
    ];
    const ids = newestConnectionPerInstitution(rows).map((r) => r.id).sort();
    expect(ids).toEqual(["a-new", "b-new"]);
    expect(newestConnectionPerInstitution([...rows].reverse()).map((r) => r.id).sort()).toEqual(["a-new", "b-new"]);
  });
  it("newest is by creation instant, not by string order of differently-zoned timestamps", () => {
    // 2026-09-01T01:00+02:00 is 2026-08-31T23:00Z: earlier than 2026-08-31T23:30Z.
    const rows = [
      conn({ id: "x", createdAt: "2026-09-01T01:00:00+02:00" }),
      conn({ id: "y", createdAt: "2026-08-31T23:30:00Z" }),
    ];
    expect(newestConnectionPerInstitution(rows).map((r) => r.id)).toEqual(["y"]);
  });
  it("newest is by creation, not by consent date or last sync", () => {
    const rows = [
      conn({ id: "older-but-later-consent", createdAt: "2026-01-01T00:00:00Z", consentValidUntil: "2027-06-01T00:00:00Z", lastSuccessfulSyncAt: ago(1000) }),
      conn({ id: "newer", createdAt: "2026-02-01T00:00:00Z", consentValidUntil: "2026-12-01T00:00:00Z", lastSuccessfulSyncAt: ago(5 * H) }),
    ];
    expect(newestConnectionPerInstitution(rows).map((r) => r.id)).toEqual(["newer"]);
  });
  it("reading (5): a createdAt tie gives the same answer in either input order", () => {
    const a = conn({ id: "tie-a", createdAt: "2026-05-05T05:05:05Z" });
    const b = conn({ id: "tie-b", createdAt: "2026-05-05T05:05:05Z", status: "expired" });
    const first = newestConnectionPerInstitution([a, b]).map((r) => r.id);
    const second = newestConnectionPerInstitution([b, a]).map((r) => r.id);
    expect(first).toHaveLength(1);
    expect(second).toEqual(first);
  });
  it("a single connection per institution is kept as is", () => {
    expect(newestConnectionPerInstitution([conn({ id: "only" })]).map((r) => r.id)).toEqual(["only"]);
    expect(newestConnectionPerInstitution([])).toEqual([]);
  });
});

describe("bad instants are not silently 'never stale'", () => {
  it("an unparseable last_successful_sync_at throws rather than reporting fresh", () => {
    expect(() => isBankStale(conn({ lastSuccessfulSyncAt: "not-a-date" }), NOW)).toThrow();
  });
  it("an unparseable started_at throws rather than reporting a live schedule", () => {
    expect(() => scheduleHealth([{ startedAt: "garbage" }], NOW)).toThrow();
  });
});

// ---------------------------------------------------------------------------------------------
// Step 1.1a: §4.1 as amended (owner, 2026-10-01): "A bank is stale when its connection (the newest
// for the institution, whatever its status) has a last_successful_sync_at that is null or older
// than 13 hours. An expired or rejected connection therefore goes stale too".
// ---------------------------------------------------------------------------------------------

const ALL_STATUSES = ["active", "expired", "rejected"] as const;

describe("1.1a — staleness is the same rule whatever the status", () => {
  const cases: Array<[string, string | null, boolean]> = [
    ["synced 1 h ago", ago(1 * H), false],
    ["synced 12 h 59 min 59.999 s ago", ago(13 * H - 1), false],
    ["synced exactly 13 h ago ('older than' is strict)", ago(13 * H), false],
    ["synced 13 h and 1 ms ago", ago(13 * H + 1), true],
    ["synced 40 days ago", ago(40 * 24 * H), true],
    ["never synced (null)", null, true],
  ];
  for (const status of ALL_STATUSES) {
    for (const [label, lastSuccessfulSyncAt, stale] of cases) {
      it(`${status}, ${label} -> ${stale ? "stale" : "not stale"}`, () => {
        expect(isBankStale(conn({ status, lastSuccessfulSyncAt }), NOW)).toBe(stale);
        const h = evaluateHealth({ connections: [conn({ status, lastSuccessfulSyncAt })], runs: freshRuns, now: NOW });
        expect(h.banks[0]!.stale).toBe(stale);
        expect(h.anyStale).toBe(stale);
        // The schedule is live, so the alarm is exactly the bank's staleness.
        expect(h.alarm).toBe(stale);
      });
    }
  }

  it("the status alone never makes a bank stale: expired/rejected with a fresh sync are not stale", () => {
    for (const status of ["expired", "rejected"] as const) {
      const h = evaluateHealth({ connections: [conn({ status, lastSuccessfulSyncAt: ago(30 * 60_000) })], runs: freshRuns, now: NOW });
      expect(h.banks[0]!).toMatchObject({ stale: false, failing: false, errorClass: null, consentLevel: "expired" });
      expect(h.alarm).toBe(false);
    }
  });

  it("an unknown status value gives the same answer as 'active' (the rule does not branch on status)", () => {
    for (const lastSuccessfulSyncAt of [null, ago(1 * H), ago(13 * H), ago(13 * H + 1)]) {
      const active = isBankStale(conn({ lastSuccessfulSyncAt }), NOW);
      const oddRow: ConnectionRecord = {
        ...conn({ lastSuccessfulSyncAt }),
        status: "suspended" as unknown as ConnectionRecord["status"],
      };
      const odd = isBankStale(oddRow, NOW);
      expect(odd).toBe(active);
    }
  });

  it("isBankStale needs only last_successful_sync_at", () => {
    expect(isBankStale({ lastSuccessfulSyncAt: null }, NOW)).toBe(true);
    expect(isBankStale({ lastSuccessfulSyncAt: ago(2 * H) }, NOW)).toBe(false);
  });

  it("a bad instant on an expired connection throws too (it is no longer skipped as 'not active')", () => {
    expect(() => isBankStale(conn({ status: "expired", lastSuccessfulSyncAt: "not-a-date" }), NOW)).toThrow();
    expect(() => isBankStale(conn({ status: "rejected", lastSuccessfulSyncAt: "2026-13-45" }), NOW)).toThrow();
  });
});

describe("1.1a — failing versus stale for expired and rejected connections", () => {
  // §8 (owner, 2026-10-01): "A consent expired, last success > 13 h ago -> Stale, whatever last_error holds".
  const errors: Array<[string | null, string]> = [
    [null, "brak udanej synchronizacji"],
    ["http_429 /accounts/x/transactions", "limit zapytań banku"],
    ["http_400 /accounts/x/transactions", "bank odrzucił zapytanie lub miał awarię"],
    ["http_503 /accounts/x/balances", "bank odrzucił zapytanie lub miał awarię"],
    ["network_error /accounts/x/balances", "brak połączenia z bankiem"],
    ["http_401 /accounts", "nieznany błąd"],
    ["unexpected_error -", "nieznany błąd"],
  ];
  for (const status of ["expired", "rejected"] as const) {
    for (const [lastError, errorClass] of errors) {
      it(`${status}, last success 14 h ago, last_error ${JSON.stringify(lastError)} -> stale, not failing, '${errorClass}'`, () => {
        const h = evaluateHealth({
          connections: [conn({ status, lastSuccessfulSyncAt: ago(14 * H), lastError })],
          runs: freshRuns,
          now: NOW,
        });
        expect(h.banks[0]!).toMatchObject({ stale: true, failing: false, errorClass });
        expect(h.anyFailing).toBe(false);
        expect(h.alarm).toBe(true);
      });
    }
  }

  it("AC4 still holds for an expired bank: fresh sync + stored error -> failing, no stale, no alarm", () => {
    const h = evaluateHealth({
      connections: [conn({ status: "expired", lastSuccessfulSyncAt: ago(13 * H), lastError: "http_429 /accounts" })],
      runs: freshRuns,
      now: NOW,
    });
    expect(h).toMatchObject({ anyStale: false, anyFailing: true, alarm: false });
  });
});

describe("1.1a with AC14 — the newest connection counts whatever its status", () => {
  it("an older active, freshly synced row cannot keep a newer expired, long-unsynced one from going stale", () => {
    const olderActive = conn({ id: "old", createdAt: "2026-03-01T10:00:00Z", lastSuccessfulSyncAt: ago(1 * H) });
    const newerExpired = conn({ id: "new", createdAt: "2026-09-01T10:00:00Z", status: "expired", lastSuccessfulSyncAt: ago(30 * H) });
    for (const connections of [[olderActive, newerExpired], [newerExpired, olderActive]]) {
      const h = evaluateHealth({ connections, runs: freshRuns, now: NOW });
      expect(h.banks.map((b) => b.connectionId)).toEqual(["new"]);
      expect(h.anyStale).toBe(true);
      expect(h.alarm).toBe(true);
    }
  });

  it.each(["expired", "rejected"] as const)(
    "an older %s, never-synced row raises nothing behind a newer fresh active one (now that such a row can be stale)",
    (status) => {
      const older = conn({ id: "old", createdAt: "2026-03-01T10:00:00Z", status, lastSuccessfulSyncAt: null });
      const newer = conn({ id: "new", createdAt: "2026-09-01T10:00:00Z" });
      for (const connections of [[older, newer], [newer, older]]) {
        const h = evaluateHealth({ connections, runs: freshRuns, now: NOW });
        expect(h.banks.map((b) => b.connectionId)).toEqual(["new"]);
        expect(h).toMatchObject({ anyStale: false, anyFailing: false, alarm: false });
      }
    },
  );

  it("two institutions: one expired and stale, one active and fresh -> alarm, only the expired one stale", () => {
    const h = evaluateHealth({
      connections: [
        conn({ id: "a", institutionName: "Invented A", status: "expired", lastSuccessfulSyncAt: ago(20 * H) }),
        conn({ id: "b", institutionName: "Invented B" }),
      ],
      runs: freshRuns,
      now: NOW,
    });
    expect(h.banks.map((b) => [b.connectionId, b.stale])).toEqual([["a", true], ["b", false]]);
    expect(h.alarm).toBe(true);
  });
});

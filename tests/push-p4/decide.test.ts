/**
 * #150 P4 verifier: the scheduled checks' pure decisions, written from the spec's words
 * (.ai/specs/2026-10-24-push-notifications.md §4.2, §6 keys, AC11–AC14, AC17, AC18), not from the
 * implementation. Invented fixtures only.
 */
import { describe, expect, it } from "vitest";

import {
  decideBroken,
  decideDeadline,
  decideMonthReady,
  decideNewRowsDaily,
  decideScheduledChecks,
  type MonthReadyInputs,
  type Notification,
} from "../../supabase/functions/_shared/notify/decide.ts";
import { monthChecklist } from "../../supabase/functions/_shared/month/checklist.ts";
import type { Member, NotificationKind, NotificationSettings } from "../../supabase/functions/_shared/notify/settings.ts";
import type { ConnectionRecord } from "../../supabase/functions/_shared/health/freshness.ts";

const HOUR = 3_600_000;
const KINDS: NotificationKind[] = ["new_rows", "broken", "deadline", "large_spend", "month_ready"];

function settings(over: Partial<{ off: NotificationKind[]; mode: "per_sync" | "daily" }> = {}): NotificationSettings {
  const enabled = Object.fromEntries(KINDS.map((k) => [k, !(over.off ?? []).includes(k)])) as Record<NotificationKind, boolean>;
  return { enabled, newRowsMode: over.mode ?? "per_sync", largeSpendThresholdMinor: 100_000 };
}
const A = "aaaaaaaa-0000-4000-8000-000000000001";
const B = "bbbbbbbb-0000-4000-8000-000000000002";
const both = (mode: "per_sync" | "daily" = "per_sync"): Member[] => [
  { userId: A, largeSpendSince: null, settings: settings({ mode }) },
  { userId: B, largeSpendSince: null, settings: settings({ mode }) },
];

function conn(over: Partial<ConnectionRecord> & { id: string }): ConnectionRecord {
  return {
    institutionName: "Lazur",
    createdAt: "2025-01-01T00:00:00.000Z",
    status: "active",
    consentValidUntil: "2030-01-01T00:00:00.000Z",
    lastSuccessfulSyncAt: null,
    lastError: null,
    ...over,
  };
}

const usersOf = (ns: Notification[]) => ns.map((n) => n.userId).sort();

// ---------------------------------------------------------------------------------------------
// AC11 — (a) daily
// ---------------------------------------------------------------------------------------------

describe("AC11 (a) daily: rows inserted since 20:00 the previous day (Warsaw), same counting as AC10", () => {
  // #181 re-expression: AC17a now bounds the digest too, so each row carries a resolved date. The
  // insert day is always within 7 days of `now` here, so these cases still test the insert window alone.
  const row = (id: string, insertedAt: string, categoryId: string | null = "cat") =>
    ({ id, insertedAt, categoryId, transactionDateResolved: insertedAt.slice(0, 10) });

  it("CET: 20:00 yesterday is in, 19:59:59 yesterday is out, today's rows are in", () => {
    const now = new Date("2026-01-15T19:10:00.000Z"); // 20:10 CET
    const ns = decideNewRowsDaily({
      now,
      rows: [
        row("in-edge", "2026-01-14T19:00:00.000Z"), // 20:00:00 CET yesterday
        row("out-edge", "2026-01-14T18:59:59.999Z"), // 19:59:59.999 CET yesterday
        row("in-today", "2026-01-15T19:05:00.000Z", null),
      ],
      takeOvers: [],
      members: both("daily"),
    });
    expect(usersOf(ns)).toEqual([A, B]);
    expect(ns[0]!.payload.body).toBe("Dziś 2 nowe transakcje · 1 bez kategorii");
    expect(ns[0]!.kind).toBe("new_rows");
    expect(ns[0]!.payload.kind).toBe("new_rows");
    expect(ns[0]!.occurrenceKey).toBe("2026-01-15");
  });

  it("CEST: 20:00 yesterday is 18:00 UTC", () => {
    const now = new Date("2026-07-15T18:10:00.000Z"); // 20:10 CEST
    const ns = decideNewRowsDaily({
      now,
      rows: [row("in", "2026-07-14T18:00:00.000Z"), row("out", "2026-07-14T17:59:59.000Z")],
      takeOvers: [],
      members: [{ userId: A, largeSpendSince: null, settings: settings({ mode: "daily" }) }],
    });
    expect(ns).toHaveLength(1);
    expect(ns[0]!.payload.body).toBe("Dziś 1 nowa transakcja");
    expect(ns[0]!.payload.path).toBe("/");
  });

  it("on the autumn clock-change day (2026-10-25) 20:00 yesterday is still 20:00 CEST", () => {
    const now = new Date("2026-10-25T19:10:00.000Z"); // 20:10 CET, the day the clock went back
    const ns = decideNewRowsDaily({
      now,
      rows: [row("in", "2026-10-24T18:00:00.000Z"), row("out", "2026-10-24T17:59:00.000Z")],
      takeOvers: [],
      members: [{ userId: A, largeSpendSince: null, settings: settings({ mode: "daily" }) }],
    });
    expect(ns[0]!.payload.body).toBe("Dziś 1 nowa transakcja");
  });

  it("the spec's example body, with no merchant in it", () => {
    const now = new Date("2026-01-15T19:10:00.000Z");
    const rows = Array.from({ length: 7 }, (_, i) => ({
      ...row(`r${i}`, "2026-01-15T06:00:00.000Z", i < 2 ? null : "cat"),
      merchant: "SKLEP WYMYSLONY",
      merchantDisplay: "SKLEP WYMYSLONY",
    }));
    const [n] = decideNewRowsDaily({ now, rows, takeOvers: [], members: [{ userId: A, largeSpendSince: null, settings: settings({ mode: "daily" }) }] });
    expect(n!.payload.body).toBe("Dziś 7 nowych transakcji · 2 bez kategorii");
    expect(n!.payload.body).not.toContain("SKLEP");
    expect(n!.payload.body).not.toMatch(/zł/);
    expect(n!.payload.path).toBe("/"); // a new-rows push opens Home (owner 2026-11-19, #266)
  });

  it("a booked row that took over a hold is not new; a day of only take-overs sends nothing", () => {
    const now = new Date("2026-01-15T19:10:00.000Z");
    const members = [{ userId: A, largeSpendSince: null, settings: settings({ mode: "daily" }) }];
    const rows = [row("booked", "2026-01-15T06:00:00.000Z"), row("plain", "2026-01-15T06:00:00.000Z")];
    const ns = decideNewRowsDaily({ now, rows, takeOvers: [{ holdId: "hold", bookedId: "booked" }], members });
    expect(ns[0]!.payload.body).toBe("Dziś 1 nowa transakcja");
    expect(
      decideNewRowsDaily({ now, rows: [rows[0]!], takeOvers: [{ holdId: "hold", bookedId: "booked" }], members }),
    ).toEqual([]);
  });

  it("none inserted → no notification", () => {
    expect(
      decideNewRowsDaily({
        now: new Date("2026-01-15T19:10:00.000Z"),
        rows: [row("old", "2026-01-13T19:00:00.000Z")],
        takeOvers: [],
        members: both("daily"),
      }),
    ).toEqual([]);
  });

  it("only members with (a) on in daily mode get the digest", () => {
    const ns = decideNewRowsDaily({
      now: new Date("2026-01-15T19:10:00.000Z"),
      rows: [row("r", "2026-01-15T06:00:00.000Z")],
      takeOvers: [],
      members: [
        { userId: A, largeSpendSince: null, settings: settings({ mode: "per_sync" }) },
        { userId: B, largeSpendSince: null, settings: settings({ mode: "daily", off: ["new_rows"] }) },
        { userId: "c", largeSpendSince: null, settings: settings({ mode: "daily" }) },
      ],
    });
    expect(usersOf(ns)).toEqual(["c"]);
  });

  it("Warsaw time, not UTC: a row at 00:30 Warsaw today (23:30 UTC yesterday) is in; 19:30 Warsaw yesterday is out", () => {
    const ns = decideNewRowsDaily({
      now: new Date("2026-01-15T19:10:00.000Z"),
      rows: [row("after-midnight", "2026-01-14T23:30:00.000Z"), row("before-cutoff", "2026-01-14T18:30:00.000Z")],
      takeOvers: [],
      members: [{ userId: A, largeSpendSince: null, settings: settings({ mode: "daily" }) }],
    });
    expect(ns).toHaveLength(1);
    expect(ns[0]!.payload.body).toBe("Dziś 1 nowa transakcja");
  });

  it("a row inserted after `now` is not counted", () => {
    expect(
      decideNewRowsDaily({
        now: new Date("2026-01-15T19:10:00.000Z"),
        rows: [row("future", "2026-01-15T19:20:00.000Z")],
        takeOvers: [],
        members: both("daily"),
      }),
    ).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// AC12 / AC13 — (b)
// ---------------------------------------------------------------------------------------------

describe("AC12 (b) stale bank and dead schedule, once per occurrence", () => {
  const now = new Date("2026-03-10T12:10:00.000Z");
  const freshRun = [{ startedAt: new Date(now.getTime() - HOUR).toISOString() }];

  it("a bank last synced over 13 h ago sends (b) to both members, keyed by connection + last sync", () => {
    const last = new Date(now.getTime() - 14 * HOUR).toISOString();
    const ns = decideBroken({ sync: { runs: [], accounts: [], accesses: [] }, now, connections: [conn({ id: "c1", lastSuccessfulSyncAt: last })], runs: freshRun, backups: [], members: both() });
    expect(usersOf(ns)).toEqual([A, B]);
    expect(ns[0]!.kind).toBe("broken");
    expect(ns[0]!.payload.kind).toBe("broken");
    expect(ns[0]!.payload.body).toBe("Lazur: dane nieaktualne od 14 godz.");
    expect(ns[0]!.payload.path).toBe("/wiecej/polaczenia");
    expect(ns[0]!.occurrenceKey).toContain("c1");
    expect(ns[0]!.occurrenceKey).toContain(new Date(last).toISOString());
  });

  it("a bank synced 12 h ago sends nothing", () => {
    const last = new Date(now.getTime() - 12 * HOUR).toISOString();
    expect(decideBroken({ sync: { runs: [], accounts: [], accesses: [] }, now, connections: [conn({ id: "c1", lastSuccessfulSyncAt: last })], runs: freshRun, backups: [], members: both() })).toEqual([]);
  });

  it("the same stale state gives the same key at a later check; after a recovery the new staleness is a new key", () => {
    const last = "2026-03-09T20:00:00.000Z";
    const first = decideBroken({ sync: { runs: [], accounts: [], accesses: [] }, now, connections: [conn({ id: "c1", lastSuccessfulSyncAt: last })], runs: freshRun, backups: [], members: both() });
    const later = new Date(now.getTime() + 6 * HOUR);
    const second = decideBroken({ sync: { runs: [], accounts: [], accesses: [] }, now: later, connections: [conn({ id: "c1", lastSuccessfulSyncAt: "2026-03-09T20:00:00+00:00" })], runs: [{ startedAt: later.toISOString() }], backups: [], members: both() });
    expect(second.map((n) => n.occurrenceKey)).toEqual(first.map((n) => n.occurrenceKey));
    const recoveredThenStale = decideBroken({ sync: { runs: [], accounts: [], accesses: [] },
      now: new Date("2026-03-11T12:10:00.000Z"),
      connections: [conn({ id: "c1", lastSuccessfulSyncAt: "2026-03-10T20:00:00.000Z" })],
      runs: [{ startedAt: "2026-03-11T12:00:00.000Z" }],
      backups: [],
      members: both(),
    });
    expect(recoveredThenStale[0]!.occurrenceKey).not.toBe(first[0]!.occurrenceKey);
  });

  it("a connection not yet synced since its renewal sends no (b), though job 3 counts it stale", () => {
    const old = conn({ id: "old", status: "expired", createdAt: "2025-01-01T00:00:00.000Z", lastSuccessfulSyncAt: "2026-03-01T05:00:00.000Z" });
    const renewed = conn({ id: "new", createdAt: "2026-03-10T10:00:00.000Z", lastSuccessfulSyncAt: null });
    expect(decideBroken({ sync: { runs: [], accounts: [], accesses: [] }, now, connections: [old, renewed], runs: freshRun, backups: [], members: both() })).toEqual([]);
  });

  it("the schedule dead (no run started in 13 h) sends (b) keyed by the last run's start", () => {
    const started = new Date(now.getTime() - 26 * HOUR).toISOString();
    const ns = decideBroken({ sync: { runs: [], accounts: [], accesses: [] }, now, connections: [], runs: [{ startedAt: started }, { startedAt: "2026-03-01T00:00:00.000Z" }], backups: [], members: both() });
    expect(ns).toHaveLength(2);
    expect(ns[0]!.payload.body).toBe("Synchronizacja nie działa od 26 godz.");
    expect(ns[0]!.occurrenceKey).toBe(new Date(started).toISOString());
    expect(ns[0]!.payload.path).toBe("/wiecej/polaczenia");
  });

  it("a run 12 h ago: the schedule is alive, no (b)", () => {
    expect(decideBroken({ sync: { runs: [], accounts: [], accesses: [] }, now, connections: [], runs: [{ startedAt: new Date(now.getTime() - 12 * HOUR).toISOString() }], backups: [], members: both() })).toEqual([]);
  });
});

describe("AC13 (b) backup older than 8 calendar days, once per occurrence (the newest backup's id)", () => {
  const now = new Date("2026-03-20T12:10:00.000Z");
  const runs = [{ startedAt: "2026-03-20T12:00:00.000Z" }];
  it("9 days → (b) „Kopia zapasowa: 9 dni bez kopii”, keyed by the newest backup's id, opens Więcej", () => {
    const ns = decideBroken({ sync: { runs: [], accounts: [], accesses: [] },
      now, connections: [], runs, members: both(),
      backups: [{ id: "older", ranAt: "2026-03-01T10:00:00.000Z" }, { id: "newest", ranAt: "2026-03-11T10:00:00.000Z" }],
    });
    expect(usersOf(ns)).toEqual([A, B]);
    expect(ns[0]!.occurrenceKey).toBe("newest");
    expect(ns[0]!.payload.body).toBe("Kopia zapasowa: 9 dni bez kopii");
    expect(ns[0]!.payload.path).toBe("/wiecej");
    expect(ns[0]!.payload.kind).toBe("broken");
  });
  it("exactly 8 days → nothing", () => {
    expect(decideBroken({ sync: { runs: [], accounts: [], accesses: [] }, now, connections: [], runs, members: both(), backups: [{ id: "b", ranAt: "2026-03-12T10:00:00.000Z" }] })).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// AC14 — (c)
// ---------------------------------------------------------------------------------------------

describe("AC14 (c) once per consent level 14d, 3d, expired", () => {
  const now = new Date("2026-12-14T06:10:00.000Z");
  const at = (days: number) => new Date(Date.parse("2026-12-14T10:00:00.000Z") + days * 24 * HOUR).toISOString();
  const one = (c: ConnectionRecord) => decideDeadline({ now, connections: [c], members: both() });

  it("14 days → key `id:14d`, the spec's body", () => {
    const ns = one(conn({ id: "rev", institutionName: "Orbita", consentValidUntil: at(14) }));
    expect(usersOf(ns)).toEqual([A, B]);
    expect(ns[0]!.occurrenceKey).toBe("rev:14d");
    expect(ns[0]!.payload.body).toBe("Zgoda Orbita wygasa za 14 dni (28.12)");
    expect(ns[0]!.payload.path).toBe("/wiecej/polaczenia");
    expect(ns[0]!.payload.kind).toBe("deadline");
  });
  it("10 days is still level 14d — the same key, so no second (c)", () => {
    expect(one(conn({ id: "rev", consentValidUntil: at(10) }))[0]!.occurrenceKey).toBe("rev:14d");
  });
  it("3 days → `id:3d`, a new occurrence", () => {
    expect(one(conn({ id: "rev", consentValidUntil: at(3) }))[0]!.occurrenceKey).toBe("rev:3d");
  });
  it("expired (status or date) → `id:expired`", () => {
    expect(one(conn({ id: "rev", status: "expired" }))[0]!.occurrenceKey).toBe("rev:expired");
    expect(one(conn({ id: "rev", consentValidUntil: at(-1) }))[0]!.occurrenceKey).toBe("rev:expired");
  });
  it("15 days → nothing", () => {
    expect(one(conn({ id: "rev", consentValidUntil: at(15) }))).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// AC17 — (f)
// ---------------------------------------------------------------------------------------------

describe("AC17 (f) once for the previous month when every checklist item is ✓ and it is not closed", () => {
  const now = new Date("2026-11-05T19:10:00.000Z"); // 20:10 CET on 5 November
  const ready = (): MonthReadyInputs => ({
    connections: [conn({ id: "c1", lastSuccessfulSyncAt: "2026-11-05T19:00:00.000Z" })],
    uncategorisedCount: 0,
    pendingHoldCount: 0,
    manualItems: [{ name: "Gotówka w domu", latestAsOf: "2026-10-31" }],
    uploadedAccounts: [{ name: "Konto wgrywane", dataThrough: "2026-10-31" }],
    gapCount: 0,
    closed: false,
  });

  it("all ✓ → (f) „Październik gotowy do zamknięcia”, keyed by the month, opening Miesiąc on it", () => {
    const ns = decideMonthReady({ now, previous: ready(), members: both() });
    expect(usersOf(ns)).toEqual([A, B]);
    expect(ns[0]!.kind).toBe("month_ready");
    expect(ns[0]!.payload.kind).toBe("month_ready");
    expect(ns[0]!.occurrenceKey).toBe("2026-10");
    expect(ns[0]!.payload.body).toBe("Październik gotowy do zamknięcia");
    expect(ns[0]!.payload.path).toBe("/miesiac?miesiac=2026-10");
  });

  it("the checklist (f) reads is Miesiąc's six items, in Miesiąc's order", () => {
    const { closed: _closed, ...rest } = ready();
    expect(monthChecklist({ ...rest, month: "2026-10" }).map((i) => i.key)).toEqual([
      "bank-data", "uncategorised", "pending-holds", "manual-stale", "upload-data", "gaps",
    ]);
  });

  const blockers: [string, (i: MonthReadyInputs) => MonthReadyInputs][] = [
    ["bank data: no sync 48 h after the month's end", (i) => ({ ...i, connections: [conn({ id: "c1", lastSuccessfulSyncAt: "2026-11-01T12:00:00.000Z" })] })],
    ["bank data: no connection at all", (i) => ({ ...i, connections: [] })],
    ["one uncategorised row", (i) => ({ ...i, uncategorisedCount: 1 })],
    ["one pending hold", (i) => ({ ...i, pendingHoldCount: 1 })],
    ["a stale manual balance", (i) => ({ ...i, manualItems: [...i.manualItems, { name: "Lokata", latestAsOf: "2026-10-30" }] })],
    ["a manual item never entered", (i) => ({ ...i, manualItems: [{ name: "Nowa", latestAsOf: null }] })],
    ["an uploaded account's data short of the month's end", (i) => ({ ...i, uploadedAccounts: [{ name: "Konto wgrywane", dataThrough: "2026-10-30" }] })],
    ["one own-transfer gap", (i) => ({ ...i, gapCount: 1 })],
    ["the month is closed", (i) => ({ ...i, closed: true })],
  ];
  for (const [what, change] of blockers) {
    it(`blocked by ${what} alone`, () => {
      expect(decideMonthReady({ now, previous: change(ready()), members: both() })).toEqual([]);
    });
  }

  it("on the 1st (bank data needs a sync 48 h after the month ends) no (f) yet", () => {
    const early = new Date("2026-11-01T19:10:00.000Z");
    const i = { ...ready(), connections: [conn({ id: "c1", lastSuccessfulSyncAt: "2026-11-01T19:00:00.000Z" })] };
    expect(decideMonthReady({ now: early, previous: i, members: both() })).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// AC18 and the evening split, through the one entry the check uses
// ---------------------------------------------------------------------------------------------

describe("AC18 and §4.2's timing through decideScheduledChecks", () => {
  const now = new Date("2026-11-05T19:10:00.000Z");
  const connections = [
    conn({ id: "stale", institutionName: "Lazur", lastSuccessfulSyncAt: "2026-11-04T19:00:00.000Z" }),
    conn({ id: "rev", institutionName: "Orbita", consentValidUntil: "2026-11-08T10:00:00.000Z", lastSuccessfulSyncAt: "2026-11-05T19:00:00.000Z" }),
  ];
  const evening = {
    // #181 re-expression: a resolved date inside AC17a's bound (the day of `now`).
    dailyRows: [{ id: "r1", categoryId: null, insertedAt: "2026-11-05T12:00:00.000Z", transactionDateResolved: "2026-11-05" }],
    dailyTakeOvers: [],
    previous: {
      connections: [conn({ id: "x", lastSuccessfulSyncAt: "2026-11-05T19:00:00.000Z" })],
      uncategorisedCount: 0, pendingHoldCount: 0, manualItems: [], uploadedAccounts: [], gapCount: 0, closed: false,
    },
  };
  const base = { sync: { runs: [], accounts: [], accesses: [] }, now, connections, runs: [{ startedAt: "2026-11-05T19:00:00.000Z" }], backups: [{ id: "bk", ranAt: "2026-10-20T10:00:00.000Z" }] };

  it("a daytime check sends (b) and (c) only; the evening one adds (a) daily and (f)", () => {
    const members = both("daily");
    const day = decideScheduledChecks({ ...base, members, evening: null });
    expect([...new Set(day.map((n) => n.kind))].sort()).toEqual(["broken", "deadline"]);
    const eve = decideScheduledChecks({ ...base, members, evening });
    expect([...new Set(eve.map((n) => n.kind))].sort()).toEqual(["broken", "deadline", "month_ready", "new_rows"]);
    for (const n of eve) expect(n.payload.kind).toBe(n.kind);
    // The scheduled check never sends (e): that is the sync's (P3).
    expect(eve.some((n) => n.kind === "large_spend")).toBe(false);
  });

  for (const kind of ["new_rows", "broken", "deadline", "month_ready"] as NotificationKind[]) {
    it(`a member who switched (${kind}) off gets none of it; the other member still does`, () => {
      const members: Member[] = [
        { userId: A, largeSpendSince: null, settings: settings({ mode: "daily", off: [kind] }) },
        { userId: B, largeSpendSince: null, settings: settings({ mode: "daily" }) },
      ];
      const ns = decideScheduledChecks({ ...base, members, evening });
      expect(ns.filter((n) => n.kind === kind && n.userId === A)).toEqual([]);
      expect(ns.filter((n) => n.kind === kind && n.userId === B).length).toBeGreaterThan(0);
      // A's other kinds are unaffected.
      expect(ns.filter((n) => n.userId === A && n.kind !== kind).length).toBeGreaterThan(0);
    });
  }

  it("every kind off → nothing at all for that member", () => {
    const members: Member[] = [{ userId: A, largeSpendSince: null, settings: settings({ mode: "daily", off: KINDS }) }];
    expect(decideScheduledChecks({ ...base, members, evening })).toEqual([]);
  });

  it("no occurrence key carries an amount or a merchant (§6)", () => {
    for (const n of decideScheduledChecks({ ...base, members: both("daily"), evening })) {
      expect(n.occurrenceKey).not.toMatch(/zł|,\d\d/);
    }
  });
});

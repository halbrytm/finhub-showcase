/**
 * #181 G2 (N2) verifier, pure: the daily digest's window and AC17a's bound, written from the decided
 * criterion (/cto 2026-10-30, `.ai/work/39-pin-guard-digest-181.md`):
 *
 *   lower bound = `finished_at` of the latest `sync_runs` row that started yesterday (Warsaw) at or
 *   after 20:00; none, or unfinished → 20:00 yesterday as before. Upper bound `now`. A row whose
 *   `transaction_date_resolved` is more than 7 days before the run is not counted. A new bank's first
 *   sync must not produce „734 nowych”.
 *
 * The expected instants below are worked out by hand from the Warsaw offsets (CET = UTC+1,
 * CEST = UTC+2; 2026 changes: 29 March and 25 October), not read from the implementation. The
 * database half (which run the Edge Function picks) is `evening-window-function.test.ts`.
 *
 * A suite over the three functions under test, so that `digest.test.ts` runs it on the real ones and
 * a mutation run can run it on mutants (the session could not copy the tree outside the repository).
 * Invented values only.
 */
import { generateKeyPairSync } from "node:crypto";

import { describe, expect, it } from "vitest";

import type { DailyRow } from "../../supabase/functions/_shared/notify/decide.ts";
import { authSecret, decrypt, receiverPublic } from "../push-p1/decrypt.ts";
import type * as Decide from "../../supabase/functions/_shared/notify/decide.ts";
import type * as Checks from "../../supabase/functions/_shared/notify/checks.ts";
import type { ScheduledCheckPorts } from "../../supabase/functions/_shared/notify/checks.ts";
import { deliveryConfigFrom } from "../../supabase/functions/_shared/notify/deliver.ts";
import type { Member, NotificationKind } from "../../supabase/functions/_shared/notify/settings.ts";

export interface DigestImpl {
  decideNewRowsDaily: typeof Decide.decideNewRowsDaily;
  previousEveningRunRange: typeof Decide.previousEveningRunRange;
  runScheduledChecks: typeof Checks.runScheduledChecks;
}

/** A decrypted push payload (payload.ts). */
type Posted = { kind?: string; body: string; path: string };

const KINDS: NotificationKind[] =["new_rows", "broken", "deadline", "large_spend", "month_ready"];
const daily: Member = {
  userId: "invented-daily-member",
  largeSpendSince: null,
  settings: {
    enabled: Object.fromEntries(KINDS.map((k) => [k, k === "new_rows"])) as Record<NotificationKind, boolean>,
    newRowsMode: "daily",
    largeSpendThresholdMinor: 100_000,
  },
};

// Winter: today 2026-01-15 at 20:10 CET; yesterday's 20:00 CET is 19:00 UTC.
const NOW = new Date("2026-01-15T19:10:00.000Z");
const TODAY = "2026-01-15";

let seq = 0;
function row(insertedAt: string, over: Partial<DailyRow> = {}): DailyRow {
  seq += 1;
  return { id: `r${seq}`, categoryId: "invented-category", insertedAt, transactionDateResolved: TODAY, ...over };
}

export function digestSuite(label: string, impl: DigestImpl): void {
  const { decideNewRowsDaily, previousEveningRunRange, runScheduledChecks } = impl;

  /** How many rows the digest counts: the N of „Dziś N …”, 0 when it sends nothing. */
  function counted(rows: DailyRow[], finishedAt: string | Date | null | undefined, now = NOW, takeOvers: { holdId: string; bookedId: string }[] = []): number {
    const out = decideNewRowsDaily({ now, previousEveningFinishedAt: finishedAt, rows, takeOvers, members: [daily] });
    if (out.length === 0) return 0;
    expect(out).toHaveLength(1);
    const match = /^Dziś (\d+) /.exec(out[0]!.payload.body);
    expect(match, out[0]!.payload.body).not.toBeNull();
    return Number(match![1]);
  }

  describe(`[${label}] G2: the lower bound is the finish of yesterday's evening run`, () => {
    it("brief example: the run finished 20:03:10 → a row inserted 20:02 yesterday is not counted today, one at 20:04 is", () => {
      const finished = "2026-01-14T19:03:10.000000+00:00"; // 20:03:10 CET yesterday
      expect(counted([row("2026-01-14T19:02:00.000000+00:00")], finished)).toBe(0);
      expect(counted([row("2026-01-14T19:04:00.000000+00:00")], finished)).toBe(1);
      expect(counted([row("2026-01-14T19:02:00.000000+00:00"), row("2026-01-14T19:04:00.000000+00:00"), row("2026-01-15T12:00:00.000000+00:00")], finished)).toBe(2);
    });

    it("the same in summer (CEST): finished 20:03:10 CEST is 18:03:10 UTC", () => {
      const now = new Date("2026-07-15T18:10:00.000Z");
      const finished = "2026-07-14T18:03:10.000000+00:00";
      const rows = [
        row("2026-07-14T18:02:00.000000+00:00", { transactionDateResolved: "2026-07-14" }),
        row("2026-07-14T18:04:00.000000+00:00", { transactionDateResolved: "2026-07-14" }),
      ];
      expect(counted(rows, finished, now)).toBe(1);
    });

    it("the finish given as a JS Date works the same as the PostgREST string", () => {
      const finished = new Date("2026-01-14T19:03:10.000Z");
      expect(counted([row("2026-01-14T19:02:00.000000+00:00"), row("2026-01-14T19:04:00.000000+00:00")], finished)).toBe(1);
    });

    for (const [what, finishedAt] of [["no evening run (undefined)", undefined], ["no evening run, or unfinished (null)", null]] as const) {
      it(`${what} → 20:00 yesterday as before: 19:59:59.999999 out, 20:00:00 in`, () => {
        expect(counted([row("2026-01-14T18:59:59.999999+00:00")], finishedAt)).toBe(0);
        expect(counted([row("2026-01-14T19:00:00.000000+00:00")], finishedAt)).toBe(1);
        expect(counted([row("2026-01-14T19:02:00.000000+00:00")], finishedAt)).toBe(1);
      });
    }

    it("upper bound `now`: a row inserted after now is not counted", () => {
      const finished = "2026-01-14T19:03:10.000000+00:00";
      expect(counted([row("2026-01-15T19:10:00.000001+00:00")], finished)).toBe(0);
      expect(counted([row("2026-01-15T19:10:00.000000+00:00")], finished)).toBe(1);
    });

    it("microseconds at the finish: one µs before is out; exactly at and after are in", () => {
      const finished = "2026-01-14T19:03:10.123456+00:00";
      expect(counted([row("2026-01-14T19:03:10.123455+00:00")], finished)).toBe(0);
      expect(counted([row("2026-01-14T19:03:10.123456+00:00")], finished)).toBe(1);
      expect(counted([row("2026-01-14T19:03:10.123457+00:00")], finished)).toBe(1);
    });

    it("adversarial, clock skew: a finish after `now` leaves an empty window (the literal reading: lower bound finish, upper bound now)", () => {
      const finished = "2026-01-15T19:11:00.000000+00:00"; // a minute after NOW
      expect(counted([row("2026-01-15T10:00:00.000000+00:00"), row("2026-01-15T19:09:00.000000+00:00")], finished)).toBe(0);
    });
  });

  describe(`[${label}] G2: previousEveningRunRange — yesterday 20:00 Warsaw to today's Warsaw midnight, across DST`, () => {
    const cases: [string, string, string, string][] = [
      // [what, now (UTC), expected since (UTC), expected toExclusive (UTC)]
      ["winter", "2026-01-15T19:10:00.000Z", "2026-01-14T19:00:00.000Z", "2026-01-14T23:00:00.000Z"],
      ["summer", "2026-07-15T18:10:00.000Z", "2026-07-14T18:00:00.000Z", "2026-07-14T22:00:00.000Z"],
      ["autumn change day (yesterday was still CEST)", "2026-10-25T19:10:00.000Z", "2026-10-24T18:00:00.000Z", "2026-10-24T22:00:00.000Z"],
      ["the day after the autumn change (yesterday's evening was CET)", "2026-10-26T19:10:00.000Z", "2026-10-25T19:00:00.000Z", "2026-10-25T23:00:00.000Z"],
      ["spring change day (yesterday was still CET)", "2026-03-29T18:10:00.000Z", "2026-03-28T19:00:00.000Z", "2026-03-28T23:00:00.000Z"],
      ["the day after the spring change (yesterday's evening was CEST)", "2026-03-30T18:10:00.000Z", "2026-03-29T18:00:00.000Z", "2026-03-29T22:00:00.000Z"],
      ["00:30 Warsaw (23:30 UTC the day before): yesterday is the Warsaw day before", "2026-01-14T23:30:00.000Z", "2026-01-14T19:00:00.000Z", "2026-01-14T23:00:00.000Z"],
      ["year boundary", "2026-01-01T19:10:00.000Z", "2025-12-31T19:00:00.000Z", "2025-12-31T23:00:00.000Z"],
    ];
    for (const [what, now, since, toExclusive] of cases) {
      it(what, () => {
        const range = previousEveningRunRange(new Date(now));
        expect(range.since.toISOString()).toBe(since);
        expect(range.toExclusive.toISOString()).toBe(toExclusive);
      });
    }

    it("with no evening run, the digest's 20:00 fallback is right on both DST days", () => {
      // Autumn change day: yesterday 24 Oct 20:00 CEST = 18:00 UTC.
      const autumn = new Date("2026-10-25T19:10:00.000Z");
      const a = [row("2026-10-24T17:59:59.999999+00:00", { transactionDateResolved: "2026-10-24" }), row("2026-10-24T18:00:00.000000+00:00", { transactionDateResolved: "2026-10-24" })];
      expect(counted(a, null, autumn)).toBe(1);
      // Spring change day: yesterday 28 Mar 20:00 CET = 19:00 UTC.
      const spring = new Date("2026-03-29T18:10:00.000Z");
      const s = [row("2026-03-28T18:59:59.999999+00:00", { transactionDateResolved: "2026-03-28" }), row("2026-03-28T19:00:00.000000+00:00", { transactionDateResolved: "2026-03-28" })];
      expect(counted(s, null, spring)).toBe(1);
    });
  });

  describe(`[${label}] G2 AC17a: a row resolved more than 7 days before the run is not counted in the digest`, () => {
    const today = "2026-01-15T12:00:00.000000+00:00";
    it("inserted today, resolved 30 days ago → not counted; 7 days ago → counted; 8 days ago → not", () => {
      expect(counted([row(today, { transactionDateResolved: "2025-12-16" })], null)).toBe(0);
      expect(counted([row(today, { transactionDateResolved: "2026-01-08" })], null)).toBe(1);
      expect(counted([row(today, { transactionDateResolved: "2026-01-07" })], null)).toBe(0);
    });

    it("a new bank's first sync: 734 old rows and 2 recent ones → „Dziś 2 …”, never „734 nowych”", () => {
      const rows: DailyRow[] = [];
      // Two years of history, one row a day from 2024-01-01 to 2026-01-03 — all older than 2026-01-08.
      for (let i = 0; i < 734; i++) {
        rows.push(row(today, { transactionDateResolved: new Date(Date.parse("2024-01-01T00:00:00Z") + i * 86_400_000).toISOString().slice(0, 10) }));
      }
      expect(rows.at(-1)!.transactionDateResolved).toBe("2026-01-03");
      rows.push(row(today, { transactionDateResolved: "2026-01-15" }), row(today, { transactionDateResolved: "2026-01-10" }));
      const out = decideNewRowsDaily({ now: NOW, previousEveningFinishedAt: null, rows, takeOvers: [], members: [daily] });
      expect(out).toHaveLength(1);
      expect(out[0]!.payload.body).toBe("Dziś 2 nowe transakcje");
      expect(out[0]!.payload.body).not.toContain("734");
    });

    it("the bound and the window both apply: a recent-dated row before the finish stays out", () => {
      const finished = "2026-01-14T19:03:10.000000+00:00";
      expect(counted([row("2026-01-14T19:02:00.000000+00:00", { transactionDateResolved: "2026-01-14" })], finished)).toBe(0);
    });
  });

  describe(`[${label}] G2: hold take-overs in the window — unchanged (a booked row that took over a hold is not new)`, () => {
    const finished = "2026-01-14T19:03:10.000000+00:00";
    it("hold inserted before the finish, booked today taking it over → nothing new", () => {
      const hold = row("2026-01-14T19:02:00.000000+00:00");
      const booked = row("2026-01-15T05:00:00.000000+00:00");
      expect(counted([hold, booked], finished, NOW, [{ holdId: hold.id, bookedId: booked.id }])).toBe(0);
    });
    it("hold inserted today, booked later today taking it over → the hold counts once, the booked row not", () => {
      const hold = row("2026-01-15T05:00:00.000000+00:00");
      const booked = row("2026-01-15T12:00:00.000000+00:00");
      const plain = row("2026-01-15T12:00:00.000000+00:00");
      expect(counted([hold, booked, plain], finished, NOW, [{ holdId: hold.id, bookedId: booked.id }])).toBe(2);
    });
  });

  describe(`[${label}] G2 wiring: the scheduled evening check asks for yesterday's evening runs and uses the finish it gets`, () => {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const config = deliveryConfigFrom({ vapidPrivateJwk: JSON.stringify(privateKey.export({ format: "jwk" })), vapidSubject: "mailto:invented@example.invalid", extraOrigins: undefined });

    /** Ports over fakes; a sent push is decrypted (no network) and its payload kept in `posted`. */
    function ports(eveningRun: { finishedAt: string | null } | null, rows: DailyRow[], asked: { since: Date; toExclusive: Date }[], posted: Posted[]): ScheduledCheckPorts {
      const subscription = { id: "s1", endpoint: "https://web.push.apple.com/invented-device", p256dh: receiverPublic, auth: authSecret };
      return {
        now: () => NOW, log: () => {}, notificationsEnabled: async () => true, deliveryConfig: () => config,
        readMembers: async () => [daily],
        readConnections: async () => [], readSyncReadingRows: async () => ({ runs: [], accounts: [], accesses: [] }),
        readNewestRun: async () => [], readNewestBackup: async () => [],
        readLatestEveningRun: async (since, toExclusive) => { asked.push({ since, toExclusive }); return eveningRun; },
        readBankRowsInsertedSince: async () => rows, readTakeOvers: async () => [],
        readMonthRows: async () => [], readManualItems: async () => [], readUploadedAccounts: async () => [], isMonthClosed: async () => false,
        readGapInputs: async () => ({ windowDays: null, accounts: [], rows: [], pairedIds: new Set<string>(), brokenIds: new Set<string>(), outsideTotalsCategoryIds: new Set<string>() }),
        claimOccurrence: async () => true, listSubscriptions: async () => [subscription],
        subscriptionExists: async () => true,
        post: async (request) => { posted.push(JSON.parse(decrypt(new Uint8Array(request.body)).toString("utf8")) as Posted); return 201; },
        deleteSubscription: async () => {}, stampSuccess: async () => {},
      };
    }
    const rows = () => [row("2026-01-14T19:02:00.000000+00:00"), row("2026-01-14T19:04:00.000000+00:00")];
    const digest = (posted: Posted[]) => posted.filter((p) => p.kind === "new_rows").map((p) => p.body);

    it("asks for runs started in [yesterday 20:00 Warsaw, today 00:00 Warsaw)", async () => {
      const asked: { since: Date; toExclusive: Date }[] = [];
      await runScheduledChecks({ evening: true }, ports(null, rows(), asked, []));
      expect(asked.map((a) => [a.since.toISOString(), a.toExclusive.toISOString()])).toEqual([["2026-01-14T19:00:00.000Z", "2026-01-14T23:00:00.000Z"]]);
    });
    it("a finished evening run moves the bound to its finish", async () => {
      const posted: Posted[] = [];
      await runScheduledChecks({ evening: true }, ports({ finishedAt: "2026-01-14T19:03:10.000000+00:00" }, rows(), [], posted));
      expect(digest(posted)).toEqual(["Dziś 1 nowa transakcja"]);
    });
    it("an unfinished evening run → 20:00", async () => {
      const posted: Posted[] = [];
      await runScheduledChecks({ evening: true }, ports({ finishedAt: null }, rows(), [], posted));
      expect(digest(posted)).toEqual(["Dziś 2 nowe transakcje"]);
    });
    it("no evening run → 20:00", async () => {
      const posted: Posted[] = [];
      await runScheduledChecks({ evening: true }, ports(null, rows(), [], posted));
      expect(digest(posted)).toEqual(["Dziś 2 nowe transakcje"]);
    });
    it("a daytime check does not ask for the evening run", async () => {
      const asked: { since: Date; toExclusive: Date }[] = [];
      await runScheduledChecks({ evening: false }, ports(null, rows(), asked, []));
      expect(asked).toEqual([]);
    });
  });
}

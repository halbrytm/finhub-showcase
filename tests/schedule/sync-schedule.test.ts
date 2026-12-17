/**
 * Job 2 step 1.2 (.ai/specs/2026-09-29-job2-stay-current.md, §9; brief D22): the sync schedule
 * as a TypeScript constant — 07:00, 13:00, 20:00 Europe/Warsaw, all year — and the drift test
 * that fails when it disagrees with the migration that actually enforces the schedule.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  SYNC_CRON_SCHEDULE,
  SYNC_HOURS,
  SYNC_TIME_ZONE,
  nextSyncAfter,
} from "../../supabase/functions/_shared/schedule/sync.ts";

// Overridable only so a deliberately drifted copy can be fed in to prove the test fails.
const migrationPath = process.env.FINHUB_SYNC_SCHEDULE_MIGRATION_FILE ??
  fileURLToPath(
    new URL("../../supabase/migrations/20260929150000_local_time_schedule.sql", import.meta.url),
  );

/** SQL with `--` comments removed, so only the statements are read. */
function migrationStatements(): string {
  return readFileSync(migrationPath, "utf8")
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n");
}

describe("drift: _shared/schedule/sync.ts agrees with 20260929150000_local_time_schedule.sql", () => {
  const sql = migrationStatements();

  it("the gate's hours are the TypeScript hours", () => {
    const gate = /create function private\.sync_due_at[\s\S]*?\$\$([\s\S]*?)\$\$/.exec(sql);
    expect(gate, "private.sync_due_at not found in the migration").not.toBeNull();
    const hoursList = /\bin\s*\(([\d\s,]+)\)/.exec(gate![1]!);
    expect(hoursList, "no `in (…)` hour list in private.sync_due_at").not.toBeNull();
    const sqlHours = hoursList![1]!.split(",").map((h) => Number(h.trim()));
    expect([...sqlHours].sort((a, b) => a - b)).toEqual([...SYNC_HOURS]);
    expect([...SYNC_HOURS]).toEqual([7, 13, 20]);
  });

  it("the gate's time zone is the TypeScript time zone", () => {
    const gate = /create function private\.sync_due_at[\s\S]*?\$\$([\s\S]*?)\$\$/.exec(sql)!;
    const zones = [...gate[1]!.matchAll(/at time zone '([^']+)'/g)].map((m) => m[1]);
    expect(zones.length).toBeGreaterThan(0);
    for (const zone of zones) expect(zone).toBe(SYNC_TIME_ZONE);
    expect(SYNC_TIME_ZONE).toBe("Europe/Warsaw");
  });

  it("the finhub-sync cron literal is the TypeScript cron literal", () => {
    const call = /cron\.schedule\(\s*'finhub-sync'\s*,\s*'([^']+)'/.exec(sql);
    expect(call, "cron.schedule('finhub-sync', …) not found in the migration").not.toBeNull();
    expect(call![1]).toBe(SYNC_CRON_SCHEDULE);
  });

  it("the cron fires at minute 0 of exactly every UTC hour that is a sync hour under CET or CEST", () => {
    // Derived here from the hours, not taken from either file: a Warsaw hour h is UTC h-1 in
    // winter and h-2 in summer.
    const expected = [...new Set(SYNC_HOURS.flatMap((h) => [h - 1, h - 2]))].sort((a, b) => a - b);
    const [minute, hours, dom, month, dow] = SYNC_CRON_SCHEDULE.split(" ");
    expect(minute).toBe("0");
    expect([dom, month, dow]).toEqual(["*", "*", "*"]);
    expect(hours!.split(",").map(Number)).toEqual(expected);
  });
});

/** Warsaw wall clock at an instant, read independently of the implementation. */
const WARSAW = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Warsaw",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });

function warsaw(d: Date): string {
  return WARSAW.format(d);
}

function next(iso: string): string {
  return nextSyncAfter(new Date(iso)).toISOString();
}

describe("nextSyncAfter: ordinary days", () => {
  it("summer (CEST): 07:00, 13:00, 20:00 Warsaw are 05:00, 11:00, 18:00 UTC", () => {
    expect(next("2026-07-15T03:00:00.000Z")).toBe("2026-07-15T05:00:00.000Z");
    expect(next("2026-07-15T06:00:00.000Z")).toBe("2026-07-15T11:00:00.000Z");
    expect(next("2026-07-15T12:00:00.000Z")).toBe("2026-07-15T18:00:00.000Z");
    expect(next("2026-07-15T19:00:00.000Z")).toBe("2026-07-16T05:00:00.000Z");
  });

  it("winter (CET): 07:00, 13:00, 20:00 Warsaw are 06:00, 12:00, 19:00 UTC", () => {
    expect(next("2026-01-15T03:00:00.000Z")).toBe("2026-01-15T06:00:00.000Z");
    expect(next("2026-01-15T07:00:00.000Z")).toBe("2026-01-15T12:00:00.000Z");
    expect(next("2026-01-15T13:00:00.000Z")).toBe("2026-01-15T19:00:00.000Z");
    expect(next("2026-01-15T20:00:00.000Z")).toBe("2026-01-16T06:00:00.000Z");
  });

  it("at an exact run instant, that run is not next; one ms before, it is", () => {
    expect(next("2026-07-15T11:00:00.000Z")).toBe("2026-07-15T18:00:00.000Z");
    expect(next("2026-07-15T10:59:59.999Z")).toBe("2026-07-15T11:00:00.000Z");
    expect(next("2026-07-15T11:00:00.001Z")).toBe("2026-07-15T18:00:00.000Z");
    expect(next("2026-01-15T06:00:00.000Z")).toBe("2026-01-15T12:00:00.000Z");
    expect(next("2026-01-15T19:00:00.000Z")).toBe("2026-01-16T06:00:00.000Z");
  });

  it("across Warsaw midnight, which is not UTC midnight", () => {
    // 23:59:59 and 00:00:00 Warsaw on 15/16 July (UTC 21:59:59 and 22:00:00 on the 15th).
    expect(next("2026-07-15T21:59:59.000Z")).toBe("2026-07-16T05:00:00.000Z");
    expect(next("2026-07-15T22:00:00.000Z")).toBe("2026-07-16T05:00:00.000Z");
  });

  it("across a year end", () => {
    expect(next("2026-12-31T19:00:00.000Z")).toBe("2027-01-01T06:00:00.000Z");
  });

  it("throws on an invalid date rather than inventing a time", () => {
    expect(() => nextSyncAfter(new Date("nope"))).toThrow();
  });
});

describe("nextSyncAfter: the two DST changes", () => {
  // Fall back: Sunday 2026-10-25, 03:00 CEST -> 02:00 CET at 01:00 UTC.
  it("autumn: 20:00 CEST on Saturday -> 07:00 CET on Sunday (06:00 UTC, 11 h of real time)", () => {
    expect(next("2026-10-24T18:00:00.000Z")).toBe("2026-10-25T06:00:00.000Z");
    expect(warsaw(new Date("2026-10-25T06:00:00.000Z"))).toBe("2026-10-25 07:00:00");
  });

  it("autumn: from inside the repeated 02:00–03:00 hour, both times through it", () => {
    expect(next("2026-10-25T00:30:00.000Z")).toBe("2026-10-25T06:00:00.000Z"); // 02:30 CEST
    expect(next("2026-10-25T01:30:00.000Z")).toBe("2026-10-25T06:00:00.000Z"); // 02:30 CET
  });

  it("autumn: 05:00 UTC on the change day is 06:00 Warsaw, not a run", () => {
    expect(next("2026-10-25T05:00:00.000Z")).toBe("2026-10-25T06:00:00.000Z");
    expect(next("2026-10-25T06:00:00.000Z")).toBe("2026-10-25T12:00:00.000Z");
    expect(next("2026-10-25T12:00:00.000Z")).toBe("2026-10-25T19:00:00.000Z");
  });

  // Spring forward: Sunday 2027-03-28, 02:00 CET -> 03:00 CEST at 01:00 UTC.
  it("spring: 20:00 CET on Saturday -> 07:00 CEST on Sunday (05:00 UTC, 9 h of real time)", () => {
    expect(next("2027-03-27T19:00:00.000Z")).toBe("2027-03-28T05:00:00.000Z");
    expect(warsaw(new Date("2027-03-28T05:00:00.000Z"))).toBe("2027-03-28 07:00:00");
  });

  it("spring: from either side of the skipped hour", () => {
    expect(next("2027-03-28T00:59:59.000Z")).toBe("2027-03-28T05:00:00.000Z"); // 01:59:59 CET
    expect(next("2027-03-28T01:00:00.000Z")).toBe("2027-03-28T05:00:00.000Z"); // 03:00 CEST
  });

  it("spring: 06:00 UTC on the change day is 08:00 Warsaw, past the 07:00 run", () => {
    expect(next("2027-03-28T05:00:00.000Z")).toBe("2027-03-28T11:00:00.000Z");
    expect(next("2027-03-28T06:00:00.000Z")).toBe("2027-03-28T11:00:00.000Z");
    expect(next("2027-03-28T11:00:00.000Z")).toBe("2027-03-28T18:00:00.000Z");
  });

  it("the last spring change before the app: 2026-03-29 behaves the same", () => {
    expect(next("2026-03-28T19:00:00.000Z")).toBe("2026-03-29T05:00:00.000Z");
  });
});

describe("nextSyncAfter: every 97 minutes over a full year", () => {
  it("is strictly later, lands on HH:00:00 Warsaw with HH in 7/13/20, and skips no run in between", () => {
    const start = Date.parse("2026-09-01T00:00:00.000Z");
    const end = Date.parse("2027-09-01T00:00:00.000Z");
    const HOUR = 3_600_000;
    const due = (ms: number) => {
      const wall = warsaw(new Date(ms));
      return /^\d{4}-\d{2}-\d{2} (07|13|20):00:00$/.test(wall);
    };
    for (let now = start; now < end; now += 97 * 60_000) {
      const at = nextSyncAfter(new Date(now)).getTime();
      expect(at).toBeGreaterThan(now);
      expect(due(at), `${new Date(now).toISOString()} -> ${new Date(at).toISOString()}`).toBe(true);
      // Warsaw is a whole-hour offset, so every run is a whole UTC hour: check each in between.
      for (let h = Math.floor(now / HOUR) * HOUR + HOUR; h < at; h += HOUR) {
        if (h > now) expect(due(h), `missed ${new Date(h).toISOString()}`).toBe(false);
      }
      expect(at - now).toBeLessThanOrEqual(12 * HOUR);
    }
  }, 60_000);
});

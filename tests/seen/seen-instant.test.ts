/**
 * Job 2 step 1.2: `inserted_at > baseline` (§6.2) on timestamps as Postgres and PostgREST return
 * them — microsecond precision, any offset. A strict > on the instant, not on the text and not on
 * a millisecond Date. Invented values only.
 */
import { describe, expect, it } from "vitest";

import { compareInstants, instantMicros } from "../../supabase/functions/_shared/seen/instant.ts";
import { isNewToMember, type SeenMember } from "../../supabase/functions/_shared/seen/rule.ts";

const ALICE = "00000000-0000-4000-8000-00000000000a";

function newAfter(baseline: string, insertedAt: string): boolean {
  const member: SeenMember = { userId: ALICE, state: { seenAt: baseline, baseline } };
  return isNewToMember({ id: "t", insertedAt, origin: "bank", createdBy: null }, member, new Set());
}

describe("microsecond-exact comparison", () => {
  const base = "2026-09-30T10:15:00.123456+00:00";

  it("one microsecond later is later", () => {
    expect(compareInstants("2026-09-30T10:15:00.123457+00:00", base)).toBe(1);
    expect(newAfter(base, "2026-09-30T10:15:00.123457+00:00")).toBe(true);
  });

  it("one microsecond earlier is earlier", () => {
    expect(compareInstants("2026-09-30T10:15:00.123455+00:00", base)).toBe(-1);
    expect(newAfter(base, "2026-09-30T10:15:00.123455+00:00")).toBe(false);
  });

  it("300 µs later, inside the same millisecond, is still later", () => {
    expect(newAfter("2026-09-30T10:15:00.123100+00:00", "2026-09-30T10:15:00.123400+00:00"))
      .toBe(true);
  });

  it("the same instant is equal, so not new", () => {
    expect(compareInstants(base, base)).toBe(0);
    expect(newAfter(base, base)).toBe(false);
  });

  it("a short fraction means tenths, not micros: .1 equals .100000 and is later than .099999", () => {
    expect(compareInstants("2026-09-30T10:15:00.1Z", "2026-09-30T10:15:00.100000Z")).toBe(0);
    expect(compareInstants("2026-09-30T10:15:00.1Z", "2026-09-30T10:15:00.099999Z")).toBe(1);
  });

  it("no fraction equals a zero fraction", () => {
    expect(compareInstants("2026-09-30T10:15:00Z", "2026-09-30T10:15:00.000000+00:00")).toBe(0);
  });

  it("carries across the second: .999999 is before the next whole second", () => {
    expect(compareInstants("2026-09-30T10:15:00.999999Z", "2026-09-30T10:15:01Z")).toBe(-1);
    expect(instantMicros("2026-09-30T10:15:01Z") - instantMicros("2026-09-30T10:15:00.999999Z"))
      .toBe(1n);
  });

  it("is exact against a known epoch value", () => {
    expect(instantMicros("1970-01-01T00:00:01.000001Z")).toBe(1_000_001n);
    expect(instantMicros("1970-01-01 01:00:00.5+01")).toBe(500_000n);
  });
});

describe("offsets: the instant, never the text", () => {
  it("the same instant under three spellings is equal", () => {
    const a = "2026-09-30T12:15:00.000001+02:00";
    const b = "2026-09-30 10:15:00.000001+00";
    const c = "2026-09-30T10:15:00.000001Z";
    expect(compareInstants(a, b)).toBe(0);
    expect(compareInstants(b, c)).toBe(0);
    expect(compareInstants("2026-09-30T12:15:00+0200", c.replace(".000001", ""))).toBe(0);
  });

  it("text order and time order disagree, and time order wins", () => {
    // As text "…11:00…+02:00" > "…10:00…Z"; as instants 09:00Z < 10:00Z.
    expect(newAfter("2026-09-30T10:00:00Z", "2026-09-30T11:00:00+02:00")).toBe(false);
    // And the reverse: textually earlier, actually later.
    expect(newAfter("2026-09-30T10:00:00+02:00", "2026-09-30T09:00:00Z")).toBe(true);
  });

  it("negative and half-hour offsets", () => {
    expect(compareInstants("2026-09-30T05:15:00-05:00", "2026-09-30T10:15:00Z")).toBe(0);
    expect(compareInstants("2026-09-30T15:45:00+05:30", "2026-09-30T10:15:00Z")).toBe(0);
  });

  it("crosses midnight and a year boundary via the offset", () => {
    expect(compareInstants("2027-01-01T00:30:00+01:00", "2026-12-31T23:30:00Z")).toBe(0);
  });
});

describe("garbage is refused, never quietly treated as new", () => {
  for (const bad of [
    "",
    "2026-09-30",
    "2026-09-30T10:15:00",
    "not a time",
    "2026-09-30T10:15:00.1234567Z",
    "2026-13-40T10:15:00Z",
  ]) {
    it(`rejects ${JSON.stringify(bad)}`, () => {
      expect(() => instantMicros(bad)).toThrow();
      let answer: boolean | "threw" = "threw";
      try {
        answer = newAfter("2026-09-30T10:00:00Z", bad);
      } catch {
        answer = "threw";
      }
      expect(answer).not.toBe(true);
    });
  }
});

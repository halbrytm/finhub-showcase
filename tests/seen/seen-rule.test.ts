/**
 * Job 2 step 1.2 (.ai/specs/2026-09-29-job2-stay-current.md): the "new to this member" rule.
 * Expectations come from §6.2 and AC1, AC5, AC6, not from the implementation:
 *   new to U  iff  inserted_at > baseline(U)
 *             and  no transaction_cleared row for (U, it)
 *             and  not a cash entry with created_by = U.
 * AC3 (the baseline moving at open_app()) is a database rule and is verified at step 1.1.
 * Every id and timestamp below is invented.
 */
import { describe, expect, it } from "vitest";

import {
  isNewToMember,
  newToMember,
  type SeenCandidate,
  type SeenMember,
} from "../../supabase/functions/_shared/seen/rule.ts";

const ALICE = "00000000-0000-4000-8000-00000000000a";
const BOB = "00000000-0000-4000-8000-00000000000b";

const BASELINE = "2026-09-30T10:15:00.123456+00:00";

function member(userId: string, baseline: string | null): SeenMember {
  return {
    userId,
    state: baseline === null ? null : { seenAt: "2026-09-30T18:00:00+00:00", baseline },
  };
}

function bankRow(id: string, insertedAt: string): SeenCandidate {
  return { id, insertedAt, origin: "bank", createdBy: null };
}

function cashRow(id: string, insertedAt: string, createdBy: string | null): SeenCandidate {
  return { id, insertedAt, origin: "manual", createdBy };
}

const none = new Set<string>();

describe("AC1: new exactly when §6.2's rule says so", () => {
  const alice = member(ALICE, BASELINE);

  it("a bank row inserted after the baseline, not cleared, is new", () => {
    expect(isNewToMember(bankRow("t1", "2026-09-30T11:00:00+00:00"), alice, none)).toBe(true);
  });

  it("a row inserted before the baseline is not new", () => {
    expect(isNewToMember(bankRow("t1", "2026-09-30T09:00:00+00:00"), alice, none)).toBe(false);
  });

  it("a row inserted at exactly the baseline is not new (the rule is a strict >)", () => {
    expect(isNewToMember(bankRow("t1", BASELINE), alice, none)).toBe(false);
  });

  it("a row the member has cleared is not new, even though it is after the baseline", () => {
    expect(isNewToMember(bankRow("t1", "2026-09-30T11:00:00+00:00"), alice, new Set(["t1"])))
      .toBe(false);
  });

  it("a cleared id for a different transaction does not hide this one", () => {
    expect(isNewToMember(bankRow("t1", "2026-09-30T11:00:00+00:00"), alice, new Set(["t2"])))
      .toBe(true);
  });

  it("a bank row is new even if it somehow carries the member as created_by: only a cash entry is exempt", () => {
    const row: SeenCandidate = {
      id: "t1",
      insertedAt: "2026-09-30T11:00:00+00:00",
      origin: "bank",
      createdBy: ALICE,
    };
    expect(isNewToMember(row, alice, none)).toBe(true);
  });

  it("independently of the other member: same row, two members, two answers from their own state", () => {
    const row = bankRow("t1", "2026-09-30T11:00:00+00:00");
    // Bob opened later: his baseline is past the row, and he cleared it besides.
    const bob = member(BOB, "2026-09-30T12:00:00+00:00");
    expect(isNewToMember(row, alice, none)).toBe(true);
    expect(isNewToMember(row, bob, new Set(["t1"]))).toBe(false);
    // Alice's answer does not move whatever Bob's state is.
    expect(isNewToMember(row, alice, none)).toBe(true);
    // And Bob clearing it does not clear it for Alice (her own cleared set is what she passes).
    expect(newToMember([row], alice, [])).toEqual([row]);
  });

  it("newToMember returns exactly the rows the rule admits, in the given order", () => {
    const rows = [
      bankRow("late", "2026-09-30T13:00:00+00:00"),
      bankRow("old", "2026-09-29T13:00:00+00:00"),
      bankRow("cleared", "2026-09-30T14:00:00+00:00"),
      cashRow("mine", "2026-09-30T15:00:00+00:00", ALICE),
      cashRow("bobs", "2026-09-30T16:00:00+00:00", BOB),
      bankRow("early", "2026-09-30T10:30:00+00:00"),
    ];
    const out = newToMember(rows, alice, ["cleared"]);
    expect(out.map((r) => r.id)).toEqual(["late", "bobs", "early"]);
  });

  it("newToMember accepts any iterable of cleared ids, including a Set and a generator", () => {
    const rows = [bankRow("a", "2026-09-30T13:00:00+00:00"), bankRow("b", "2026-09-30T13:00:00+00:00")];
    expect(newToMember(rows, alice, new Set(["a"])).map((r) => r.id)).toEqual(["b"]);
    function* ids() {
      yield "b";
    }
    expect(newToMember(rows, alice, ids()).map((r) => r.id)).toEqual(["a"]);
  });

  it("empty input gives empty output", () => {
    expect(newToMember([], alice, [])).toEqual([]);
  });

  it("a duplicated cleared id and duplicated rows do not change the answer", () => {
    const row = bankRow("a", "2026-09-30T13:00:00+00:00");
    expect(newToMember([row, row], alice, []).length).toBe(2);
    expect(newToMember([row, row], alice, ["a", "a"])).toEqual([]);
  });

  it("does not mutate its inputs", () => {
    const rows = Object.freeze([bankRow("a", "2026-09-30T13:00:00+00:00")]);
    const cleared = Object.freeze(["x"]);
    expect(() => newToMember(rows, alice, cleared)).not.toThrow();
  });
});

describe("AC5: a cash entry is new to the member who did not create it, and not to its creator", () => {
  const entry = cashRow("c1", "2026-09-30T11:00:00+00:00", ALICE);

  it("not new to its creator", () => {
    expect(isNewToMember(entry, member(ALICE, BASELINE), none)).toBe(false);
  });

  it("new to the other member", () => {
    expect(isNewToMember(entry, member(BOB, BASELINE), none)).toBe(true);
  });

  it("not new to its creator even with a baseline far in the past and nothing cleared", () => {
    expect(isNewToMember(entry, member(ALICE, "2000-01-01T00:00:00+00:00"), none)).toBe(false);
  });

  it("the other member still needs it after their baseline", () => {
    expect(isNewToMember(entry, member(BOB, "2026-09-30T12:00:00+00:00"), none)).toBe(false);
  });

  it("the other member stops seeing it once they cleared it", () => {
    expect(isNewToMember(entry, member(BOB, BASELINE), new Set(["c1"]))).toBe(false);
  });

  it("is per creator: Bob's own cash entry is new to Alice and not to Bob", () => {
    const bobs = cashRow("c2", "2026-09-30T11:00:00+00:00", BOB);
    expect(isNewToMember(bobs, member(ALICE, BASELINE), none)).toBe(true);
    expect(isNewToMember(bobs, member(BOB, BASELINE), none)).toBe(false);
  });
});

describe("AC6: no stored seen state means nothing is new", () => {
  const newcomer = member(BOB, null);

  it("not a recent bank row", () => {
    expect(isNewToMember(bankRow("t1", "2099-01-01T00:00:00+00:00"), newcomer, none)).toBe(false);
  });

  it("not a cash entry the other member made", () => {
    expect(isNewToMember(cashRow("c1", "2099-01-01T00:00:00+00:00", ALICE), newcomer, none))
      .toBe(false);
  });

  it("newToMember returns nothing", () => {
    const rows = [
      bankRow("a", "2026-09-30T13:00:00+00:00"),
      cashRow("b", "2026-09-30T13:00:00+00:00", ALICE),
    ];
    expect(newToMember(rows, newcomer, [])).toEqual([]);
  });
});

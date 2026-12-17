/** AC17c: the purchase's arrival, not the row's later update/booking or resolved date.
 * Expectations follow §5; no database or network; all values invented. */
import { describe, expect, it } from "vitest";
import { decideLargeSpend, decideNewRowsPerSync, type SyncRow } from "../../supabase/functions/_shared/notify/decide.ts";
import { memberFromEffectiveRow } from "../../supabase/functions/_shared/notify/settings.ts";
import { newSyncNotifyTrack, notifyAfterSync, spendRowFrom, trackUpsert, type InsertedRecord, type SyncNotifyPorts } from "../../supabase/functions/_shared/notify/fromSync.ts";
import type { DeliveryConfig } from "../../supabase/functions/_shared/notify/deliver.ts";

const NOW = new Date("2026-10-25T15:00:00Z");
const SINCE = "2026-10-25T10:00:00.123456Z";
const BEFORE = "2026-10-25T10:00:00.123455+00:00";
const AFTER = "2026-10-25T10:00:00.123457+00:00";
const effective = (since: unknown = SINCE, id = "a") => ({
  user_id: id, new_rows: true, broken: true, deadline: true, large_spend: true, month_ready: true,
  new_rows_mode: "per_sync", large_spend_threshold_minor: 100000, currency: "PLN", large_spend_since: since,
});
const member = (since: unknown = SINCE, id = "a") => memberFromEffectiveRow(effective(since, id));
const record = (id = "r"): InsertedRecord => ({
  id, inserted_at: AFTER, direction: "DBIT", amount_minor: 150000, currency: "PLN",
  transaction_date_resolved: "2026-10-25", merchant_display: "Sklep Wymyślony", description_raw: null,
  category_id: null, excluded_from_totals: false, counterparty_number: null,
  transaction_pair_members: [], transaction_split_parts: [],
});
const row = (arrival: string | null): SyncRow => ({ ...spendRowFrom(record(), new Map()), purchaseArrivedAt: arrival });
const decide = (arrival: string | null, since: unknown = SINCE) => decideLargeSpend({
  now: NOW, inserted: [row(arrival)], takeOvers: [], householdAccountNumbers: [], members: [member(since)],
});

describe("AC17c: arrival compared to each member's activation", () => {
  it("one microsecond before → none; equality and one microsecond after → (e)", () => {
    expect(decide(BEFORE)).toEqual([]);
    expect(decide(SINCE)).toHaveLength(1);
    expect(decide(AFTER)).toHaveLength(1);
    expect(decide("2026-10-25T12:00:00.123456+02:00")).toHaveLength(1);
  });
  it("the same purchase can be eligible for A but not B; unreadable B never blocks A", () => {
    const input = { now: NOW, inserted: [row(SINCE)], takeOvers: [], householdAccountNumbers: [] };
    expect(decideLargeSpend({ ...input, members: [member(BEFORE), member(AFTER, "b")] }).map((n) => n.userId)).toEqual(["a"]);
    expect(decideLargeSpend({ ...input, members: [member(BEFORE), member("unreadable", "b")] }).map((n) => n.userId)).toEqual(["a"]);
  });
  it.each([null, undefined, "", " ", "yesterday", "2026-10-25", 123, {}, "2026-99-99T00:00:00Z"])(
    "unknown/unreadable activation %j refuses only (e), not per-sync (a)", (since) => {
      const m = memberFromEffectiveRow({ ...effective(), large_spend_since: since });
      expect(m.largeSpendSince).toBeNull();
      expect(decideLargeSpend({ now: NOW, inserted: [row(AFTER)], takeOvers: [], householdAccountNumbers: [], members: [m] })).toEqual([]);
      expect(decideNewRowsPerSync({ now: NOW, runId: "run", inserted: [row(AFTER)], takeOvers: [], members: [m] })).toHaveLength(1);
    },
  );
  it.each([null, "", "not a timestamp"])("unknown arrival %j never falls back to a recent resolved date", (arrival) => {
    expect(decide(arrival)).toEqual([]);
  });
});

function ports(records: InsertedRecord[], since: unknown = SINCE) {
  const claimed: { kind: string; key: string }[] = [];
  const p: SyncNotifyPorts = {
    now: () => NOW, log: () => {}, notificationsEnabled: async () => true,
    deliveryConfig: async () => ({}) as DeliveryConfig,
    readMembers: async () => [member(since)], readTransactions: async () => records,
    readCategories: async () => [], readHouseholdAccountNumbers: async () => [],
    claimOccurrence: async ({ kind, occurrenceKey }) => { claimed.push({ kind, key: occurrenceKey }); return false; },
    listSubscriptions: async () => [], subscriptionExists: async () => true, post: async () => { throw new Error("no network allowed"); },
    deleteSubscription: async () => {}, stampSuccess: async () => {},
  };
  return { p, claimed };
}

async function run(records: InsertedRecord[], takeOvers: { holdId: string; bookedId: string }[] = []) {
  const { p, claimed } = ports(records);
  const track = newSyncNotifyTrack();
  trackUpsert(track, { upserted: records.map((r) => r.id), inserted: [] });
  track.takeOvers.push(...takeOvers);
  const result = await notifyAfterSync({ runId: "run", runAt: NOW, track }, p);
  expect(result.outcome).toBe("delivered");
  return claimed;
}

describe("AC17c: read-back purchases and fail-closed hold arrivals", () => {
  it("stored hold growing over threshold: before activation → nothing; after activation → (e)", async () => {
    expect(await run([{ ...record("hold"), inserted_at: BEFORE, hold_state: "pending" }])).toEqual([]);
    expect(await run([{ ...record("hold"), inserted_at: AFTER, hold_state: "pending" }])).toEqual([{ kind: "large_spend", key: "hold" }]);
  });
  it("booked row uses the old hold's arrival even if its own insert was after activation, in this run or an earlier one", async () => {
    for (const matches of [[], [{ holdId: "hold", bookedId: "booked" }]]) {
      expect(await run([{ ...record("booked"), taken_over_by: "hold", taken_over_inserted_at: BEFORE }], matches)).toEqual([]);
      expect(await run([{ ...record("booked"), taken_over_by: "hold", taken_over_inserted_at: AFTER }], matches)).toEqual([{ kind: "large_spend", key: "hold" }]);
    }
  });
  it("hold among the upserted rows supplies its arrival, not the booked row's", async () => {
    for (const arrival of [BEFORE, AFTER]) {
      const result = await run([
        { ...record("hold"), inserted_at: arrival, paired_with: "booked", hold_state: "paired" }, record("booked"),
      ], [{ holdId: "hold", bookedId: "booked" }]);
      expect(result).toEqual(arrival === BEFORE ? [] : [{ kind: "large_spend", key: "hold" }]);
    }
  });
  it("unread hold moment, including a known carry missing from read-back, must not fall back to booked arrival", async () => {
    for (const missing of [undefined, null, "bad"]) {
      expect(await run([{ ...record("booked"), taken_over_by: "hold", taken_over_inserted_at: missing }])).toEqual([]);
    }
    expect(await run([record("booked")], [{ holdId: "hold", bookedId: "booked" }])).toEqual([]);
  });
});

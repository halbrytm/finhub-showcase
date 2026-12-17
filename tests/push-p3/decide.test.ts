/**
 * #149 P3 verifier — the pure side of "the sync sends (a) per sync and (e)", written from the spec's
 * words (.ai/specs/2026-10-24-push-notifications.md §4.2, §6, AC9, AC10, AC15, AC15a, AC16, AC17a,
 * AC17b, AC18, AC20, AC21), not from the implementation. Names (functions, fields) are read from
 * `_shared/notify/{decide,fromSync}.ts`; expectations are the spec's.
 *
 * No database, no network: every value is invented.
 */
import { describe, expect, it } from "vitest";

import type { HoldMatch } from "../../supabase/functions/_shared/holds/match.ts";
import {
  decideLargeSpend,
  decideNewRowsDaily,
  decideNewRowsPerSync,
  type SyncRow,
} from "../../supabase/functions/_shared/notify/decide.ts";
import {
  newlyInsertedIds,
  newSyncNotifyTrack,
  notifyAfterSync,
  spendRowFrom,
  trackInserted,
  type InsertedRecord,
  type SyncNotifyPorts,
} from "../../supabase/functions/_shared/notify/fromSync.ts";
import type { DeliveryConfig } from "../../supabase/functions/_shared/notify/deliver.ts";
import type { Member, NotificationKind } from "../../supabase/functions/_shared/notify/settings.ts";

// ------------------------------------------------------------------------------------------------
// Fixtures
// ------------------------------------------------------------------------------------------------

const ALL_ON: Record<NotificationKind, boolean> = {
  new_rows: true,
  broken: true,
  deadline: true,
  large_spend: true,
  month_ready: true,
};

function member(
  userId: string,
  overrides: Partial<{ enabled: Partial<Record<NotificationKind, boolean>>; mode: "per_sync" | "daily"; threshold: number }> = {},
): Member {
  return {
    userId,
    largeSpendSince: "2026-01-01T00:00:00Z",
    settings: {
      enabled: { ...ALL_ON, ...(overrides.enabled ?? {}) },
      newRowsMode: overrides.mode ?? "per_sync",
      largeSpendThresholdMinor: overrides.threshold ?? 100_000,
    },
  };
}

let seq = 0;
function row(overrides: Partial<SyncRow> = {}): SyncRow {
  seq += 1;
  return {
    id: `row-${seq}`,
    direction: "DBIT",
    amountMinor: 8_640,
    currency: "PLN",
    merchant: `Sklep wymyślony ${seq}`,
    categoryId: "cat-food",
    categoryIsOwnTransfer: false,
    categoryOutsideTotals: false,
    excludedFromTotals: false,
    paired: false,
    counterpartyNumber: null,
    extraParts: [],
    transactionDateResolved: "2026-10-25",
    purchaseArrivedAt: "2026-10-25T10:00:00Z",
    ...overrides,
  };
}

// 2026-10-25 is the day Europe/Warsaw leaves CEST (02:00 UTC+2 → 01:00 UTC+1 at 01:00 UTC).
const RUN_EVENING = new Date("2026-10-25T22:59:59Z"); // Warsaw 2026-10-25 23:59:59 CET
const RUN_AFTER_MIDNIGHT = new Date("2026-10-25T23:00:00Z"); // Warsaw 2026-10-26 00:00:00 CET
const RUN_SUMMER_NIGHT = new Date("2026-07-01T22:30:00Z"); // Warsaw 2026-07-02 00:30 CEST

/** The list's money formatting separates thousands with a non-breaking space; compare as plain spaces. */
const spaces = (text: string) => text.replace(/\s/g, " ");

const A = "member-a";
const B = "member-b";

// ------------------------------------------------------------------------------------------------
// AC9 — (a) per sync names N, up to two merchants with amounts, and the uncategorised count
// ------------------------------------------------------------------------------------------------

describe("AC9: one (a) per per-sync member naming N, two merchants with amounts, the uncategorised count", () => {
  it("three rows → „3 nowe: X −86,40 zł, Y −250,00 zł i 1 więcej · 1 bez kategorii”, key = the run id", () => {
    const rows = [
      row({ merchant: "Biedronka", amountMinor: 8_640 }),
      row({ merchant: "Orlen", amountMinor: 25_000 }),
      row({ merchant: "Żabka", amountMinor: 1_299, categoryId: null }),
    ];
    const out = decideNewRowsPerSync({ runId: "run-1", now: RUN_EVENING, inserted: rows, takeOvers: [], members: [member(A), member(B)] });
    expect(out.map((n) => n.userId).sort()).toEqual([A, B]);
    for (const n of out) {
      expect(n.kind).toBe("new_rows");
      expect(n.occurrenceKey).toBe("run-1");
      expect(spaces(n.payload.body)).toBe("3 nowe: Biedronka −86,40 zł, Orlen −250,00 zł i 1 więcej · 1 bez kategorii");
      expect(n.payload.path).toBe("/"); // a new-rows push opens Home (owner 2026-11-19, #266)
      expect(n.payload.title).toBe("FinHub");
    }
  });

  it("one categorised credit → names it with a plus, no „bez kategorii”, opens Home", () => {
    const out = decideNewRowsPerSync({
      runId: "run-2",
      now: RUN_EVENING,
      inserted: [row({ merchant: "Wypłata wymyślona", direction: "CRDT", amountMinor: 500_000 })],
      takeOvers: [],
      members: [member(A)],
    });
    expect(out).toHaveLength(1);
    expect(spaces(out[0]!.payload.body)).toMatch(/^1 nowa: Wypłata wymyślona \+?5 000,00 zł$/);
    expect(out[0]!.payload.body).not.toContain("bez kategorii");
    expect(out[0]!.payload.path).toBe("/");
  });

  it("N = 0 → nothing at all", () => {
    expect(decideNewRowsPerSync({ runId: "r", now: RUN_EVENING, inserted: [], takeOvers: [], members: [member(A)] })).toEqual([]);
  });

  it("a member in daily mode gets no per-sync (a); the daily digest is not sent by the sync's decision", () => {
    const out = decideNewRowsPerSync({
      runId: "r",
      now: RUN_EVENING,
      inserted: [row()],
      takeOvers: [],
      members: [member(A, { mode: "daily" }), member(B)],
    });
    expect(out.map((n) => n.userId)).toEqual([B]);
  });
});

// ------------------------------------------------------------------------------------------------
// AC10 — a booked row the same run paired to an existing hold is not new
// ------------------------------------------------------------------------------------------------

describe("AC10: take-overs are not new", () => {
  it("a run whose only new row took over a hold sends no (a)", () => {
    const booked = row();
    const takeOvers: HoldMatch[] = [{ holdId: "hold-earlier-run", bookedId: booked.id }];
    expect(decideNewRowsPerSync({ runId: "r", now: RUN_EVENING, inserted: [booked], takeOvers, members: [member(A)] })).toEqual([]);
  });

  it("two new rows, one a take-over → „1 nowa”, naming only the other", () => {
    const booked = row({ merchant: "Przejęta" });
    const fresh = row({ merchant: "Świeża" });
    const out = decideNewRowsPerSync({
      runId: "r",
      now: RUN_EVENING,
      inserted: [booked, fresh],
      takeOvers: [{ holdId: "h", bookedId: booked.id }],
      members: [member(A)],
    });
    expect(out).toHaveLength(1);
    expect(out[0]!.payload.body).toMatch(/^1 nowa: Świeża /);
    expect(out[0]!.payload.body).not.toContain("Przejęta");
  });

  it("a take-over whose booked row this run did not insert counts nobody else out", () => {
    const fresh = row();
    const out = decideNewRowsPerSync({
      runId: "r",
      now: RUN_EVENING,
      inserted: [fresh],
      takeOvers: [{ holdId: "h", bookedId: "booked-by-an-earlier-run" }],
      members: [member(A)],
    });
    expect(out[0]!.payload.body).toMatch(/^1 nowa/);
  });
});

// ------------------------------------------------------------------------------------------------
// AC17b — „bez kategorii” by the Transakcje filter's rule
// ------------------------------------------------------------------------------------------------

describe("AC17b: the uncategorised count is the Transakcje „bez kategorii” filter's", () => {
  it("a paired or excluded row without a category is not counted; a plain one is", () => {
    const rows = [
      row({ categoryId: null }),
      row({ categoryId: null, paired: true }),
      row({ categoryId: null, excludedFromTotals: true }),
      row({ categoryId: "cat" }),
    ];
    const out = decideNewRowsPerSync({ runId: "r", now: RUN_EVENING, inserted: rows, takeOvers: [], members: [member(A)] });
    expect(out[0]!.payload.body).toMatch(/^4 nowe: .* i 2 więcej · 1 bez kategorii$/);
  });

  it("when every row without a category is paired, the body has no count and the tap opens Home", () => {
    const out = decideNewRowsPerSync({
      runId: "r",
      now: RUN_EVENING,
      inserted: [row({ categoryId: null, paired: true })],
      takeOvers: [],
      members: [member(A)],
    });
    expect(out[0]!.payload.body).not.toContain("bez kategorii");
    expect(out[0]!.payload.path).toBe("/");
  });

  it("the daily digest counts by the same rule", () => {
    const now = new Date("2026-10-25T19:30:00Z"); // Warsaw 20:30
    const insertedAt = "2026-10-25T18:00:00.000000+00:00";
    // #181 re-expression: AC17a now bounds the digest too; the run's own day is inside the bound.
    const transactionDateResolved = "2026-10-25";
    const out = decideNewRowsDaily({
      now,
      rows: [
        { id: "d1", categoryId: null, insertedAt, transactionDateResolved },
        { id: "d2", categoryId: null, paired: true, insertedAt, transactionDateResolved },
        { id: "d3", categoryId: null, excludedFromTotals: true, insertedAt, transactionDateResolved },
      ],
      takeOvers: [],
      members: [member(A, { mode: "daily" })],
    });
    expect(out).toHaveLength(1);
    expect(out[0]!.payload.body).toBe("Dziś 3 nowe transakcje · 1 bez kategorii");
  });
  // The digest's reader (notify-checks) is exercised end to end in sync.test.ts.
});

// ------------------------------------------------------------------------------------------------
// AC17a — more than 7 days before the run → neither (a) nor (e); Warsaw dates
// ------------------------------------------------------------------------------------------------

describe("AC17a: rows dated more than 7 days before the run count for neither (a) nor (e)", () => {
  const big = 150_000;

  function both(now: Date, dates: string[]) {
    const rows = dates.map((d) => row({ transactionDateResolved: d, amountMinor: big, merchant: `M ${d}` }));
    const a = decideNewRowsPerSync({ runId: "r", now, inserted: rows, takeOvers: [], members: [member(A)] });
    const e = decideLargeSpend({ now, inserted: rows, takeOvers: [], householdAccountNumbers: [], members: [member(A)] });
    return { a, e, rows };
  }

  it("Warsaw 2026-10-25 23:59:59: the 18th (7 days) counts, the 17th (8 days) does not", () => {
    const { a, e, rows } = both(RUN_EVENING, ["2026-10-18", "2026-10-17"]);
    expect(a).toHaveLength(1);
    expect(a[0]!.payload.body).toMatch(/^1 nowa: M 2026-10-18 /);
    expect(e.map((n) => n.occurrenceKey)).toEqual([rows[0]!.id]);
  });

  it("one second later it is the 26th in Warsaw (still the 25th in UTC): the 18th no longer counts", () => {
    const { a, e } = both(RUN_AFTER_MIDNIGHT, ["2026-10-19", "2026-10-18"]);
    expect(a[0]!.payload.body).toMatch(/^1 nowa: M 2026-10-19 /);
    expect(e).toHaveLength(1);
    expect(e[0]!.payload.body).not.toContain("2026-10-18");
  });

  it("summer time: 00:30 CEST on 2 July is the 2nd in Warsaw (the 1st in UTC); 25 June counts, 24 June does not", () => {
    const { a, e } = both(RUN_SUMMER_NIGHT, ["2026-06-25", "2026-06-24"]);
    expect(a[0]!.payload.body).toMatch(/^1 nowa: M 2026-06-25 /);
    expect(e).toHaveLength(1);
  });

  it("across a year end: run on 3 Jan 2027 → 27 Dec counts, 26 Dec does not", () => {
    const { a } = both(new Date("2027-01-03T10:00:00Z"), ["2026-12-27", "2026-12-26"]);
    expect(a[0]!.payload.body).toMatch(/^1 nowa: M 2026-12-27 /);
  });

  it("a row dated today and one dated in the future (a bank's booking date ahead) still count", () => {
    const { a } = both(RUN_EVENING, ["2026-10-25", "2026-10-27"]);
    expect(a[0]!.payload.body).toMatch(/^2 nowe/);
  });

  it("a first sync with two years of history and two rows this week says „2 nowe”, (e) only for this week", () => {
    const old = Array.from({ length: 300 }, (_, i) =>
      row({ transactionDateResolved: `2025-${String((i % 12) + 1).padStart(2, "0")}-15`, amountMinor: big }),
    );
    const recent = [row({ transactionDateResolved: "2026-10-24", amountMinor: big }), row({ transactionDateResolved: "2026-10-20", amountMinor: 100 })];
    const inserted = [...old, ...recent];
    const a = decideNewRowsPerSync({ runId: "r", now: RUN_EVENING, inserted, takeOvers: [], members: [member(A)] });
    expect(a).toHaveLength(1);
    expect(a[0]!.payload.body).toMatch(/^2 nowe: /);
    const e = decideLargeSpend({ now: RUN_EVENING, inserted, takeOvers: [], householdAccountNumbers: [], members: [member(A)] });
    expect(e.map((n) => n.occurrenceKey)).toEqual([recent[0]!.id]);
  });

  it("only old rows → nothing at all", () => {
    const { a, e } = both(RUN_EVENING, ["2026-10-01", "2025-10-25"]);
    expect(a).toEqual([]);
    expect(e).toEqual([]);
  });
});

// ------------------------------------------------------------------------------------------------
// AC15, AC15a — (e) once per purchase
// ------------------------------------------------------------------------------------------------

describe("AC15: a purchase that first reaches a member's threshold sends that member (e) with amount and merchant", () => {
  it("≥ threshold („reaches”) sends; one grosz under does not; each member by their own threshold", () => {
    const at = row({ amountMinor: 100_000, merchant: "IKEA" });
    const under = row({ amountMinor: 99_999 });
    const out = decideLargeSpend({
      now: RUN_EVENING,
      inserted: [at, under],
      takeOvers: [],
      householdAccountNumbers: [],
      members: [member(A), member(B, { threshold: 200_000 })],
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ userId: A, kind: "large_spend", occurrenceKey: at.id });
    expect(spaces(out[0]!.payload.body)).toBe("Duży wydatek: −1 000,00 zł · IKEA");
    expect(out[0]!.payload.path).toBe(`/transakcje/${at.id}`);
  });

  it("a credit of any size is not a spend", () => {
    const out = decideLargeSpend({
      now: RUN_EVENING,
      inserted: [row({ direction: "CRDT", amountMinor: 9_000_000 })],
      takeOvers: [],
      householdAccountNumbers: [],
      members: [member(A)],
    });
    expect(out).toEqual([]);
  });

  it("a hold that sends is keyed by its own id; its booked row later is keyed by the same hold id (AC15a)", () => {
    const hold = row({ id: "hold-1", amountMinor: 150_000 });
    const first = decideLargeSpend({ now: RUN_EVENING, inserted: [hold], takeOvers: [], householdAccountNumbers: [], members: [member(A)] });
    const booked = row({ id: "booked-1", amountMinor: 150_000 });
    const second = decideLargeSpend({
      now: RUN_EVENING,
      inserted: [booked],
      takeOvers: [{ holdId: "hold-1", bookedId: "booked-1" }],
      householdAccountNumbers: [],
      members: [member(A)],
    });
    expect(first.map((n) => n.occurrenceKey)).toEqual(["hold-1"]);
    expect(second.map((n) => n.occurrenceKey)).toEqual(["hold-1"]);
  });

  it("hold and its booked row inserted by one run and paired in it → one (e) per member, keyed by the hold, opening the booked row", () => {
    const hold = row({ id: "hold-2", amountMinor: 150_000, merchant: "Blokada" });
    const booked = row({ id: "booked-2", amountMinor: 150_000, merchant: "Zaksięgowana" });
    const out = decideLargeSpend({
      now: RUN_EVENING,
      inserted: [hold, booked],
      takeOvers: [{ holdId: "hold-2", bookedId: "booked-2" }],
      householdAccountNumbers: [],
      members: [member(A), member(B)],
    });
    expect(out).toHaveLength(2);
    expect(new Set(out.map((n) => n.occurrenceKey))).toEqual(new Set(["hold-2"]));
    expect(out.every((n) => n.payload.path === "/transakcje/booked-2")).toBe(true);
  });

  it("a non-PLN row never compares with the zł threshold", () => {
    const out = decideLargeSpend({
      now: RUN_EVENING,
      inserted: [row({ currency: "EUR", amountMinor: 900_000 })],
      takeOvers: [],
      householdAccountNumbers: [],
      members: [member(A)],
    });
    expect(out).toEqual([]);
  });
});

// ------------------------------------------------------------------------------------------------
// AC16 — exclusions
// ------------------------------------------------------------------------------------------------

describe("AC16: no (e) for isOutsideTotals, a category outside totals, or a household number", () => {
  const big = 500_000;
  const decide = (r: SyncRow, numbers: string[] = []) =>
    decideLargeSpend({ now: RUN_EVENING, inserted: [r], takeOvers: [], householdAccountNumbers: numbers, members: [member(A)] });

  it("own-transfer category, „Ignoruj w rozliczeniach”, one side of a pair → none", () => {
    expect(decide(row({ amountMinor: big, categoryIsOwnTransfer: true }))).toEqual([]);
    expect(decide(row({ amountMinor: big, excludedFromTotals: true }))).toEqual([]);
    expect(decide(row({ amountMinor: big, paired: true }))).toEqual([]);
  });

  it("a category that counts in no total („Wypłata gotówki”) → none", () => {
    expect(decide(row({ amountMinor: big, categoryOutsideTotals: true }))).toEqual([]);
  });

  it("a household account's number as counterparty, in another spelling (spaces, no PL) → none", () => {
    const own = "PL61109010140000071219812874";
    expect(decide(row({ amountMinor: big, counterpartyNumber: own }), ["61 1090 1014 0000 0712 1981 2874"])).toEqual([]);
    // A different number still sends.
    expect(decide(row({ amountMinor: big, counterpartyNumber: "PL27114020040000300201355387" }), [own])).toHaveLength(1);
  });

  it("a split row is judged by the parts that count: a cash part never lifts it over, a food part can", () => {
    const parts = (outside: boolean) => [{ categoryId: "cat-cash", amountMinor: 90_000, ...(outside ? { categoryOutsideTotals: true } : {}) }];
    // 1 200 zł, 900 zł of it cash outside totals → 300 zł counts → under 1 000 zł.
    expect(decide(row({ amountMinor: 120_000, categoryId: "cat-food", extraParts: parts(true) }))).toEqual([]);
    // Same split, the 900 zł part counts → 1 200 zł counts → sends, naming the whole amount.
    const sent = decide(row({ amountMinor: 120_000, categoryId: "cat-food", extraParts: parts(false) }));
    expect(sent).toHaveLength(1);
    expect(spaces(sent[0]!.payload.body)).toContain("−1 200,00 zł");
    // Remainder outside totals, the extra food part over the threshold on its own → sends.
    expect(
      decide(row({ amountMinor: 250_000, categoryId: "cat-cash", categoryOutsideTotals: true, extraParts: [{ categoryId: "cat-food", amountMinor: 110_000 }] })),
    ).toHaveLength(1);
  });

  it("spendRowFrom carries each part's own outside-totals flag from categories", () => {
    const categories = new Map([
      ["cat-food", { id: "cat-food", is_own_transfer: false, counts_in_totals: true }],
      ["cat-cash", { id: "cat-cash", is_own_transfer: false, counts_in_totals: false }],
    ]);
    const record: InsertedRecord = {
      id: "t",
      inserted_at: "2026-10-25T10:00:00Z",
      direction: "DBIT",
      amount_minor: "120000",
      currency: "PLN",
      transaction_date_resolved: "2026-10-25",
      merchant_display: "  ",
      description_raw: " OPIS WYMYŚLONY ",
      category_id: "cat-food",
      excluded_from_totals: false,
      counterparty_number: null,
      transaction_pair_members: [],
      transaction_split_parts: [{ category_id: "cat-cash", amount_minor: 90_000 }],
    };
    const r = spendRowFrom(record, categories);
    expect(r.merchant).toBe("OPIS WYMYŚLONY");
    expect(r.amountMinor).toBe(120_000);
    expect(r.paired).toBe(false);
    expect(r.extraParts).toEqual([{ categoryId: "cat-cash", amountMinor: 90_000, categoryOutsideTotals: true }]);
    expect(spendRowFrom({ ...record, transaction_pair_members: { pair_id: "p" } }, categories).paired).toBe(true);
    expect(spendRowFrom({ ...record, transaction_pair_members: null }, categories).paired).toBe(false);
    expect(r.categoryOutsideTotals).toBe(false);
    expect(r.categoryIsOwnTransfer).toBe(false);
  });

  it("spendRowFrom carries the row's own category flags: a cash row and an own-transfer row are excluded from (e)", () => {
    const categories = new Map([
      ["cat-cash", { id: "cat-cash", is_own_transfer: false, counts_in_totals: false }],
      ["cat-own", { id: "cat-own", is_own_transfer: true, counts_in_totals: true }],
    ]);
    const base: InsertedRecord = {
      id: "t",
      inserted_at: "2026-10-25T10:00:00Z",
      direction: "DBIT",
      amount_minor: 500_000,
      currency: "PLN",
      transaction_date_resolved: "2026-10-25",
      merchant_display: "Bankomat",
      description_raw: null,
      category_id: "cat-cash",
      excluded_from_totals: false,
      counterparty_number: null,
      transaction_pair_members: [],
      transaction_split_parts: [],
    };
    const cashRow = spendRowFrom(base, categories);
    const ownRow = spendRowFrom({ ...base, id: "u", category_id: "cat-own" }, categories);
    expect(cashRow.categoryOutsideTotals).toBe(true);
    expect(ownRow.categoryIsOwnTransfer).toBe(true);
    expect(
      decideLargeSpend({ now: RUN_EVENING, inserted: [cashRow, ownRow], takeOvers: [], householdAccountNumbers: [], members: [member(A)] }),
    ).toEqual([]);
  });
});

// ------------------------------------------------------------------------------------------------
// AC18 — a kind switched off is never sent
// ------------------------------------------------------------------------------------------------

describe("AC18: no kind a member has switched off", () => {
  it("(a) off → no (a) for that member; (e) off → no (e) for that member", () => {
    const rows = [row({ amountMinor: 200_000 })];
    const members = [member(A, { enabled: { new_rows: false } }), member(B, { enabled: { large_spend: false } })];
    const a = decideNewRowsPerSync({ runId: "r", now: RUN_EVENING, inserted: rows, takeOvers: [], members });
    const e = decideLargeSpend({ now: RUN_EVENING, inserted: rows, takeOvers: [], householdAccountNumbers: [], members });
    expect(a.map((n) => n.userId)).toEqual([B]);
    expect(e.map((n) => n.userId)).toEqual([A]);
  });
});

// ------------------------------------------------------------------------------------------------
// "Inserted by this run": inserted_at ≥ the page's raw_payloads.fetched_at
// ------------------------------------------------------------------------------------------------

describe("newlyInsertedIds: a re-delivered row is not inserted", () => {
  const fetched = "2026-10-25T10:00:00.123456+00:00";
  it("inserted after the page was stored → inserted; before (re-delivered) → not; same instant → inserted", () => {
    const answer = [
      { id: "new", entry_reference: "r-new", inserted_at: "2026-10-25T10:00:00.200000+00:00" },
      { id: "old", entry_reference: "r-old", inserted_at: "2026-10-20T08:00:00+00:00" },
      { id: "same", entry_reference: "r-same", inserted_at: fetched },
    ];
    expect(newlyInsertedIds(["r-new", "r-old", "r-same"], answer, fetched)).toEqual(["new", "same"]);
  });

  it("a microsecond earlier, within the same millisecond, is not inserted", () => {
    const answer = [{ id: "x", entry_reference: "r", inserted_at: "2026-10-25T10:00:00.123455+00:00" }];
    expect(newlyInsertedIds(["r"], answer, fetched)).toEqual([]);
  });

  it("Z and +00:00 compare as the same clock", () => {
    const answer = [{ id: "x", entry_reference: "r", inserted_at: "2026-10-25T10:00:00.5Z" }];
    expect(newlyInsertedIds(["r"], answer, fetched)).toEqual(["x"]);
  });

  it("an answer that does not name every row sent → null (and the run's tracking turns incomplete)", () => {
    expect(newlyInsertedIds(["a", "b"], [{ id: "x", entry_reference: "a", inserted_at: fetched }], fetched)).toBeNull();
    expect(newlyInsertedIds(["a"], null, fetched)).toBeNull();
    expect(newlyInsertedIds(["a"], [{ id: "x", entry_reference: "a", inserted_at: "yesterday" }], fetched)).toBeNull();
    const track = newSyncNotifyTrack();
    trackInserted(track, ["x"]);
    trackInserted(track, null);
    expect(track.complete).toBe(false);
  });

  it("the same id from two pages is tracked once, in first-seen order", () => {
    const track = newSyncNotifyTrack();
    trackInserted(track, ["a", "b"]);
    trackInserted(track, ["b", "c"]);
    expect(track.insertedIds).toEqual(["a", "b", "c"]);
  });
});

// ------------------------------------------------------------------------------------------------
// AC20, AC21 — the step never throws and reads nothing when switched off
// ------------------------------------------------------------------------------------------------

function fakePorts(overrides: Partial<SyncNotifyPorts> = {}) {
  const calls: string[] = [];
  const log: string[] = [];
  const config = { vapid: {}, subject: "mailto:x@example.invalid", extraOrigins: [] } as unknown as DeliveryConfig;
  const base: SyncNotifyPorts = {
    now: () => RUN_EVENING,
    log: (event) => void log.push(event),
    deliveryConfig: async () => (calls.push("deliveryConfig"), config),
    notificationsEnabled: async () => (calls.push("notificationsEnabled"), true),
    readMembers: async () => (calls.push("readMembers"), [member(A)]),
    readTransactions: async () => (calls.push("readTransactions"), []),
    readCategories: async () => (calls.push("readCategories"), []),
    readHouseholdAccountNumbers: async () => (calls.push("readHouseholdAccountNumbers"), []),
    claimOccurrence: async () => (calls.push("claimOccurrence"), true),
    listSubscriptions: async () => (calls.push("listSubscriptions"), []),
    subscriptionExists: async () => true,
    post: async () => 201,
    deleteSubscription: async () => {},
    stampSuccess: async () => {},
  };
  return { ports: { ...base, ...overrides }, calls, log };
}

const record = (id: string, amount = 8_640): InsertedRecord => ({
  id,
  inserted_at: "2026-10-25T10:00:00Z",
  direction: "DBIT",
  amount_minor: amount,
  currency: "PLN",
  transaction_date_resolved: "2026-10-25",
  merchant_display: "Sklep",
  description_raw: null,
  category_id: null,
  excluded_from_totals: false,
  counterparty_number: null,
  transaction_pair_members: [],
  transaction_split_parts: [],
});

describe("AC21: switched off globally → nothing read, nothing claimed", () => {
  it("only the switch is read", async () => {
    const track = newSyncNotifyTrack();
    trackInserted(track, ["t1"]);
    const { ports, calls } = fakePorts({ notificationsEnabled: async () => (calls.push("notificationsEnabled"), false) });
    const out = await notifyAfterSync({ runId: "r", runAt: RUN_EVENING, track }, ports);
    expect(out).toEqual({ outcome: "switched_off" });
    expect(calls).toEqual(["notificationsEnabled"]);
  });

  it("a run that inserted nothing (e.g. skipped by the access budget) reads nothing at all", async () => {
    const { ports, calls } = fakePorts();
    expect(await notifyAfterSync({ runId: "r", runAt: RUN_EVENING, track: newSyncNotifyTrack() }, ports)).toEqual({
      outcome: "nothing_inserted",
    });
    expect(calls).toEqual([]);
  });
});

describe("AC20: no failure inside the step escapes it", () => {
  const tracked = () => {
    const t = newSyncNotifyTrack();
    trackInserted(t, ["t1"]);
    return t;
  };

  it("a refused read → failed, nothing claimed, no throw", async () => {
    const { ports, calls } = fakePorts({
      readMembers: async () => {
        throw new Error("permission denied");
      },
    });
    const out = await notifyAfterSync({ runId: "r", runAt: RUN_EVENING, track: tracked() }, ports);
    expect(out).toEqual({ outcome: "failed", stage: "read" });
    expect(calls).not.toContain("claimOccurrence");
  });

  it("the switch read refused → failed, nothing more", async () => {
    const { ports, calls } = fakePorts({
      notificationsEnabled: async () => {
        throw new Error("x");
      },
    });
    expect((await notifyAfterSync({ runId: "r", runAt: RUN_EVENING, track: tracked() }, ports)).outcome).toBe("failed");
    expect(calls).toEqual([]);
  });

  it("a malformed row from the read (negative amount) → failed, no throw", async () => {
    const { ports } = fakePorts({ readTransactions: async () => [record("t1", -5 as unknown as number)] });
    expect(await notifyAfterSync({ runId: "r", runAt: RUN_EVENING, track: tracked() }, ports)).toEqual({ outcome: "failed", stage: "read" });
  });

  it("a claim that throws and a log port that throws never reach the caller", async () => {
    const { ports } = fakePorts({
      readTransactions: async () => [record("t1")],
      claimOccurrence: async () => {
        throw new Error("db down");
      },
      log: () => {
        throw new Error("log down");
      },
    });
    await expect(notifyAfterSync({ runId: "r", runAt: RUN_EVENING, track: tracked() }, ports)).resolves.toBeDefined();
  });

  it("a decision that throws (a split the database could not hold) → failed at „decide”, nothing claimed, no throw", async () => {
    const { ports, calls } = fakePorts({
      readCategories: async () => [{ id: "cat-food", is_own_transfer: false, counts_in_totals: true }],
      readTransactions: async () => [
        { ...record("t1", 10_000), category_id: "cat-food", transaction_split_parts: [{ category_id: "cat-x", amount_minor: 20_000 }] },
      ],
    });
    expect(await notifyAfterSync({ runId: "r", runAt: RUN_EVENING, track: tracked() }, ports)).toEqual({ outcome: "failed", stage: "decide" });
    expect(calls).not.toContain("claimOccurrence");
  });

  it("a missing VAPID configuration → misconfigured, nothing read or claimed", async () => {
    const { ports, calls } = fakePorts({
      deliveryConfig: async () => {
        throw new Error("VAPID_PRIVATE_JWK is not set");
      },
    });
    expect(await notifyAfterSync({ runId: "r", runAt: RUN_EVENING, track: tracked() }, ports)).toEqual({ outcome: "misconfigured" });
    expect(calls).toEqual(["notificationsEnabled"]);
  });

  it("an incomplete track (rows not told apart) sends and reads nothing", async () => {
    const t = tracked();
    t.complete = false;
    const { ports, calls } = fakePorts();
    expect(await notifyAfterSync({ runId: "r", runAt: RUN_EVENING, track: t }, ports)).toEqual({ outcome: "untracked" });
    expect(calls).toEqual([]);
  });
});

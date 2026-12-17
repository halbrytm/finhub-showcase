/**
 * #152 Savings S1 verifier: the pure numbers (.ai/specs/2026-10-24-savings-detail.md §4.1, AC2–AC8,
 * AC15). Every expected figure below was derived by hand from §4.1's words on the invented fixtures
 * written here (the running balances are worked out in the comments), never from the implementation.
 * All values are invented. No database.
 */
import { describe, expect, it } from "vitest";
import {
  buildSavings,
  interestCategoryIds,
  savingsMonths,
  savingsRowsFrom,
  type PositionSeries,
  type SavingsView,
} from "../../supabase/functions/_shared/savings/series.ts";
import { SAVINGS_PALETTE, savingsPositions } from "../../supabase/functions/_shared/savings/positions.ts";
import type {
  ManualItemInput,
  SavingsInput,
  StatementAccountInput,
  StatementRowInput,
  UploadInput,
} from "../../supabase/functions/_shared/savings/types.ts";

// Today is the Sunday the clocks go back (Warsaw), the current month is October 2026.
const TODAY = "2026-10-25";
const MONTHS = [
  "2025-11", "2025-12", "2026-01", "2026-02", "2026-03", "2026-04",
  "2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10",
];
const INTEREST = "cat-interest";
const OTHER = "cat-other";
const IDS = new Set([INTEREST]);

function input(manualItems: ManualItemInput[], statementAccounts: StatementAccountInput[] = []): SavingsInput {
  return { today: TODAY, months: MONTHS, rowsFrom: "2025-01-01", manualItems, statementAccounts, interestCategoryIds: IDS };
}

function item(over: Partial<ManualItemInput> & Pick<ManualItemInput, "id">): ManualItemInput {
  return { name: over.id, itemGroup: "oszczednosci", position: 1, createdAt: "2025-01-01T00:00:00Z", archivedAt: null, entries: [], ...over };
}

let rowSeq = 0;
function row(bookingDate: string, direction: "CRDT" | "DBIT", amountMinor: number, extra: Partial<StatementRowInput> = {}): StatementRowInput {
  rowSeq += 1;
  return { id: `r${rowSeq}`, bookingDate, direction, amountMinor, currency: "PLN", categoryId: null, paired: false, extraParts: [], ...extra };
}

function upload(id: string, balanceAsOf: string, balanceMinor: number, uploadedAt = `${balanceAsOf}T18:00:00Z`): UploadInput {
  return { id, balanceAsOf, balanceMinor, uploadedAt };
}

function series(view: SavingsView, id: string): PositionSeries {
  const found = view.positions.find((p) => p.position.id === id);
  if (!found) throw new Error(`no position ${id}`);
  return found;
}

/** Balance per month as a number, `"nd"` for no data, `"om"` for omitted, `null` for none. */
function balances(s: PositionSeries): (number | "nd" | "om" | null)[] {
  return s.months.map((m) => {
    if (m.balance === null) return null;
    if (m.balance.state === "value") return m.balance.balanceMinor;
    return m.balance.state === "no-data" ? "nd" : "om";
  });
}
const changes = (s: PositionSeries) => s.months.map((m) => m.changeMinor);

describe("months and the rows window", () => {
  it("the chart's months are the last 12 up to today's month, oldest first; rows from 1 January of the oldest month's year", () => {
    expect(savingsMonths(TODAY)).toEqual(MONTHS);
    expect(savingsRowsFrom(MONTHS)).toBe("2025-01-01");
  });
});

// ---------------------------------------------------------------------------
// Manual positions: AC3, AC5, AC7, AC8
// ---------------------------------------------------------------------------

// A: entries before the window, two in December (the later wins), one on a month's last day, one in
// the current month before today and one after today (not yet a balance today).
const A = item({
  id: "A", position: 1, createdAt: "2025-01-10T09:00:00Z",
  entries: [
    { asOf: "2026-10-26", amountMinor: 999 },
    { asOf: "2025-12-28", amountMinor: 125000 },
    { asOf: "2025-10-15", amountMinor: 100000 },
    { asOf: "2026-03-31", amountMinor: 130000 },
    { asOf: "2025-12-03", amountMinor: 120000 },
    { asOf: "2026-10-20", amountMinor: 140000 },
  ],
});
// B: first entry in February 2026: no data before it, no change in its first month.
const B = item({ id: "B", position: 2, createdAt: "2026-02-01T09:00:00Z", entries: [{ asOf: "2026-02-10", amountMinor: 50000 }] });
// C: archived 2026-06-30 22:30 UTC = 2026-07-01 00:30 in Warsaw → archive month JULY. Entries dated
// in July and after are ignored.
const C = item({
  id: "C", position: 3, createdAt: "2025-02-01T09:00:00Z", archivedAt: "2026-06-30 22:30:00+00",
  entries: [
    { asOf: "2025-09-01", amountMinor: 70000 },
    { asOf: "2026-05-05", amountMinor: 80000 },
    { asOf: "2026-07-01", amountMinor: 90000 },
    { asOf: "2026-08-01", amountMinor: 1 },
  ],
});
// D: not a savings item.
const D = item({ id: "D", itemGroup: "konta", position: 4, entries: [{ asOf: "2025-11-01", amountMinor: 5 }] });
// E: archived in the current month (Warsaw October), last balance in September.
const E = item({ id: "E", position: 5, createdAt: "2026-09-01T09:00:00Z", archivedAt: "2026-10-05T10:00:00.123456+00:00", entries: [{ asOf: "2026-09-15", amountMinor: 30000 }] });

describe("AC3/AC5/AC7: manual month-end balances and changes", () => {
  const view = buildSavings(input([A, B, C, D, E]));

  it("AC3: the latest entry on or before the month end; several in a month → the latest; none → carry; the current month ends today", () => {
    expect(balances(series(view, "A"))).toEqual([
      100000, 125000, 125000, 125000, 130000, 130000, 130000, 130000, 130000, 130000, 130000, 140000,
    ]);
  });

  it("AC5: change = month-end(m) − month-end(m−1), including the first shown month when m−1 has data", () => {
    expect(changes(series(view, "A"))).toEqual([0, 25000, 0, 0, 5000, 0, 0, 0, 0, 0, 0, 10000]);
  });

  it("AC7: no data before the first entry, and no change in the first month with data", () => {
    const b = series(view, "B");
    expect(balances(b)).toEqual(["nd", "nd", "nd", 50000, 50000, 50000, 50000, 50000, 50000, 50000, 50000, 50000]);
    expect(changes(b)).toEqual([null, null, null, null, 0, 0, 0, 0, 0, 0, 0, 0]);
  });

  it("AC2: only items of group oszczednosci are positions; each separately", () => {
    expect(view.positions.map((p) => p.position.id).sort()).toEqual(["A", "B", "C", "E"]);
  });
});

describe("AC8: archived manual items (archive month in Europe/Warsaw)", () => {
  const view = buildSavings(input([A, B, C, E]));

  it("carries only up to the month before the Warsaw archive month; entries in or after it are ignored", () => {
    // UTC would say June; Warsaw says July. June still carries May's 80000; July on: omitted.
    expect(balances(series(view, "C"))).toEqual([
      70000, 70000, 70000, 70000, 70000, 70000, 80000, 80000, "om", "om", "om", "om",
    ]);
    // An omitted month has no change of its own.
    expect(changes(series(view, "C")).slice(8)).toEqual([null, null, null, null]);
  });

  it("entries dated in or after the archive month are ignored everywhere, the latest update included", () => {
    expect(series(view, "C").latestEntry).toEqual({ asOf: "2026-05-05", amountMinor: 80000 });
  });

  it("an item archived in the current month is not shown today", () => {
    // Round 3 (/cto's ruling, owner's standing permission for justified test changes): the months
    // before E's first entry were "nd"; §4.2 („an archived manual item appears only in months where it
    // had a balance”) and AC7's exception make them omitted, whatever month the item was archived in.
    // What this test is about is unchanged: its September balance, omitted from October (today).
    expect(balances(series(view, "E"))).toEqual(["om", "om", "om", "om", "om", "om", "om", "om", "om", "om", 30000, "om"]);
  });

  it("the totals: balances sum positions with a value; the change sums positions with data in both months plus the archive drop", () => {
    // Hand table (A, B, C, E):
    //            A       B      C      E     balance   change
    // 2025-11 100000    nd   70000    nd     170000    0 (A 0, C 0)
    // 2025-12 125000    nd   70000    nd     195000    25000
    // 2026-01 125000    nd   70000    nd     195000    0
    // 2026-02 125000  50000  70000    nd     245000    0 (B's first month: no change)
    // 2026-03 130000  50000  70000    nd     250000    5000
    // 2026-04 130000  50000  70000    nd     250000    0
    // 2026-05 130000  50000  80000    nd     260000    10000
    // 2026-06 130000  50000  80000    nd     260000    0
    // 2026-07 130000  50000    om     nd     180000    -80000 (C's drop)
    // 2026-08 130000  50000    om     nd     180000    0
    // 2026-09 130000  50000    om   30000    210000    0 (E's first month)
    // 2026-10 140000  50000    om     om     190000    10000 - 30000 (E's drop) = -20000
    expect(view.totals.map((t) => t.balanceMinor)).toEqual([
      170000, 195000, 195000, 245000, 250000, 250000, 260000, 260000, 180000, 180000, 210000, 190000,
    ]);
    expect(view.totals.map((t) => t.changeMinor)).toEqual([0, 25000, 0, 0, 5000, 0, 10000, 0, -80000, 0, 0, -20000]);
    expect(view.totals[8]!.archiveDrops.map((d) => [d.key.endsWith("C"), d.dropMinor])).toEqual([[true, -80000]]);
    expect(view.totals[11]!.archiveDrops.map((d) => [d.key.endsWith("E"), d.dropMinor])).toEqual([[true, -30000]]);
    expect(view.totals.filter((t) => t.archiveDrops.length > 0).map((t) => t.month)).toEqual(["2026-07", "2026-10"]);
  });

  it("an archived item omitted from every shown month is not in positions, yet keeps its colour slot", () => {
    const F = item({ id: "F", createdAt: "2025-01-05T09:00:00Z", archivedAt: "2025-03-01T10:00:00Z", entries: [{ asOf: "2025-01-05", amountMinor: 5000 }] });
    const G = item({ id: "G", createdAt: "2026-01-01T09:00:00Z", entries: [{ asOf: "2026-01-02", amountMinor: 1 }] });
    const v = buildSavings(input([F, G]));
    expect(v.positions.map((p) => p.position.id)).toEqual(["G"]);
    // F was created first: G is the second in the colour order.
    expect(series(v, "G").position.colourIndex).toBe(1);
    expect(v.totals.every((t) => t.archiveDrops.length === 0)).toBe(true);
  });

  it("archive month at a Warsaw month boundary in winter time: 2026-10-31 23:30 UTC is 1 November in Warsaw", () => {
    // Today in November so the archive month is a shown month.
    const H = item({ id: "H", archivedAt: "2026-10-31T23:30:00Z", entries: [{ asOf: "2026-10-01", amountMinor: 4200 }] });
    const v = buildSavings({ ...input([H]), today: "2026-11-02", months: ["2026-10", "2026-11"] });
    expect(balances(series(v, "H"))).toEqual([4200, "om"]);
    // October is H's first month with data (September has none): no change; November: its drop.
    expect(v.totals.map((t) => t.changeMinor)).toEqual([null, -4200]);
  });

  // AC7: „WHERE a position has no data in a month, … „brak danych” in the list, except an archived item,
  // which is omitted (AC8)”; §4.2: „An archived manual item appears only in months where it had a
  // balance”. The pure layer's "no-data" state is the one documented as „brak danych” (AC7); "omitted"
  // is the one documented as not shown.
  it("AC7: an archived item's months before its first entry are omitted, not „brak danych”", () => {
    // Created January 2026, balance from 2026-01-15, archived in May (Warsaw).
    const J = item({ id: "J", createdAt: "2026-01-10T09:00:00Z", archivedAt: "2026-05-04T10:00:00Z", entries: [{ asOf: "2026-01-15", amountMinor: 6000 }] });
    const j = series(buildSavings(input([A, J])), "J");
    expect(balances(j)).toEqual(["om", "om", 6000, 6000, 6000, 6000, "om", "om", "om", "om", "om", "om"]);
  });

  it("AC7/AC8: an archived item that had a balance in no shown month is not a position", () => {
    // Created and archived in April with its only entry dated in April (ignored): it had a balance in
    // no shown month, so it appears in no month.
    const G = item({ id: "G", createdAt: "2026-04-01T09:00:00Z", archivedAt: "2026-04-20T10:00:00Z", entries: [{ asOf: "2026-04-10", amountMinor: 7000 }] });
    const v = buildSavings(input([A, G]));
    expect(v.positions.map((p) => p.position.id)).toEqual(["A"]);
  });
});

// ---------------------------------------------------------------------------
// Statement accounts: AC4, AC4a, AC4b, AC5, AC6, AC15
// ---------------------------------------------------------------------------

// Account S. Running balance (start 0), booking dates:
//   2025-11-03 +100000 paired (deposit)    → 100000
//   2025-11-30 +150 interest               → 100150   Nov end
//   2025-12-31 +200 interest               → 100350   Dec end
//   2026-01-31 +210 interest (Saturday)    → 100560   Jan end
//   2026-02-15 −20000 paired (withdrawal)  →  80560   Feb end
//   2026-03-31 +300 interest               →  80860   Mar end   = U1 (as_of 2026-03-31)
//   2026-04-01 +5000 other                 →  85860   Apr end
//   2026-05-31 +400 interest (Sunday)      →  86260   May end
//   2026-06-01 −1000 other category        →  85260   Jun end
//   2026-07-15 +10000 split 7000 other + 3000 interest, paired → 95260 Jul end
//   2026-08-31 +500 interest               →  95760   Aug end   = U2 (as_of 2026-08-31)
//   2026-09-10 −2000 paired                →  93760   Sep end
//   2026-10-05 +600 interest               →  94360             = U3 (as_of 2026-10-10)
// Today 2026-10-25 is after U3: October carries 94360 „do wyciągu z 2026-10-10”.
function accountS(): StatementAccountInput {
  return {
    id: "S", name: "Invented Lokata",
    uploads: [upload("U3", "2026-10-10", 94360), upload("U1", "2026-03-31", 80860), upload("U2", "2026-08-31", 95760)],
    rows: [
      row("2026-10-05", "CRDT", 600, { categoryId: INTEREST }),
      row("2025-11-03", "CRDT", 100000, { paired: true }),
      row("2025-11-30", "CRDT", 150, { categoryId: INTEREST }),
      row("2025-12-31", "CRDT", 200, { categoryId: INTEREST }),
      row("2026-01-31", "CRDT", 210, { categoryId: INTEREST }),
      row("2026-02-15", "DBIT", 20000, { paired: true }),
      row("2026-03-31", "CRDT", 300, { categoryId: INTEREST }),
      row("2026-04-01", "CRDT", 5000),
      row("2026-05-31", "CRDT", 400, { categoryId: INTEREST }),
      row("2026-06-01", "DBIT", 1000, { categoryId: OTHER }),
      row("2026-07-15", "CRDT", 10000, { categoryId: OTHER, paired: true, extraParts: [{ categoryId: INTEREST, amountMinor: 3000 }] }),
      row("2026-08-31", "CRDT", 500, { categoryId: INTEREST }),
      row("2026-09-10", "DBIT", 2000, { paired: true }),
    ],
    oldestBookingDate: "2025-11-03",
  };
}

describe("AC4/AC4a/AC5: statement month-end balances", () => {
  const view = buildSavings(input([], [accountS()]));
  const s = series(view, "S");

  it("AC4: anchored to the earliest upload on or after the month end, minus rows booked after the month end through its balance_as_of", () => {
    expect(balances(s)).toEqual([
      100150, 100350, 100560, 80560, 80860, 85860, 86260, 85260, 95260, 95760, 93760, 94360,
    ]);
  });

  it("AC4a: after the newest upload's balance_as_of the newest balance carries, labelled with its date; covered months are not labelled", () => {
    const carried = s.months.map((m) => (m.balance?.state === "value" && "carriedFrom" in m.balance ? m.balance.carriedFrom : "x"));
    expect(carried).toEqual([null, null, null, null, null, null, null, null, null, null, null, "2026-10-10"]);
    expect(s.newestUpload).toMatchObject({ balanceAsOf: "2026-10-10", balanceMinor: 94360 });
  });

  it("AC5: changes; none in the first month with data (October 2025 is before the oldest row's month)", () => {
    expect(changes(s)).toEqual([null, 200, 210, -20000, 300, 5000, 400, -1000, 10000, 500, -2000, 600]);
  });

  it("AC6: parts by booking_date — paired credits, paired debits, interest (split part only, before pairing), the rest", () => {
    const parts = s.months.map((m) => m.parts && [m.parts.depositsMinor, m.parts.withdrawalsMinor, m.parts.interestMinor, m.parts.otherMinor]);
    expect(parts).toEqual([
      [100000, 0, 150, 0],
      [0, 0, 200, 0],
      [0, 0, 210, 0],
      [0, -20000, 0, 0],
      [0, 0, 300, 0],
      [0, 0, 0, 5000],
      [0, 0, 400, 0],
      [0, 0, 0, -1000],
      [7000, 0, 3000, 0],
      [0, 0, 500, 0],
      [0, -2000, 0, 0],
      [0, 0, 600, 0],
    ]);
    // With every upload consistent, each month's parts add up to its change.
    for (const m of s.months.slice(1)) expect(m.parts!.rowsNetMinor).toBe(m.changeMinor);
    expect(s.mismatch).toBeNull();
  });

  it("AC15: interest in the month and from January to the month, statement accounts only", () => {
    expect(s.months.map((m) => m.interest && [m.interest.monthMinor, m.interest.yearToDateMinor])).toEqual([
      [150, 150], [200, 350], [210, 210], [0, 210], [300, 510], [0, 510],
      [400, 910], [0, 910], [3000, 3910], [500, 4410], [0, 4410], [600, 5010],
    ]);
    expect(view.totals.map((t) => t.interestMonthMinor)).toEqual([150, 200, 210, 0, 300, 0, 400, 0, 3000, 500, 0, 600]);
    expect(view.totals.map((t) => t.interestYearToDateMinor)).toEqual([150, 350, 210, 210, 510, 510, 910, 910, 3910, 4410, 4410, 5010]);
  });

  it("input order does not matter: rows and uploads shuffled give the same figures", () => {
    const shuffled = accountS();
    const again = buildSavings(input([], [{ ...shuffled, rows: [...shuffled.rows].reverse(), uploads: [...shuffled.uploads].reverse() }]));
    expect(balances(series(again, "S"))).toEqual(balances(s));
  });

  it("the current month is covered when the newest upload is dated today: no carry label, rows of today kept", () => {
    const acc: StatementAccountInput = {
      id: "T", name: "Invented today",
      uploads: [upload("T1", TODAY, 1500)],
      rows: [row("2026-09-30", "CRDT", 1000), row(TODAY, "CRDT", 500)],
      oldestBookingDate: "2026-09-30",
    };
    const t = series(buildSavings(input([], [acc])), "T");
    expect(balances(t).slice(10)).toEqual([1000, 1500]);
    expect(t.months[11]!.balance).toMatchObject({ carriedFrom: null });
  });
});

describe("AC4: two uploads with the same balance_as_of — the latest uploaded_at counts", () => {
  // Rows: 2026-06-05 +10000, 2026-06-30 +500. All three uploads are dated 2026-06-30.
  // W0 07:59:00Z written with a +02:00 offset (sorts after the others as text), W1 08:00:00.000001Z,
  // W2 08:00:00.000002Z: W2 is the latest instant and counts.
  const acc: StatementAccountInput = {
    id: "W", name: "Invented ties",
    uploads: [
      upload("W2", "2026-06-30", 10500, "2026-07-01 08:00:00.000002+00"),
      upload("W0", "2026-06-30", 99999, "2026-07-01T09:59:00+02:00"),
      upload("W1", "2026-06-30", 10000, "2026-07-01T08:00:00.000001+00:00"),
    ],
    rows: [row("2026-06-05", "CRDT", 10000), row("2026-06-30", "CRDT", 500)],
    oldestBookingDate: "2026-06-05",
  };
  const w = series(buildSavings(input([], [acc])), "W");

  it("June stands on W2; months after it carry W2 with its date; May is before the oldest row's month", () => {
    expect(balances(w)).toEqual(["nd", "nd", "nd", "nd", "nd", "nd", "nd", 10500, 10500, 10500, 10500, 10500]);
    expect(w.newestUpload).toMatchObject({ uploadId: "W2", balanceMinor: 10500 });
    expect(w.months[8]!.balance).toMatchObject({ carriedFrom: "2026-06-30" });
    expect(changes(w)).toEqual([null, null, null, null, null, null, null, null, 0, 0, 0, 0]);
  });

  it("a same-day earlier upload is no disagreement", () => {
    expect(w.mismatch).toBeNull();
  });
});

describe("AC4b: the consistency check names the newest disagreeing upload", () => {
  // True balances: 2026-01-10 +50000 → 50000; 2026-04-10 +1000 → 51000; 2026-07-10 +2000 → 53000;
  // 2026-09-10 −500 → 52500.
  // Uploads: V1 (01-10) says 49999 ✗, V2 (04-10) 51000, V3 (07-10) says 53001 ✗, V4 (09-10) 52500.
  // From the newest: V4 rebuilds V3 to 52500 + 500 = 53000 ≠ 53001 → V3 is the newest disagreeing.
  const acc: StatementAccountInput = {
    id: "V", name: "Invented mismatch",
    uploads: [upload("V1", "2026-01-10", 49999), upload("V2", "2026-04-10", 51000), upload("V3", "2026-07-10", 53001), upload("V4", "2026-09-10", 52500)],
    rows: [row("2026-01-10", "CRDT", 50000), row("2026-04-10", "CRDT", 1000), row("2026-07-10", "CRDT", 2000), row("2026-09-10", "DBIT", 500)],
    oldestBookingDate: "2026-01-10",
  };
  const v = series(buildSavings(input([], [acc])), "V");

  it("names 2026-07-10, its stated and its rebuilt balance", () => {
    expect(v.mismatch).toMatchObject({ uploadId: "V3", balanceAsOf: "2026-07-10", statedMinor: 53001, rebuiltMinor: 53000 });
  });

  it("months stand on their own anchor even so; the parts stay the rows (the difference is not folded into a part)", () => {
    // Jan end → V2 (04-10): 51000 − 1000 = 50000. Mar → V2: 50000. Apr..Jun → V3: 53001 − 2000 = 51001.
    // Jul, Aug → V4: 52500 + 500 = 53000. Sep → V4: 52500. Oct → carry 52500.
    expect(balances(v)).toEqual(["nd", "nd", 50000, 50000, 50000, 51001, 51001, 51001, 53000, 53000, 52500, 52500]);
    expect(v.months[5]!.changeMinor).toBe(1001);
    expect(v.months[5]!.parts).toMatchObject({ otherMinor: 1000, rowsNetMinor: 1000 });
  });

  it("§4.1 „for every upload”: an upload older than the rows window is checked too when its rows are given", () => {
    // Rows from 2024 are supplied (the input type: „more is harmless”). O1 (2024-06-30) says 999; O2
    // (2025-06-30, 1000) rebuilds it to 1000 − the 2025-02-01 row (+500) = 500. O1 is before the day
    // before rowsFrom (2025-01-01), which is where the implementation stops checking.
    const old: StatementAccountInput = {
      id: "O", name: "Invented old", uploads: [upload("O1", "2024-06-30", 999), upload("O2", "2025-06-30", 1000)],
      rows: [row("2024-06-01", "CRDT", 500), row("2025-02-01", "CRDT", 500)], oldestBookingDate: "2024-06-01",
    };
    expect(series(buildSavings(input([], [old])), "O").mismatch).toMatchObject({ balanceAsOf: "2024-06-30", statedMinor: 999, rebuiltMinor: 500 });
  });

  it("no disagreement → null", () => {
    const ok = { ...acc, uploads: [upload("V2", "2026-04-10", 51000), upload("V4", "2026-09-10", 52500)] };
    expect(series(buildSavings(input([], [ok])), "V").mismatch).toBeNull();
  });
});

describe("AC15: the interest category and the interest section", () => {
  it("matches the category by folded name (spaces trimmed, case folded), nothing else", () => {
    const ids = interestCategoryIds([
      { id: "a", name: "OSZCZĘDNOŚCI - Odsetki " },
      { id: "b", name: "Oszczędności" },
      { id: "c", name: "Oszczędności – odsetki" },
      { id: "d", name: "Oszczednosci - odsetki" },
    ]);
    expect([...ids]).toEqual(["a"]);
  });

  it("statement accounts with no interest rows → 0; no statement accounts → none", () => {
    const acc: StatementAccountInput = {
      id: "N", name: "Invented no interest", uploads: [upload("N1", "2026-09-30", 100)],
      rows: [row("2026-09-02", "CRDT", 100, { categoryId: OTHER })], oldestBookingDate: "2026-09-02",
    };
    const withAcc = buildSavings(input([A], [acc]));
    expect(withAcc.hasStatementAccounts).toBe(true);
    expect(withAcc.totals.map((t) => [t.interestMonthMinor, t.interestYearToDateMinor])).toEqual(MONTHS.map(() => [0, 0]));
    const without = buildSavings(input([A]));
    expect(without.hasStatementAccounts).toBe(false);
    expect(without.totals.map((t) => t.interestMonthMinor)).toEqual(MONTHS.map(() => null));
    expect(series(without, "A").months.every((m) => m.interest === null)).toBe(true);
  });

  it("interest of a debit in the category subtracts (CRDT − DBIT), and a split debit counts only its interest part", () => {
    const acc: StatementAccountInput = {
      id: "R", name: "Invented reversal", uploads: [upload("R1", "2026-09-30", 0)],
      rows: [
        row("2026-09-02", "CRDT", 900, { categoryId: INTEREST }),
        row("2026-09-03", "DBIT", 100, { categoryId: INTEREST }),
        row("2026-09-04", "DBIT", 1000, { categoryId: OTHER, extraParts: [{ categoryId: INTEREST, amountMinor: 50 }] }),
      ],
      oldestBookingDate: "2026-09-02",
    };
    const r = series(buildSavings(input([], [acc])), "R");
    expect(r.months[10]!.interest).toEqual({ monthMinor: 750, yearToDateMinor: 750 });
    expect(r.months[10]!.parts).toMatchObject({ interestMinor: 750, otherMinor: -950 });
  });
});

describe("decision: a non-PLN row degrades the position", () => {
  const pln: StatementAccountInput = {
    id: "P", name: "Invented PLN", uploads: [upload("P1", "2026-09-30", 2000)],
    // An EUR row BEFORE the window (rowsFrom 2025-01-01) changes nothing.
    rows: [row("2024-12-15", "CRDT", 7, { currency: "EUR" }), row("2026-09-01", "CRDT", 2000)],
    oldestBookingDate: "2024-12-15",
  };
  const eur: StatementAccountInput = {
    id: "X", name: "Invented EUR", uploads: [upload("X1", "2026-09-30", 3000)],
    rows: [row("2026-03-03", "CRDT", 1000, { currency: "EUR" }), row("2026-09-01", "CRDT", 3000, { categoryId: INTEREST })],
    oldestBookingDate: "2026-03-03",
  };
  const view = buildSavings(input([B], [pln, eur]));

  it("an EUR row before the window leaves the position PLN with its figures", () => {
    const p = series(view, "P");
    expect(p.currency).toBe("PLN");
    expect(balances(p).slice(9)).toEqual([0, 2000, 2000]);
  });

  it("an EUR row inside the window: mixed, every figure null, totals sum the others and say incomplete", () => {
    const x = series(view, "X");
    expect(x.currency).toBe("mixed");
    expect(x.foreignCurrencies).toEqual(["EUR"]);
    expect(x.months.every((m) => m.balance === null && m.changeMinor === null && m.parts === null && m.interest === null)).toBe(true);
    // B 50000 from February; P 0 from Nov 2025 (its oldest row's month is 2024-12; Dec 2024..Aug 2026 = 0), 2000 from Sep.
    expect(view.totals.map((t) => t.balanceMinor)).toEqual([0, 0, 0, 50000, 50000, 50000, 50000, 50000, 50000, 50000, 52000, 52000]);
    expect(view.totals.every((t) => t.incomplete)).toBe(true);
    expect(view.totals.map((t) => t.interestMonthMinor)).toEqual(MONTHS.map(() => 0));
  });

  it("without the EUR account nothing is incomplete", () => {
    expect(buildSavings(input([B], [pln])).totals.some((t) => t.incomplete)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// AC2: positions and colours
// ---------------------------------------------------------------------------

describe("AC2 and colours", () => {
  const acct = (id: string, name: string, firstUpload: string): StatementAccountInput => ({
    id, name, uploads: [upload(`${id}-u2`, "2026-09-30", 1, "2026-10-01T10:00:00Z"), upload(`${id}-u1`, "2026-01-31", 1, firstUpload)],
    rows: [], oldestBookingDate: "2026-01-02",
  });

  it("each statement account is its own position (two Sosna accounts are two positions)", () => {
    const v = buildSavings(input([], [acct("K1", "Invented One", "2026-02-01T10:00:00Z"), acct("K2", "Invented Two", "2026-02-01T11:00:00Z")]));
    expect(v.positions.map((p) => p.position.id).sort()).toEqual(["K1", "K2"]);
  });

  it("an account with no upload is no position", () => {
    const none: StatementAccountInput = { id: "Z", name: "Invented none", uploads: [], rows: [], oldestBookingDate: null };
    expect(buildSavings(input([A], [none])).positions.map((p) => p.position.id)).toEqual(["A"]);
  });

  // Creation order: m1 (2025-01), k1 first upload (2025-02), m2 archived (2025-03), m3 (2025-04),
  // k2 (2025-05), m4..m7 (2025-06..09). Display order differs (positions numbers reversed).
  const manual = [
    item({ id: "m1", position: 90, createdAt: "2025-01-01T00:00:00Z" }),
    item({ id: "m2", position: 80, createdAt: "2025-03-01T00:00:00Z", archivedAt: "2025-03-02T00:00:00Z", entries: [{ asOf: "2025-03-01", amountMinor: 1 }] }),
    item({ id: "m3", position: 70, createdAt: "2025-04-01T00:00:00Z" }),
    item({ id: "m4", position: 60, createdAt: "2025-06-01T00:00:00Z" }),
    item({ id: "m5", position: 50, createdAt: "2025-07-01T00:00:00Z" }),
    item({ id: "m6", position: 40, createdAt: "2025-08-01T00:00:00Z" }),
    item({ id: "m7", position: 30, createdAt: "2025-09-01T00:00:00Z" }),
  ];
  const k1 = acct("k1", "Invented B", "2025-02-01T00:00:00Z");
  const k2 = acct("k2", "Invented A", "2025-05-01T00:00:00Z");

  it("colour order is creation time across both kinds, archived included; display order is separate", () => {
    const ps = savingsPositions(manual, [k1, k2]);
    const colourOf = Object.fromEntries(ps.map((p) => [p.id, p.colourIndex]));
    expect(colourOf).toEqual({ m1: 0, k1: 1, m2: 2, m3: 3, k2: 4, m4: 5, m5: 6, m6: 7, m7: 8 });
    expect(ps.find((p) => p.id === "m1")!.colour).toBe(SAVINGS_PALETTE[0]);
    // Display: manual by position (m7 first), then accounts by name.
    expect(ps.map((p) => p.id)).toEqual(["m7", "m6", "m5", "m4", "m3", "m2", "m1", "k2", "k1"]);
  });

  it("a ninth position reuses the palette from the start", () => {
    const ps = savingsPositions(manual, [k1, k2]);
    expect(SAVINGS_PALETTE).toHaveLength(8);
    expect(ps.find((p) => p.id === "m7")!.colour).toBe(SAVINGS_PALETTE[0]);
    expect(new Set(ps.filter((p) => p.id !== "m7").map((p) => p.colour)).size).toBe(8);
  });

  it("append-only: adding a newer position, archiving one, or shuffling the input moves no other colour", () => {
    const before = Object.fromEntries(savingsPositions(manual, [k1, k2]).map((p) => [p.id, p.colour]));
    const newer = item({ id: "m8", position: 1, createdAt: "2026-10-01T00:00:00Z" });
    const k3 = acct("k3", "Invented 0", "2026-10-02T00:00:00Z");
    const archivedNow = manual.map((m) => (m.id === "m3" ? { ...m, archivedAt: "2026-10-03T00:00:00Z" } : m));
    const after = Object.fromEntries(savingsPositions([newer, ...[...archivedNow].reverse()], [k3, k2, k1]).map((p) => [p.id, p.colour]));
    for (const [id, colour] of Object.entries(before)) expect(after[id]).toBe(colour);
    expect(after.m8).toBe(SAVINGS_PALETTE[1]);
    expect(after.k3).toBe(SAVINGS_PALETTE[2]);
  });

  it("an account's later uploads do not move its colour (its creation is its first upload)", () => {
    const later = { ...k1, uploads: [...k1.uploads, upload("k1-u3", "2026-10-20", 1, "2026-10-21T00:00:00Z")] };
    const colourOf = Object.fromEntries(savingsPositions(manual, [later, k2]).map((p) => [p.id, p.colourIndex]));
    expect(colourOf.k1).toBe(1);
  });
});

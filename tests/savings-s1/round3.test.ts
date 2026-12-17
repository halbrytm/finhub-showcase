/**
 * #152 Savings S1, round-3 verifier: the cases round 3 changed and no earlier test covered
 * (.ai/specs/2026-10-24-savings-detail.md §4.1 „Consistency check”, „Colours”, „No data”; §4.2; AC4b,
 * AC7, AC8). Every expected figure is derived by hand from the spec's words on the invented fixtures
 * below (worked out in the comments), never from the implementation. All values are invented. No
 * database.
 */
import { describe, expect, it } from "vitest";
import { buildSavings, type PositionSeries, type SavingsView } from "../../supabase/functions/_shared/savings/series.ts";
import { savingsPositions } from "../../supabase/functions/_shared/savings/positions.ts";
import type {
  ManualItemInput,
  SavingsInput,
  StatementAccountInput,
  StatementRowInput,
  UploadInput,
} from "../../supabase/functions/_shared/savings/types.ts";

const TODAY = "2026-10-25";
const MONTHS = [
  "2025-11", "2025-12", "2026-01", "2026-02", "2026-03", "2026-04",
  "2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10",
];
const ROWS_FROM = "2025-01-01";

function input(manualItems: ManualItemInput[], statementAccounts: StatementAccountInput[] = []): SavingsInput {
  return { today: TODAY, months: MONTHS, rowsFrom: ROWS_FROM, manualItems, statementAccounts, interestCategoryIds: new Set<string>() };
}

function item(over: Partial<ManualItemInput> & Pick<ManualItemInput, "id">): ManualItemInput {
  return { name: over.id, itemGroup: "oszczednosci", position: 1, createdAt: "2025-01-01T00:00:00Z", archivedAt: null, entries: [], ...over };
}

let seq = 0;
function row(bookingDate: string, direction: "CRDT" | "DBIT", amountMinor: number, currency = "PLN"): StatementRowInput {
  seq += 1;
  return { id: `q${seq}`, bookingDate, direction, amountMinor, currency, categoryId: null, paired: false, extraParts: [] };
}

function upload(id: string, balanceAsOf: string, balanceMinor: number): UploadInput {
  return { id, balanceAsOf, balanceMinor, uploadedAt: `${balanceAsOf}T18:00:00Z` };
}

function series(view: SavingsView, id: string): PositionSeries {
  const found = view.positions.find((p) => p.position.id === id);
  if (!found) throw new Error(`no position ${id}`);
  return found;
}

function balances(s: PositionSeries): (number | "nd" | "om" | null)[] {
  return s.months.map((m) => {
    if (m.balance === null) return null;
    if (m.balance.state === "value") return m.balance.balanceMinor;
    return m.balance.state === "no-data" ? "nd" : "om";
  });
}

// ---------------------------------------------------------------------------
// AC4b in the loader's real shape: rows before the window arrive as `earlierRows`
// ---------------------------------------------------------------------------

// Account Q. True running balance over its whole history:
//   2023-05-10 +40000 → 40000         (earlier)
//   2024-02-01  +2000 → 42000         (earlier)
//   2024-11-15   −500 → 41500         (earlier)
//   2025-01-01   +300 → 41800         (window: booked exactly on rowsFrom)
//   2025-06-01  +1000 → 42800         (window)
//   2026-09-05   +200 → 43000         (window)
// Consistent uploads: Q1 2023-12-31 = 40000, Q2 2024-06-30 = 42000, Q3 2025-03-31 = 41800,
// Q4 2026-09-30 = 43000. Q1 and Q2 are older than the window; the pair Q2→Q3 spans its first day.
function accountQ(over: { q1?: number; q2?: number } = {}): StatementAccountInput {
  return {
    id: "Q", name: "Invented history",
    uploads: [
      upload("Q4", "2026-09-30", 43000),
      upload("Q2", "2024-06-30", over.q2 ?? 42000),
      upload("Q1", "2023-12-31", over.q1 ?? 40000),
      upload("Q3", "2025-03-31", 41800),
    ],
    rows: [row("2026-09-05", "CRDT", 200), row("2025-01-01", "CRDT", 300), row("2025-06-01", "CRDT", 1000)],
    earlierRows: [row("2024-11-15", "DBIT", 500), row("2023-05-10", "CRDT", 40000), row("2024-02-01", "CRDT", 2000)],
    oldestBookingDate: "2023-05-10",
  };
}

// Figures (only the window matters): every shown month up to August 2026 stands on Q4: 43000 − 200 =
// 42800; September 43000; October carries Q4 (43000).
const Q_FIGURES = [42800, 42800, 42800, 42800, 42800, 42800, 42800, 42800, 42800, 42800, 43000, 43000];

describe("AC4b: every upload is checked, the ones older than the window included (rows given as earlierRows)", () => {
  it("a whole consistent history: no mismatch (window and earlier rows are joined, each counted once)", () => {
    const q = series(buildSavings(input([], [accountQ()])), "Q");
    expect(q.mismatch).toBeNull();
    expect(balances(q)).toEqual(Q_FIGURES);
  });

  it("the oldest upload disagrees: named with its date, its stated and its rebuilt balance", () => {
    // Q2 (42000) rebuilds Q1's day: 42000 − 2000 (2024-02-01) = 40000 ≠ 39999.
    const q = series(buildSavings(input([], [accountQ({ q1: 39999 })])), "Q");
    expect(q.mismatch).toMatchObject({ uploadId: "Q1", balanceAsOf: "2023-12-31", statedMinor: 39999, rebuiltMinor: 40000 });
  });

  it("an old upload checked across the window's first day; the newest disagreeing one is named", () => {
    // Q3 (41800) rebuilds Q2's day: 41800 − (−500 + 300) = 42000 ≠ 42001 → Q2 disagrees. Q1 then
    // disagrees with Q2's stated 42001 too (42001 − 2000 = 40001 ≠ 40000), but Q2 is newer.
    const q = series(buildSavings(input([], [accountQ({ q2: 42001 })])), "Q");
    expect(q.mismatch).toMatchObject({ uploadId: "Q2", balanceAsOf: "2024-06-30", statedMinor: 42001, rebuiltMinor: 42000 });
  });

  it("the figures stay those of the window: an old mismatch moves no balance", () => {
    expect(balances(series(buildSavings(input([], [accountQ({ q1: 39999, q2: 42001 })])), "Q"))).toEqual(Q_FIGURES);
  });

  it("the same history without earlierRows: the window alone gives the same figures (earlier rows are not summed)", () => {
    const { earlierRows: _unused, ...windowOnly } = accountQ();
    void _unused;
    expect(balances(series(buildSavings(input([], [windowOnly])), "Q"))).toEqual(Q_FIGURES);
  });
});

describe("AC4b with a non-PLN row in the earlier history", () => {
  // Account P. Earlier rows: 2023-05-10 +40000, 2023-09-01 +1000, 2024-01-10 +5 EUR, 2024-02-01 +2000.
  // PLN balances: 40000 → 41000 → 43000. No window rows.
  // Uploads: P0 2023-06-30 says 40001 (true 40000) ✗, P1 2023-12-31 41000, P2 2024-06-30 43000,
  // P3 2026-09-30 43000.
  // P3→P2: nothing between, 43000 = 43000. P2→P1: an EUR row between, cannot be rebuilt in PLN.
  // P1→P0: 41000 − 1000 = 40000 ≠ 40001 → P0 disagrees, and it CAN be checked („for every upload”).
  const p: StatementAccountInput = {
    id: "P", name: "Invented EUR history",
    uploads: [upload("P0", "2023-06-30", 40001), upload("P1", "2023-12-31", 41000), upload("P2", "2024-06-30", 43000), upload("P3", "2026-09-30", 43000)],
    rows: [],
    earlierRows: [row("2023-05-10", "CRDT", 40000), row("2023-09-01", "CRDT", 1000), row("2024-01-10", "CRDT", 5, "EUR"), row("2024-02-01", "CRDT", 2000)],
    oldestBookingDate: "2023-05-10",
  };

  it("an EUR row before the window leaves the position PLN with its figures, and nothing throws", () => {
    const s = series(buildSavings(input([], [p])), "P");
    expect(s.currency).toBe("PLN");
    expect(balances(s)).toEqual(MONTHS.map(() => 43000));
  });

  it("an older pair beyond the one the EUR row blocks is still checked", () => {
    expect(series(buildSavings(input([], [p])), "P").mismatch).toMatchObject({ uploadId: "P0", balanceAsOf: "2023-06-30", statedMinor: 40001, rebuiltMinor: 40000 });
  });
});

// ---------------------------------------------------------------------------
// AC7/AC8: archived items omitted before their first entry — the totals
// ---------------------------------------------------------------------------

describe("AC7/AC8: an archived item's months without a balance change no total", () => {
  // K: active, 100000 from before the window, 110000 from 2026-03-02.
  // J: created January 2026, 6000 from 2026-01-15, archived 2026-05-04 (May in Warsaw).
  const K = item({ id: "K", position: 1, entries: [{ asOf: "2024-12-01", amountMinor: 100000 }, { asOf: "2026-03-02", amountMinor: 110000 }] });
  const J = item({ id: "J", position: 2, createdAt: "2026-01-10T09:00:00Z", archivedAt: "2026-05-04T10:00:00Z", entries: [{ asOf: "2026-01-15", amountMinor: 6000 }] });
  const view = buildSavings(input([K, J]));

  it("J: omitted before its first entry, its balance January to April, omitted from May; no change in its first month", () => {
    const j = series(view, "J");
    expect(balances(j)).toEqual(["om", "om", 6000, 6000, 6000, 6000, "om", "om", "om", "om", "om", "om"]);
    expect(j.months.map((m) => m.changeMinor)).toEqual([null, null, null, 0, 0, 0, null, null, null, null, null, null]);
  });

  it("totals: J's first month adds no change, May carries its drop only", () => {
    //          K        J      balance   change
    // 2025-11 100000    om     100000    0
    // 2025-12 100000    om     100000    0
    // 2026-01 100000   6000    106000    0 (J's first month)
    // 2026-02 100000   6000    106000    0
    // 2026-03 110000   6000    116000    10000
    // 2026-04 110000   6000    116000    0
    // 2026-05 110000    om     110000    −6000 (J's drop)
    // 2026-06..10 110000 om    110000    0
    expect(view.totals.map((t) => t.balanceMinor)).toEqual([100000, 100000, 106000, 106000, 116000, 116000, 110000, 110000, 110000, 110000, 110000, 110000]);
    expect(view.totals.map((t) => t.changeMinor)).toEqual([0, 0, 0, 0, 10000, 0, -6000, 0, 0, 0, 0, 0]);
    expect(view.totals.filter((t) => t.archiveDrops.length > 0).map((t) => [t.month, t.archiveDrops.map((d) => d.dropMinor)])).toEqual([
      ["2026-05", [-6000]],
    ]);
  });

  it("an ACTIVE item with no entry yet, or only one dated after today, stays a position with „brak danych” everywhere", () => {
    const none = item({ id: "N0", position: 3 });
    const future = item({ id: "N1", position: 4, entries: [{ asOf: "2026-10-26", amountMinor: 5 }] });
    const v = buildSavings(input([K, none, future]));
    expect(balances(series(v, "N0"))).toEqual(MONTHS.map(() => "nd"));
    expect(balances(series(v, "N1"))).toEqual(MONTHS.map(() => "nd"));
  });

  it("an archived item whose every entry is dated in or after its archive month is not a position", () => {
    const late = item({ id: "L", position: 5, createdAt: "2026-02-01T09:00:00Z", archivedAt: "2026-03-10T10:00:00Z", entries: [{ asOf: "2026-04-01", amountMinor: 9 }] });
    const v = buildSavings(input([K, late]));
    expect(v.positions.map((p) => p.position.id)).toEqual(["K"]);
    expect(v.totals.every((t) => t.archiveDrops.length === 0)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Colours: ties of creation time (/cto 2026-10-25: manual items by `position`)
// ---------------------------------------------------------------------------

describe("colours: a tie of creation time between manual items goes to `position`", () => {
  const SAME = "2026-10-04 12:00:00.123456+00";
  // Ids sort the opposite way to positions, so an id tie-break would reverse the order.
  const z = item({ id: "z", position: 1, createdAt: SAME });
  const y = item({ id: "y", position: 2, createdAt: "2026-10-04T14:00:00.123456+02:00" }); // the same instant
  const x = item({ id: "x", position: 3, createdAt: SAME });

  it("three items created in the same microsecond take colours in `position` order", () => {
    const colourOf = Object.fromEntries(savingsPositions([x, y, z], []).map((p) => [p.id, p.colourIndex]));
    expect(colourOf).toEqual({ z: 0, y: 1, x: 2 });
  });

  it("creation time still comes first: a lower position created later gets a later colour", () => {
    const early = item({ id: "e", position: 9, createdAt: "2026-10-04T11:00:00Z" });
    const colourOf = Object.fromEntries(savingsPositions([x, y, z, early], []).map((p) => [p.id, p.colourIndex]));
    expect(colourOf).toEqual({ e: 0, z: 1, y: 2, x: 3 });
  });

  it("a statement account whose first upload is in the same microsecond comes after the manual items", () => {
    const acc: StatementAccountInput = {
      id: "a", name: "Invented tie account",
      uploads: [{ id: "a1", balanceAsOf: "2026-10-03", balanceMinor: 1, uploadedAt: SAME }],
      rows: [], oldestBookingDate: null,
    };
    const colourOf = Object.fromEntries(savingsPositions([x, y, z], [acc]).map((p) => [p.id, p.colourIndex]));
    expect(colourOf).toEqual({ z: 0, y: 1, x: 2, a: 3 });
  });

  it("append-only: archiving one of the tied items or adding a later one moves no colour", () => {
    const before = Object.fromEntries(savingsPositions([x, y, z], []).map((p) => [p.id, p.colourIndex]));
    const archivedY = { ...y, archivedAt: "2026-10-20T10:00:00Z" };
    const later = item({ id: "a0", position: 4, createdAt: "2026-10-05T00:00:00Z" });
    const after = Object.fromEntries(savingsPositions([later, z, archivedY, x], []).map((p) => [p.id, p.colourIndex]));
    for (const [id, index] of Object.entries(before)) expect(after[id]).toBe(index);
    expect(after.a0).toBe(3);
  });
});

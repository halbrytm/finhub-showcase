/** #159 verifier: expectations from Iskra AC9 / AC4, not the implementation. Invented values only. */
import { describe, expect, it } from "vitest";
import { accountCoverage, findGaps, gapIdsFrom, type GapAccount } from "../../supabase/functions/_shared/pairs/gaps.ts";
import { planOwnTransferPairs, type PairCandidate } from "../../supabase/functions/_shared/pairs/match.ts";
import type { TransactionRow } from "../../supabase/functions/_shared/pairs/run.ts";

const A = "PL" + "1".repeat(26), B = "PL" + "2".repeat(26);
const candidate = (over: Partial<PairCandidate> = {}): PairCandidate => ({
  id: "out", accountId: "lazur", status: "BOOK", direction: "DBIT", amountMinor: 12345,
  currency: "PLN", resolvedDate: "2026-09-20", categoryId: null, counterpartyNumber: B,
  paired: false, brokenByMember: false, ...over,
});
const kinds = ["synced current", "synced card", "uploaded savings"] as const;
function accounts(kind: string, from = "2026-09-16", to = "2026-09-24"): GapAccount[] {
  const uploaded = kind.startsWith("uploaded");
  return [
    { id: "lazur", ownNumber: A, coverage: null },
    { id: "other", ownNumber: B, coverage: accountCoverage({ uploaded, oldestDay: from,
      // Deliberately conflicting unused endpoints catch using the wrong coverage source.
      newestBookedDay: uploaded ? to : "2026-09-21",
      lastSuccessfulSyncAt: uploaded ? "2026-12-31T12:00:00Z" : `${to}T21:59:59Z`,
    }) },
  ];
}
const gap = (a: GapAccount[], rows = [candidate()], windowDays: number | null = 4) => findGaps({ candidates: rows, accounts: a, windowDays });

describe.each(kinds)("Iskra-4 AC9: %s", (kind) => {
  it.each([
    ["lower equality", "2026-09-16", "2026-09-24", ["out"]],
    ["lower bound one day too late", "2026-09-17", "2026-09-24", []],
    ["lower bound one day earlier", "2026-09-15", "2026-09-24", ["out"]],
    ["upper equality", "2026-09-01", "2026-09-24", ["out"]],
    ["upper bound one day short", "2026-09-01", "2026-09-23", []],
    ["upper bound one day later", "2026-09-01", "2026-09-25", ["out"]],
    ["row covered but both margins missing", "2026-09-20", "2026-09-20", []],
  ])("%s", (_label, from, to, ids) => {
    expect(gap(accounts(kind, from as string, to as string))).toEqual(ids);
  });
  it("new history D: every row before D + window waits, equality qualifies", () => {
    const rows = ["01", "15", "19", "20", "21", "22", "23", "24"].map(day => candidate({ id: day, resolvedDate: `2026-09-${day}` }));
    expect(gap(accounts(kind, "2026-09-20", "2026-10-01"), rows)).toEqual(["24"]);
  });
});

it("Iskra-4 AC9: synced coverage ends on the Warsaw sync day, even across midnight", () => {
  const coverage = accountCoverage({ uploaded: false, oldestDay: "2026-09-16", newestBookedDay: "2026-09-20", lastSuccessfulSyncAt: "2026-09-23T22:00:00Z" });
  expect(coverage).toEqual({ from: "2026-09-16", to: "2026-09-24" });
  const a = accounts("synced current"); a[1]!.coverage = coverage;
  expect(gap(a)).toEqual(["out"]);
});
it.each([
  ["2026-03-01", "2026-02-25", "2026-03-05"],
  ["2028-03-01", "2028-02-26", "2028-03-05"],
  ["2026-10-25", "2026-10-21", "2026-10-29"],
  ["2026-01-02", "2025-12-29", "2026-01-06"],
])("Iskra-4 AC9: calendar arithmetic across month, leap, DST and year edges: %s", (day, from, to) => {
  expect(gap(accounts("uploaded savings", from, to), [candidate({ resolvedDate: day })])).toEqual(["out"]);
});
it("Iskra-4 AC9: empty inputs, unknown coverage/window, and zero-width window", () => {
  const a = accounts("synced current");
  expect(gap(a, [])).toEqual([]); expect(gap([])).toEqual([]); expect(gap(a, [candidate()], null)).toEqual([]);
  a[1]!.coverage = null; expect(gap(a)).toEqual([]);
  expect(gap(accounts("uploaded savings", "2026-09-20", "2026-09-20"), [candidate()], 0)).toEqual(["out"]);
  for (const uploaded of [true, false]) {
    expect(accountCoverage({ uploaded, oldestDay: null, newestBookedDay: "2026-09-24", lastSuccessfulSyncAt: "2026-09-24T12:00:00Z" })).toBeNull();
    expect(accountCoverage({ uploaded, oldestDay: "2026-09-16", newestBookedDay: null, lastSuccessfulSyncAt: null })).toBeNull();
  }
});
it("Iskra-4 #145 and existing exclusions: a fully covered positive control, then never-gap rows", () => {
  const a = accounts("synced current"); expect(gap(a)).toEqual(["out"]);
  for (const over of [{ categoryOutsideTotals: true }, { paired: true }, { brokenByMember: true },
    { status: "HOLD", holdState: "pending" }, { resolvedDate: "2025-12-31" },
    { counterpartyNumber: null }, { counterpartyNumber: A }, { counterpartyNumber: "PL" + "9".repeat(26) }]) {
    expect(gap(a, [candidate(over)])).toEqual([]);
  }
  const row: TransactionRow = { id: "out", account_id: "lazur", status: "BOOK", direction: "DBIT", amount_minor: 12345,
    currency: "PLN", transaction_date_resolved: "2026-09-20", category_id: "outside", counterparty_number: B, transaction_split_parts: [] };
  const inputs = { windowDays: 4, accounts: a, rows: [row], pairedIds: new Set<string>(), brokenIds: new Set<string>(), outsideTotalsCategoryIds: new Set<string>() };
  expect([...gapIdsFrom(inputs)]).toEqual(["out"]);
  expect([...gapIdsFrom({ ...inputs, outsideTotalsCategoryIds: new Set(["outside"]) })]).toEqual([]);
  expect([...gapIdsFrom({ ...inputs, rows: [{ ...row, transaction_split_parts: [{ transaction_id: "out" }] }] })]).toEqual([]);
});
it("Iskra-4 AC4: Iskra inflow pairs at history's edge; coverage does not restrict pairing", () => {
  const a = accounts("synced current", "2026-09-20", "2026-09-20");
  const out = candidate({ counterpartyNumber: null });
  const inflow = candidate({ id: "in", accountId: "other", direction: "CRDT", counterpartyNumber: A });
  const plan = (rows: PairCandidate[]) => planOwnTransferPairs({ candidates: rows, accounts: a, ownTransferCategoryIds: new Set(), windowDays: 4 });
  expect(plan([out, inflow])).toEqual([{ debitId: "out", creditId: "in", evidence: "number" }]);
  expect(gap(a, [out, inflow].map(row => ({ ...row, paired: true })))).toEqual([]);
  expect(plan([out, { ...inflow, amountMinor: 12346 }])).toEqual([]);
  expect(plan([out, { ...inflow, resolvedDate: "2026-09-24" }])).toHaveLength(1);
  expect(plan([out, { ...inflow, resolvedDate: "2026-09-25" }])).toEqual([]);
  expect(plan([out, inflow, { ...inflow, id: "extra" }])).toEqual([]);
});

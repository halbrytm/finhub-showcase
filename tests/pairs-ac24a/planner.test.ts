/** #164: expectations derived from AC21–AC25/AC43 and #145 W6, not the claim algorithm.
 * All values invented. Pure tests; no stored data. */
import { describe, expect, it } from "vitest";
import { planOwnTransferPairs, type PairCandidate } from "../../supabase/functions/_shared/pairs/match.ts";
import { findGaps } from "../../supabase/functions/_shared/pairs/gaps.ts";

const A = "PL" + "11".repeat(13), B = "PL" + "22".repeat(13);
const accounts = [{ id: "lazur", ownNumber: A }, { id: "iskra", ownNumber: B }];
function d(id: string, patch: Partial<PairCandidate> = {}): PairCandidate {
  return { id, accountId: "lazur", status: "BOOK", direction: "DBIT", amountMinor: 17543,
    currency: "PLN", resolvedDate: "2026-09-11", categoryId: null, counterpartyNumber: B,
    paired: false, brokenByMember: false, ...patch };
}
function c(id = "credit", patch: Partial<PairCandidate> = {}): PairCandidate {
  return d(id, { accountId: "iskra", direction: "CRDT", counterpartyNumber: A, ...patch });
}
const pair = (debitId: string, creditId = "credit") => ({ debitId, creditId, evidence: "number" });
function plan(candidates: PairCandidate[], windowDays = 4) {
  return planOwnTransferPairs({ candidates, accounts, ownTransferCategoryIds: new Set(["own"]), windowDays });
}
function permutations<T>(items: T[]): T[][] {
  if (!items.length) return [[]];
  return items.flatMap((item, index) => permutations(items.filter((_, i) => i !== index)).map(rest => [item, ...rest]));
}

describe("#164 AC24a named-match priority", () => {
  it("11.09: the named DBIT pairs, not the same-day unnamed DBIT, in all six orders", () => {
    const rows = [d("named"), d("unnamed", { counterpartyNumber: null }), c()];
    for (const input of permutations(rows)) expect(plan(input)).toEqual([pair("named")]);
  });
  it("09.10: only the named DBIT pairs; three unnamed rows remain and are not gaps even with complete coverage", () => {
    const rows = [d("named", { resolvedDate: "2026-10-09" }), c("credit", { resolvedDate: "2026-10-09" }),
      ...[5, 7, 13].map(day => d(`unnamed-${day}`, { counterpartyNumber: null, resolvedDate: `2026-10-${String(day).padStart(2, "0")}` }))];
    for (const input of permutations(rows)) expect(plan(input)).toEqual([pair("named")]);
    const planned = plan(rows), ids = new Set(planned.flatMap(p => [p.debitId, p.creditId]));
    const covered = accounts.map(a => ({ ...a, coverage: { from: "2026-01-01", to: "2026-12-31" } }));
    expect(findGaps({ candidates: rows.map(r => ({ ...r, paired: ids.has(r.id) })), accounts: covered, windowDays: 4 })).toEqual([]);
    // Positive control: a booked unpaired row naming the covered account IS a gap.
    expect(findGaps({ candidates: [d("gap")], accounts: covered, windowDays: 4 })).toEqual(["gap"]);
  });
  it("two named DBITs: nothing pairs, under every row order", () => {
    for (const input of permutations([d("named-1"), d("named-2"), c()])) expect(plan(input)).toEqual([]);
  });
  it("Friday to Monday within the inclusive window pairs; beyond it does not", () => {
    const rows = [d("named", { resolvedDate: "2026-10-09" }), d("unnamed", { resolvedDate: "2026-10-12", counterpartyNumber: null }),
      c("credit", { resolvedDate: "2026-10-12" })];
    expect(plan(rows, 3)).toEqual([pair("named")]);
    expect(plan(rows, 2)).toEqual([pair("unnamed")]); // Only a lone fit remains: AC21.
  });
  it("is symmetric when the ambiguous side consists of credits", () => {
    expect(plan([d("debit"), c("named"), c("unnamed", { counterpartyNumber: null })])).toEqual([pair("debit", "named")]);
  });
  it("the residual graph still pairs an evidence-backed lone fit under AC21", () => {
    const rows = [d("named"), d("unnamed", { counterpartyNumber: null }), c("named-credit"),
      c("unnamed-credit", { counterpartyNumber: null })];
    // Each side has exactly one number-bearing fit; after extracting it, no evidence remains.
    expect(plan(rows)).toEqual([pair("named", "named-credit")]);
    expect(plan([...rows, d("other-debit", { amountMinor: 700 }), c("other-credit", { amountMinor: 700 })]))
      .toEqual([pair("named", "named-credit"), pair("other-debit", "other-credit")]);
  });
  it("AC24a requires several fits: all-numbered four-row date chain must retain AC24's refusal", () => {
    // Edges: early-debit—early-credit—late-debit—late-credit. Leaves have one fit;
    // both internal nodes have TWO named fits. No node satisfies AC24a's WHEN.
    // Equal counts but not a complete k-to-k block: unchanged AC24 pairs nothing.
    const rows = [d("early-debit", { resolvedDate: "2026-09-07" }), c("early-credit", { resolvedDate: "2026-09-11" }),
      d("late-debit", { resolvedDate: "2026-09-14" }), c("late-credit", { resolvedDate: "2026-09-18" })];
    for (const input of permutations(rows)) expect(plan(input)).toEqual([]);
  });
  it("empty input yields no pairs", () => { expect(plan([])).toEqual([]); });
});

describe("#164 AC24a retains fit and candidate guards", () => {
  it.each<Partial<PairCandidate>>([
    { paired: true }, { brokenByMember: true }, { resolvedDate: "2025-12-31" },
    { status: "HOLD", holdState: "expired" }, { status: "HOLD", holdState: "paired" },
    { status: "HOLD", holdState: null }, { categoryOutsideTotals: true },
    { counterpartyNumber: "PL" + "33".repeat(13), categoryId: "own" },
    { amountMinor: 17544 }, { currency: "EUR" }, { resolvedDate: "2026-09-16" },
  ])("never uses excluded named side %j; unnamed alternatives remain ambiguous", patch => {
    expect(plan([d("excluded", patch), d("unnamed-1", { counterpartyNumber: null }),
      d("unnamed-2", { counterpartyNumber: null }), c()])).toEqual([]);
  });
  it.each<Partial<PairCandidate>>([
    { paired: true }, { brokenByMember: true }, { resolvedDate: "2025-12-31" },
    { status: "HOLD", holdState: "expired" }, { status: "HOLD", holdState: "paired" },
    { categoryOutsideTotals: true }, { counterpartyNumber: "PL" + "33".repeat(13), categoryId: "own" },
  ])("never uses excluded claimant %j", patch => {
    expect(plan([d("named"), d("unnamed", { counterpartyNumber: null }), c("excluded", patch)])).toEqual([]);
  });
  it.each(["debit", "credit"])("AC43: a pending %s participates on exactly the booked terms", side => {
    const pending = { status: "HOLD", holdState: "pending" };
    expect(plan([d("named", side === "debit" ? pending : {}), d("unnamed", { counterpartyNumber: null }),
      c("credit", side === "credit" ? pending : {})])).toEqual([pair("named")]);
  });
});

it("#164 determinism: all 24 row orders and reversed account order, including the failing adversarial graphs", () => {
  const graphs = [
    [d("named"), d("unnamed", { counterpartyNumber: null }), c("named-credit"), c("unnamed-credit", { counterpartyNumber: null })],
    [d("early-debit", { resolvedDate: "2026-09-07" }), c("early-credit", { resolvedDate: "2026-09-11" }),
      d("late-debit", { resolvedDate: "2026-09-14" }), c("late-credit", { resolvedDate: "2026-09-18" })],
  ];
  for (const rows of graphs) {
    const baseline = plan(rows);
    for (const candidates of permutations(rows)) {
      expect(plan(candidates)).toEqual(baseline);
      expect(planOwnTransferPairs({ candidates, accounts: [...accounts].reverse(), ownTransferCategoryIds: new Set(["own"]), windowDays: 4 }))
        .toEqual(baseline);
    }
  }
});

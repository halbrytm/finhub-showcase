/**
 * #181 G1, re-expressed by /cto (2026-10-30): the brief's "stays **and counts**" was /cto's error — the
 * owner's „pin wins” (audit F6) is for a piece recategorised to *poza planem*; a piece outside every total
 * (excluded, paired, or a category with counts_in_totals = false) "no longer counts, and the item screen
 * marks it „nie liczy się”" (budget spec §4.8, `.ai/specs/2026-10-19-budget-2027.md` ~192). The pin stays. `guard-db.test.ts` proves it stays; this file asks whether it counts — in its
 * item's progress, through the real `itemView`, with the row as the loader builds it
 * (`src/lib/transakcje/data.ts` `toListRow` sets `categoryOutsideTotals` from
 * `categories.counts_in_totals = false`). Pure; invented values only.
 */
import { describe, expect, it } from "vitest";

import { entry, pin, row, view } from "../budget-b5b1/fixtures.ts";

describe("G1: an existing pin on a row whose category later stopped counting stays but counts nowhere (spec §4.8)", () => {
  it("control: the same pin on a counting row counts 1234 gr", () => {
    const r = row("pinned", 1234, "DBIT", { resolvedDate: "2027-06-10" });
    const v = view(entry(), { rows: [r], pins: [pin("pinned")], today: "2027-06-20" });
    expect(v.progress).toMatchObject({ kind: "wydatek", spentMinor: 1234 });
  });

  it("the row's category now counts in no total: the pin adds nothing to the item's spending", () => {
    const r = row("pinned", 1234, "DBIT", { resolvedDate: "2027-06-10", categoryOutsideTotals: true });
    const v = view(entry(), { rows: [r], pins: [pin("pinned")], today: "2027-06-20" });
    expect(v.progress).toMatchObject({ kind: "wydatek", spentMinor: 0 });
  });
});

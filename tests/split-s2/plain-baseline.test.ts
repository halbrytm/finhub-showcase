/** Run on a copy of pre-#91 sources to independently record a byte baseline, then compare current. */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { NO_FILTERS, type ListRow } from "../../supabase/functions/_shared/transactions/filter.ts";
import { buildCategoryGroups, buildDayNets, buildPage, buildSummary } from "../../src/lib/transakcje/view.ts";
import { buildMiesiac } from "../../src/lib/miesiac/view.ts";
import type { MonthData } from "../../src/lib/transakcje/data.ts";

it("plain pre-#91 byte baseline for every view figure", () => {
  const rows: ListRow[] = Array.from({ length: 53 }, (_, i) => ({
    id: `invented-${100 - i}`, accountId: "invented", resolvedDate: `2026-09-${i % 2 ? "15" : "16"}`,
    amountMinor: 101 + i, currency: "PLN", direction: i % 3 ? "DBIT" : "CRDT", categoryId: i % 4 ? "food" : null,
    merchantDisplay: "Invented", descriptionRaw: null, categoryIsOwnTransfer: false, excludedFromTotals: i % 5 === 0,
  }));
  const d: MonthData = { rows, pendingIds: [], newIds: [], accounts: [], categories: [{ id: "food", name: "Invented food",
    active: true, isOwnTransfer: false, colorGroup: "neutral" }] };
  const views = [NO_FILTERS, { ...NO_FILTERS, categoryId: "food" }, { ...NO_FILTERS, uncategorised: true }].map(filters => [
    buildSummary(d, filters), buildPage(d, filters, null), buildDayNets(d, filters), buildCategoryGroups(d, filters),
  ]);
  // #95 added `href` and `members` to every Miesiąc figure line (the objects with a `weight`), by design;
  // stripped there only, so the checklist's and uncategorised link's own `href` stay pinned (/cto).
  // #93 added two fields to every drawn row, by design: `split` (null for a plain row) and `listedUnder` (the
  // category the row is listed under). They are left out so the pre-#91 hash still pins every other byte of a
  // plain row's figures (/cto, 2026-10-09, after merging #92/#93; the stripped digest equals the baseline).
  const digest = JSON.stringify(JSON.parse(JSON.stringify([...views, buildMiesiac({ month: d, previous: { ...d, rows: rows.slice(0, 13) },
    connections: [], closed: false, manualItems: [], uploadedAccounts: [], gapCount: 0 }, "2026-09", new Date("2026-10-09T12:00:00Z"))])), function (this: Record<string, unknown>, key, value) {
    // #193 (audit F8) marks an ignored row `outsideTotals: true`, by design; the fixture's every fifth row is ignored.
    return (key === "split" && value === null) || key === "listedUnder" || (key === "outsideTotals" && value === true) ||
      // #210 carries the ignored and paired flags on the row view for the shared uncategorised rule.
      ((key === "excludedFromTotals" || key === "paired") && value === true) ||
      // #229 A adds `txFacts` (direction, amount, currency, for the usage transaction context) to every drawn row, by
      // design; stripped so the pre-#91 hash still pins every other byte (verifier, 2026-11-06).
      key === "txFacts" ||
      ((key === "href" || key === "members") && "weight" in this) ? undefined
      // Package 3 task 2 adds `zakres=miesiac` to every Miesiąc link by design (transaction list spec §4.3);
      // #107 also adds it to the provider query. Its new value is asserted in tests/list-3b-client/month-address.test.ts;
      // strip only that intentional addition, keeping every historical figure pinned.
      : (key === "href" || key === "query") && typeof value === "string" ? value.replace("&zakres=miesiac", "") : value;
  });
  // Derived by running this fixture on eed35ce^ in a copy outside the repository.
  expect(createHash("sha256").update(digest).digest("hex")).toBe("faf31c2d9db6d713a137675212c7042c611d8eab19dfa2598e13198684d3e505");
  for (const path of [process.env.FINHUB_SPLIT_BASELINE_WRITE, process.env.FINHUB_SPLIT_BASELINE_READ]) {
    if (path && !path.startsWith("/private/tmp/finhub-split-s2-")) throw Error("Baseline must be in verifier's throwaway directory");
  }
  if (process.env.FINHUB_SPLIT_BASELINE_WRITE) writeFileSync(process.env.FINHUB_SPLIT_BASELINE_WRITE, digest);
  if (process.env.FINHUB_SPLIT_BASELINE_READ) expect(digest).toBe(readFileSync(process.env.FINHUB_SPLIT_BASELINE_READ, "utf8"));
  expect(buildSummary(d, NO_FILTERS)).toMatchObject({ monthRowCount: 53, listedRowCount: 53 });
});

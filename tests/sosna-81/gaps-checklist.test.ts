// #81 (light tier): tests written by /cto from the Sosna spec AC35–AC38 (§4.6). Invented values only.
import { describe, expect, it } from "vitest";
import { findGaps, type GapAccount } from "../../supabase/functions/_shared/pairs/gaps.ts";
import type { PairCandidate } from "../../supabase/functions/_shared/pairs/match.ts";
import { buildChecklist } from "@/lib/miesiac/view";

const LAZUR = "PL" + "1".repeat(26);
const SOSNA = "PL" + "2".repeat(26);
const THIRD = "PL" + "9".repeat(26);

function row(over: Partial<PairCandidate> = {}): PairCandidate {
  return {
    id: "r1", accountId: "lazur", status: "BOOK", direction: "DBIT", amountMinor: 50000, currency: "PLN",
    resolvedDate: "2026-09-20", categoryId: null, counterpartyNumber: SOSNA, paired: false, brokenByMember: false,
    ...over,
  };
}
function accounts(sosnaTo: string | null): GapAccount[] {
  return [
    { id: "lazur", ownNumber: LAZUR, coverage: { from: "2026-01-01", to: "2026-10-04" } },
    { id: "sosna", ownNumber: SOSNA, coverage: sosnaTo === null ? null : { from: "2026-01-02", to: sosnaTo } },
  ];
}

describe("AC35: a gap waits until the named account's coverage reaches the date plus the window", () => {
  it("is a gap exactly when coverage includes resolved date + window", () => {
    expect(findGaps({ candidates: [row()], accounts: accounts("2026-09-24"), windowDays: 4 })).toEqual(["r1"]);
    expect(findGaps({ candidates: [row()], accounts: accounts("2026-09-23"), windowDays: 4 })).toEqual([]);
    expect(findGaps({ candidates: [row()], accounts: accounts(null), windowDays: 4 })).toEqual([]);
  });
  it("needs a number naming another household account; a third party or its own account is no gap", () => {
    expect(findGaps({ candidates: [row({ counterpartyNumber: THIRD })], accounts: accounts("2026-10-01"), windowDays: 4 })).toEqual([]);
    expect(findGaps({ candidates: [row({ counterpartyNumber: null })], accounts: accounts("2026-10-01"), windowDays: 4 })).toEqual([]);
    expect(findGaps({ candidates: [row({ counterpartyNumber: LAZUR })], accounts: accounts("2026-10-01"), windowDays: 4 })).toEqual([]);
  });
  it("never counts a paired, broken, held or pre-2026 row", () => {
    for (const over of [{ paired: true }, { brokenByMember: true }, { status: "HOLD" }, { resolvedDate: "2025-12-31" }]) {
      expect(findGaps({ candidates: [row(over)], accounts: accounts("2026-10-01"), windowDays: 4 })).toEqual([]);
    }
  });
  it("has no gaps while the window is not set (pairing not set up)", () => {
    expect(findGaps({ candidates: [row()], accounts: accounts("2026-10-01"), windowDays: null })).toEqual([]);
  });
});

const base = { connections: [], uncategorisedCount: 0, pendingHoldCount: 0, manualItems: [], month: "2026-09", now: new Date("2026-10-04T10:00:00Z") };
const upload = (name: string, dataThrough: string) => ({
  accountId: name, name, balanceMinor: 0, balanceAsOf: dataThrough, dataThrough,
  // Inside September: #200 also ticks a month once a file was uploaded after it (tests/sosna-200); here only „dane do” decides.
  lastUploadedAt: "2026-09-29T10:00:00Z", lastUploadedBy: "Ty",
});

describe("AC36/AC37: the checklist items", () => {
  it("names each uploaded account with dane do {d.mm}, ticked on or after the month's last day", () => {
    const items = buildChecklist({ ...base, uploadedAccounts: [upload("Sosna A", "2026-09-30"), upload("Sosna B", "2026-09-03")] })
      .filter((i) => i.key === "upload-data");
    expect(items.map((i) => [i.title, i.complete, i.note])).toEqual([
      ["Sosna A: dane do 30.09", true, null],
      ["Sosna B: dane do 3.09", false, "wgraj plik za wrzesień"],
    ]);
  });
  it("has no per-account item without uploaded accounts", () => {
    expect(buildChecklist(base).filter((i) => i.key === "upload-data")).toEqual([]);
  });
  it("counts gaps, ticked at zero, linking to exactly those rows when there are some", () => {
    const none = buildChecklist({ ...base, gapCount: 0 }).find((i) => i.key === "gaps");
    expect(none).toMatchObject({ title: "Przelewy własne bez drugiej strony: 0", complete: true, href: null });
    const two = buildChecklist({ ...base, gapCount: 2 }).find((i) => i.key === "gaps");
    expect(two?.title).toBe("Przelewy własne bez drugiej strony: 2");
    expect(two?.complete).toBe(false);
    expect(two?.href).toMatch(/^\/transakcje\?.*miesiac=2026-09.*bez-pary=1|^\/transakcje\?.*bez-pary=1.*miesiac=2026-09/);
  });
});

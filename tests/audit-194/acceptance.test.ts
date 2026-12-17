import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ListRow } from "../../supabase/functions/_shared/transactions/filter.ts";
import { categoryFlagsMap, toListRow, type MonthData } from "../../src/lib/transakcje/data.ts";
import type { HomeData } from "../../src/lib/home/data.ts";

// #194 (audit F23, F31), light tier: /cto's tests from the brief's criteria C4 and C7. Invented values only.

const state = vi.hoisted(() => ({ code: null as string | null }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ rpc: async () => ({ error: state.code === null ? null : { code: state.code } }) }),
}));
const { performLinkPair } = await import("../../src/lib/pairs/write.ts");
const SAVE_FAILED = "Nie udało się zapisać — spróbuj ponownie";
const { buildLists } = await import("../../src/lib/home/view.ts");

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

describe("C4 (F23): pairing refusals a retry cannot cure are said in their own words", () => {
  beforeEach(() => vi.spyOn(console, "error").mockImplementation(() => {}));
  it.each([
    ["PR015", "podzielona"],
    ["PR012", "sprzed 2026"],
    ["PR008", "bez konta"],
  ])("%s names its reason, not „spróbuj ponownie”", async (code, words) => {
    state.code = code;
    const outcome = await performLinkPair({ transactionId: A, otherId: B });
    expect(outcome.ok).toBe(false);
    const error = (outcome as { error: string }).error;
    expect(error).toContain(words);
    expect(error).not.toBe(SAVE_FAILED);
    expect(error).not.toContain("spróbuj ponownie");
  });
  it("an unknown failure is still the save-failed message", async () => {
    state.code = "XX000";
    expect(await performLinkPair({ transactionId: A, otherId: B })).toEqual({ ok: false, error: SAVE_FAILED });
  });
});

describe("C7 (F31): Home's day headers carry the year for a day in an earlier year", () => {
  const categories: MonthData["categories"] = [];
  const flags = categoryFlagsMap(categories);
  const row = (id: string, date: string): ListRow => toListRow({
    id, account_id: "account-a", transaction_date_resolved: date, amount_minor: 1000, currency: "PLN", direction: "DBIT",
    category_id: null, excluded_from_totals: false, description_raw: null, merchant_display: `Invented ${id}`,
    transaction_split_parts: [],
  }, flags);
  function lists(today: string, yesterday: string, recent: ListRow[], earlierNew: ListRow[]) {
    const data: MonthData = { rows: [...recent, ...earlierNew], categories, accounts: [], pendingIds: [], newIds: [] };
    const home: HomeData = { now: new Date(`${today}T12:00:00Z`), today, yesterday, data, recent, earlierNew,
      connections: [], accounts: [], manualItems: [] } as never;
    return buildLists(home);
  }
  it("in January, a December day of the window and an earlier new December day say 2026; this year's do not", () => {
    const view = lists("2027-01-05", "2027-01-04", [row("w", "2027-01-02"), row("d", "2026-12-31")], [row("e", "2026-12-20")]);
    const label = (date: string) => [...view.week, ...view.earlier].find((day) => day.date === date)?.label ?? "";
    expect(label("2026-12-31")).toMatch(/2026$/);
    expect(label("2026-12-20")).toMatch(/2026$/);
    expect(label("2027-01-02")).not.toBe("");
    expect(label("2027-01-02")).not.toMatch(/202\d/);
  });
  it("within one year nothing changes", () => {
    const view = lists("2026-06-15", "2026-06-14", [row("w", "2026-06-12")], [row("e", "2026-05-01")]);
    expect([...view.week, ...view.earlier].map((day) => day.label).join("|")).not.toMatch(/2026/);
  });
});

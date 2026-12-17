/**
 * Job 5 AC12 and AC15 through the app's own readers (#102: moved from tests/e2e/holds-visibility.spec.ts,
 * which compared rendered pages in a shared database). Under a real member session:
 *   - a paired or an expired hold changes nothing any screen is given: the list and its pages, every
 *     filter, the totals, the by-category view, "Wszystkie bez kategorii", Miesiąc's figures and checklist;
 *   - a category only a paired or expired hold carries never enters Najczęstsze; one a pending hold
 *     carries does;
 *   - the checklist counts exactly the month's pending holds, in the agreed words at N = 0…22.
 * Invented rows only; the database is put back as it was.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  bankRow, category, connect, dropUsers, realUser, seedBank, snapshotPublic, type Bank, type RealUser,
} from "../support/real-household.ts";
import { applyFilters } from "../../supabase/functions/_shared/transactions/filter.ts";

const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
import { loadMonth } from "../../src/lib/transakcje/data.ts";
import { parseListQuery } from "../../src/lib/transakcje/query.ts";
import { buildCategoryGroups, buildPage, buildSummary } from "../../src/lib/transakcje/view.ts";
import { loadMiesiac } from "../../src/lib/miesiac/data.ts";
import { buildChecklist, buildMiesiac, pendingHoldsTitle } from "../../src/lib/miesiac/view.ts";
import { loadDrawer } from "../../src/lib/transakcje/drawer.ts";

const now = new Date("2026-10-13T10:00:00Z");
const sql = connect();
let restore: () => Promise<void>;
let member: RealUser;
let bank: Bank;
let fixtureCategory: string;
beforeAll(async () => {
  restore = await snapshotPublic(sql);
  member = await realUser(sql, { member: true, totp: true });
  state.client = member.client;
  bank = await seedBank(sql, "Invented Hold Bank");
  fixtureCategory = await category(sql, "Invented hold fixture category");
}, 60_000);
afterAll(async () => {
  try { if (restore) await restore(); }
  finally { if (member) await dropUsers(sql, [member.id]); await sql.end({ timeout: 5 }); }
});

/** Everything Transakcje and Miesiąc are given for `month`, under each filter the e2e test visited. */
async function screens(month: string, label: string) {
  const views: Record<string, unknown> = {};
  for (const [name, params] of Object.entries({
    plain: { miesiac: month },
    uncategorised: { miesiac: month, bez: "1" },
    account: { miesiac: month, konto: bank.accountId },
    category: { miesiac: month, kategoria: fixtureCategory },
    search: { miesiac: month, q: label },
  })) {
    const { filters } = parseListQuery(params, now);
    const data = await loadMonth(month);
    views[name] = {
      page: buildPage(data, filters, null),
      summary: buildSummary(data, filters),
      groups: buildCategoryGroups(data, filters),
      allUncategorised: applyFilters(data.rows, { ...filters, uncategorised: true }).map((row) => row.id),
      pending: data.pendingIds,
    };
  }
  views.miesiac = buildMiesiac(await loadMiesiac(month), month, now);
  return JSON.parse(JSON.stringify(views)) as unknown;
}

describe("AC12 — paired and expired holds are on no screen", () => {
  it("every list, page, filter, total, group, selection, figure and checklist of the month is exactly as without them", async () => {
    const label = "Invented AC12 only holds";
    await bankRow(sql, bank, "Invented February booked", { date: "2026-02-10", categoryId: fixtureCategory, amount: 4321 });
    await bankRow(sql, bank, "Invented February open", { date: "2026-02-11" });
    const before = await screens("2026-02", label);
    for (const [index, shape] of [
      { holdState: "paired" as const, amount: 800002, direction: "CRDT" as const, categoryId: fixtureCategory },
      { holdState: "expired" as const, amount: 700003, direction: "DBIT" as const },
      { holdState: "paired" as const, amount: 900001, direction: "DBIT" as const },
      { holdState: "expired" as const, amount: 600004, direction: "DBIT" as const, categoryId: fixtureCategory, excluded: true },
      { holdState: "expired" as const, amount: 500005, direction: "CRDT" as const, categoryId: fixtureCategory },
    ].entries()) {
      await bankRow(sql, bank, `${label}-${index}`, { date: "2026-02-15", status: "HOLD", ...shape });
    }
    // The control: a pending hold of the same shape does change what the screens are given.
    expect(await screens("2026-02", label)).toEqual(before);
    await bankRow(sql, bank, `${label}-pending`, { date: "2026-02-15", status: "HOLD", amount: 100 });
    expect(await screens("2026-02", label)).not.toEqual(before);
  });
});

describe("AC12 — Najczęstsze counts what is listed", () => {
  it("a category only a paired or an expired hold carries never enters Najczęstsze; one only a pending hold carries does", async () => {
    const day = "2026-10-05";
    const opened = await bankRow(sql, bank, "Invented drawer row", { date: day });
    const baseline = await category(sql, "Invented frequent baseline");
    await bankRow(sql, bank, "Invented baseline use", { date: day, categoryId: baseline });
    const paired = await category(sql, "Invented paired-only");
    const expired = await category(sql, "Invented expired-only");
    const pending = await category(sql, "Invented pending-only");
    await bankRow(sql, bank, "Invented paired use", { date: day, status: "HOLD", holdState: "paired", categoryId: paired });
    await bankRow(sql, bank, "Invented expired use", { date: day, status: "HOLD", holdState: "expired", categoryId: expired });
    let frequent = (await loadDrawer(opened, now))!.frequent;
    expect(frequent).toContain(baseline);
    expect(frequent).not.toContain(paired);
    expect(frequent).not.toContain(expired);
    expect(frequent).not.toContain(pending);
    await bankRow(sql, bank, "Invented pending use", { date: day, status: "HOLD", categoryId: pending });
    frequent = (await loadDrawer(opened, now))!.frequent;
    expect(frequent).toContain(pending);
    expect(frequent).not.toContain(paired);
    expect(frequent).not.toContain(expired);
  });
});

describe("AC15 — the checklist counts the month's pending holds", () => {
  it("in the agreed words at N = 0, 1, 2, 5, 12, 22, ticked only at 0", () => {
    const expected: [number, string][] = [
      [0, "0 płatności oczekuje na zaksięgowanie"],
      [1, "1 płatność oczekuje na zaksięgowanie"],
      [2, "2 płatności oczekują na zaksięgowanie"],
      [5, "5 płatności oczekuje na zaksięgowanie"],
      [12, "12 płatności oczekuje na zaksięgowanie"],
      [22, "22 płatności oczekują na zaksięgowanie"],
    ];
    for (const [count, words] of expected) {
      expect(pendingHoldsTitle(count), `N = ${count}`).toBe(words);
      const item = buildChecklist({
        connections: [], uncategorisedCount: 0, pendingHoldCount: count, manualItems: [], month: "2026-03", now,
      }).find((entry) => entry.key === "pending-holds");
      expect(item, `N = ${count}`).toMatchObject({ title: words, complete: count === 0 });
    }
  });

  it("counts the month's pending holds — the first and last day and an excluded one included — and not its paired or expired holds or a pending hold a day either side", async () => {
    await bankRow(sql, bank, "Invented noise paired", { date: "2026-03-10", status: "HOLD", holdState: "paired" });
    await bankRow(sql, bank, "Invented noise expired", { date: "2026-03-10", status: "HOLD", holdState: "expired" });
    await bankRow(sql, bank, "Invented noise February", { date: "2026-02-28", status: "HOLD" });
    await bankRow(sql, bank, "Invented noise April", { date: "2026-04-01", status: "HOLD" });
    await bankRow(sql, bank, "Invented noise booked", { date: "2026-03-10", categoryId: fixtureCategory });
    const checklistTitle = async () => buildMiesiac(await loadMiesiac("2026-03"), "2026-03", now);
    expect((await loadMonth("2026-03")).pendingIds).toEqual([]);
    expect(JSON.stringify(await checklistTitle())).toContain("0 płatności oczekuje na zaksięgowanie");
    const counted = [
      await bankRow(sql, bank, "Invented pending first", { date: "2026-03-01", status: "HOLD", categoryId: fixtureCategory }),
      await bankRow(sql, bank, "Invented pending last", { date: "2026-03-31", status: "HOLD", categoryId: fixtureCategory }),
      await bankRow(sql, bank, "Invented pending excluded", { date: "2026-03-15", status: "HOLD", categoryId: fixtureCategory, excluded: true }),
    ];
    expect((await loadMonth("2026-03")).pendingIds.sort()).toEqual(counted.sort());
    expect(JSON.stringify(await checklistTitle())).toContain("3 płatności oczekują na zaksięgowanie");
  });
});

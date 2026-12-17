/**
 * Job 4 Kategorie (#102: moved from tests/e2e/kategorie.spec.ts), through the screen's own reader and
 * its deactivate write under a real member session:
 *   - §4.1/§9: a category's counts are of the transactions a member can see; a paired or an expired hold
 *     never counts;
 *   - fix #49: a category's pair count is right when it sits behind more than 1000 other pairs;
 *   - fix #49: a deactivation whose "forget" is not a plain true/false, or forgets AND moves, writes nothing.
 * Invented data only; the database is put back as it was.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  bankRow, category, connect, dropUsers, realUser, seedBank, snapshotPublic, type RealUser,
} from "../support/real-household.ts";

const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
import { loadCategories } from "../../src/lib/categories/data.ts";
import { performDeactivate } from "../../src/lib/categories/manage.ts";

const now = new Date("2026-10-13T10:00:00Z");
const sql = connect();
let restore: () => Promise<void>;
let member: RealUser;
beforeAll(async () => {
  restore = await snapshotPublic(sql);
  member = await realUser(sql, { member: true, totp: true });
  state.client = member.client;
}, 60_000);
afterAll(async () => {
  try { if (restore) await restore(); }
  finally { if (member) await dropUsers(sql, [member.id]); await sql.end({ timeout: 5 }); }
});
const entry = async (id: string) => (await loadCategories(now)).entries.find((e) => e.id === id)!;

describe("Kategorie counts", () => {
  it("a category's month and year counts take its visible row and leave out its paired and expired holds", async () => {
    const bank = await seedBank(sql, "Invented Kategorie Bank");
    const counted = await category(sql, "Invented counted");
    await bankRow(sql, bank, "Invented visible", { date: "2026-10-02", categoryId: counted });
    await bankRow(sql, bank, "Invented paired", { date: "2026-10-02", status: "HOLD", holdState: "paired", categoryId: counted });
    await bankRow(sql, bank, "Invented expired", { date: "2026-10-02", status: "HOLD", holdState: "expired", categoryId: counted });
    expect(await entry(counted)).toMatchObject({ monthCount: 1, yearCount: 1 });
    // The control: a pending hold is a visible row, and counts.
    await bankRow(sql, bank, "Invented pending", { date: "2026-10-03", status: "HOLD", categoryId: counted });
    expect(await entry(counted)).toMatchObject({ monthCount: 2, yearCount: 2 });
  });

  it("a category behind 1000 earlier pairs still shows its own two", async () => {
    const filler = await category(sql, "Invented paging filler");
    const late = await category(sql, "Invented paging late");
    await sql`insert into public.merchant_categories (id, merchant_key, category_id, origin)
      select ('00000000-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid, 'Invented filler ' || g, ${filler}::uuid, 'import'
      from generate_series(1, 1000) g`;
    await sql`insert into public.merchant_categories (id, merchant_key, title_key, category_id, origin) values
      ('ffffffff-ffff-4fff-8fff-fffffffffffe', 'Invented duplicate', 'TITLE A', ${late}, 'import'),
      ('ffffffff-ffff-4fff-8fff-ffffffffffff', 'Invented duplicate', 'TITLE B', ${late}, 'import')`;
    expect((await entry(late)).pairCount).toBe(2);
    expect((await entry(filler)).pairCount).toBe(1000);
  }, 60_000);
});

describe("Kategorie deactivate", () => {
  it("a malformed forget, or a forget with a move, writes nothing; the plain forms do what they say (the control)", async () => {
    const source = await category(sql, "Invented forged source");
    const target = await category(sql, "Invented forged target");
    await sql`insert into public.merchant_categories (merchant_key, category_id, origin) values ('Invented forged pair', ${source}, 'import')`;
    const stateOf = async () => ({
      active: (await sql`select active from public.categories where id = ${source}`)[0]!.active,
      pair: (await sql`select category_id from public.merchant_categories where merchant_key = 'Invented forged pair'`)[0]?.category_id ?? null,
    });
    // #180 S1 re-expression: every input carries the count the sheet showed (1), so each one is refused
    // for its own defect, not merely for a missing count.
    for (const input of [
      { id: source, moveTo: target, forget: true, expectedPairCount: 1 },
      { id: source, moveTo: null, forget: "true", expectedPairCount: 1 },
      { id: source, moveTo: null, forget: 1, expectedPairCount: 1 },
      { id: source, moveTo: null, expectedPairCount: 1 },
      { id: source, moveTo: "not-a-uuid", forget: false, expectedPairCount: 1 },
    ]) {
      expect(await performDeactivate(input), JSON.stringify(input)).toMatchObject({ ok: false, error: expect.stringContaining("Nie udało się zapisać") });
      expect(await stateOf(), JSON.stringify(input)).toEqual({ active: true, pair: source });
    }
    expect(await performDeactivate({ id: source, moveTo: target, forget: false, expectedPairCount: 1 })).toEqual({ ok: true });
    expect(await stateOf()).toEqual({ active: false, pair: target });
  });
});

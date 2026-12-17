/**
 * Soft close AC8 (#102: moved from tests/e2e/soft-close.spec.ts): "zmienione=1" filters a CLOSED month to
 * the rows changed after it was closed, and is ignored for an open month, which then lists all its rows.
 * Through the list's own query parser and loader under a real member session.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  bankRow, connect, dropUsers, realUser, seedBank, snapshotPublic, type RealUser,
} from "../support/real-household.ts";

const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
import { loadMonth } from "../../src/lib/transakcje/data.ts";
import { parseListQuery } from "../../src/lib/transakcje/query.ts";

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

describe("soft close AC8 — the changed-after-close filter", () => {
  it("is ignored for an open month: every row is listed; the same month once closed lists only rows changed since", async () => {
    const bank = await seedBank(sql, "Invented Soft Bank");
    const rows = [await bankRow(sql, bank, "Invented one", { date: "2026-01-10" }), await bankRow(sql, bank, "Invented two", { date: "2026-01-11" })];
    const query = parseListQuery({ miesiac: "2026-01", zmienione: "1" }, new Date("2026-10-13T10:00:00Z"));
    expect(query.changed).toBe(true);
    const listed = async () => (await loadMonth(query.month, { changedAfterClose: query.changed })).rows.map((row) => row.id).sort();
    expect(await listed()).toEqual([...rows].sort());
    await sql`insert into public.closed_months (month, closed_by) values ('2026-01-01', ${member.id})`;
    expect(await listed(), "the control: closed, nothing changed since").toEqual([]);
    const late = await bankRow(sql, bank, "Invented late", { date: "2026-01-12" });
    expect(await listed()).toEqual([late]);
  });
});

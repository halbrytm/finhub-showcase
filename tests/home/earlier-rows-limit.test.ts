/**
 * Job 2 Home AC8 (#102: moved from tests/e2e/home.spec.ts): more than 100 earlier new rows are all
 * behind the earlier button — counted in its words, each listed exactly once — with no page limit in
 * between. Through Home's own loader and view under a real member session.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  connect, dropUsers, realUser, seedBank, snapshotPublic, type RealUser,
} from "../support/real-household.ts";

const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
import { loadHome } from "../../src/lib/home/data.ts";
import { buildLists } from "../../src/lib/home/view.ts";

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

describe("Home AC8 — the earlier button over more than 100 new rows", () => {
  it("105 new rows from before the seven days: the button says 105 and the earlier days hold each of them once", async () => {
    const bank = await seedBank(sql, "Invented Earlier Bank");
    // A baseline before the rows arrive, so every one of them is new to this member.
    await sql`insert into public.member_seen (user_id, baseline, seen_at)
      values (${member.id}, clock_timestamp() - interval '1 minute', clock_timestamp() - interval '1 minute')`;
    const earlier = new Date(Date.now() - 10 * 86_400_000).toISOString().slice(0, 10);
    await sql`insert into public.transactions
      (account_id, entry_reference, booking_date, transaction_date_resolved, status, amount_minor, currency, direction,
       raw_payload_id, merchant_display)
      select ${bank.accountId}, 'invented-earlier-' || lpad(n::text, 3, '0'), ${earlier}::date, ${earlier}::date, 'BOOK', 1,
        'PLN', 'DBIT', ${bank.rawPayloadId}, 'Invented earlier ' || lpad(n::text, 3, '0')
      from generate_series(1, 105) as n`;
    const lists = buildLists(await loadHome());
    expect(lists.earlierCount).toBe(105);
    expect(lists.earlierButton).toBe("Pokaż 105 nowych z wcześniejszych dni");
    const ids = lists.earlier.flatMap((day) => day.rows.map((row) => row.id));
    expect(ids).toHaveLength(105);
    expect(new Set(ids).size).toBe(105);
    // None of them is also drawn in the seven days.
    const recent = [lists.today, lists.yesterday, ...lists.week].flatMap((day) => day.rows.map((row) => row.id));
    expect(recent.filter((id) => ids.includes(id))).toEqual([]);
  });
});

/**
 * Job 1 AC34 and job 5 AC15 at the server (#102: moved from the e2e close and holds-visibility specs).
 * Closing a past month without "Zamknij mimo to" is checked against what the database holds at that
 * moment, not against the screen's copy of the checklist: a request that says nothing of a confirmation
 * (a tampered one, or a stale screen) closes nothing while something is missing, and answers with
 * exactly what is missing — a pending hold the screen never saw included. The close is made as
 * Miesiąc's action makes it, under a real member session.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  bankRow, category, connect, dropUsers, realUser, seedBank, snapshotPublic, type Bank, type RealUser,
} from "../support/real-household.ts";

const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
import { performClose } from "../../src/lib/month-lock/closing.ts";

const now = new Date("2026-10-13T10:00:00Z");
const sql = connect();
let restore: () => Promise<void>;
let member: RealUser;
let bank: Bank;
let done: string;
beforeAll(async () => {
  restore = await snapshotPublic(sql);
  member = await realUser(sql, { member: true, totp: true });
  state.client = member.client;
  bank = await seedBank(sql, "Invented Close Bank");
  done = await category(sql, `Invented done ${crypto.randomUUID().slice(0, 8)}`);
  // Every manual item up to date, so only what each test leaves out can be missing.
  await sql`insert into public.manual_balances (item_id, as_of, amount_minor, entered_by)
    select id, '2026-10-01', 0, ${member.id} from public.manual_items where archived_at is null`;
}, 60_000);
afterAll(async () => {
  try { if (restore) await restore(); }
  finally { if (member) await dropUsers(sql, [member.id]); await sql.end({ timeout: 5 }); }
});
const closed = async (month: string) => (await sql`select 1 from public.closed_months where month = ${`${month}-01`}`).length;
const titles = (outcome: Awaited<ReturnType<typeof performClose>>) =>
  outcome.ok === false && outcome.kind === "confirm" ? outcome.missing.map((item) => item.title) : outcome;

describe("AC34 — a close that does not confirm is re-checked by the server", () => {
  it("bank data short of the month's end and one uncategorised row: nothing closed, exactly those two named; a confirmed close then closes", async () => {
    await sql`update public.bank_connections set last_successful_sync_at = null where id = ${bank.connectionId}`;
    await bankRow(sql, bank, "Invented missing", { date: "2026-03-12" });
    for (const input of [{ month: "2026-03" }, { month: "2026-03", confirmed: false }, { month: "2026-03", confirmed: "true" }]) {
      expect(titles(await performClose(input, now)), JSON.stringify(input)).toEqual(["Dane z banków do 31.03", "1 transakcja bez kategorii"]);
      expect(await closed("2026-03")).toBe(0);
    }
    expect(await performClose({ month: "2026-03", confirmed: true }, now)).toEqual({ ok: true });
    expect(await closed("2026-03")).toBe(1);
  });
});

describe("job 5 AC15 — the server's re-check counts a pending hold the screen did not see", () => {
  it("a month with every item ticked closes at once; the same month with a late pending hold asks first and names only that hold", async () => {
    await sql`update public.bank_connections set last_successful_sync_at = ${now} where id = ${bank.connectionId}`;
    await bankRow(sql, bank, "Invented May booked", { date: "2026-05-10", categoryId: done });
    expect(await performClose({ month: "2026-05" }, now), "the control: nothing missing").toEqual({ ok: true });
    expect(await closed("2026-05")).toBe(1);

    await bankRow(sql, bank, "Invented April booked", { date: "2026-04-10", categoryId: done });
    await bankRow(sql, bank, "Invented late pending", { date: "2026-04-20", status: "HOLD", categoryId: done });
    expect(titles(await performClose({ month: "2026-04" }, now))).toEqual(["1 płatność oczekuje na zaksięgowanie"]);
    expect(await closed("2026-04")).toBe(0);
    expect(await performClose({ month: "2026-04", confirmed: true }, now)).toEqual({ ok: true });
    expect(await closed("2026-04")).toBe(1);
  });
});

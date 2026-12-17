/**
 * Job 3 §4.4 AC10/AC11 through Połączenia's own reader (#102: moved from tests/e2e/polaczenia.spec.ts).
 *   - "Konta": each connection lists its own accounts by the app's names ("Lazur", "Lazur · karta"),
 *     never another connection's and never the bank's holder name;
 *   - "Ostatnia": the bank rows a member can see that were inserted inside the last run's start–finish
 *     window — a pending hold counts; an expired or paired hold, a cash entry and a row a second outside
 *     the window do not — in the spec's inflected words.
 * Under a real member session; invented rows only; the database is put back as it was.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  bankRow, connect, dropUsers, realUser, seedBank, snapshotPublic, type RealUser,
} from "../support/real-household.ts";
import { lastRunLine } from "../../supabase/functions/_shared/health/labels.ts";

const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
import { loadConnectionsData } from "../../src/lib/health/data.ts";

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

async function connection(bank: string, status: "active" | "expired", createdHoursAgo: number) {
  const [row] = await sql<{ id: string }[]>`insert into public.bank_connections
    (institution_name, eb_session_id, consent_valid_until, status, created_at, last_successful_sync_at)
    values (${bank}, ${`invented-${crypto.randomUUID()}`}, now() + interval '90 days', ${status},
      now() - ${createdHoursAgo} * interval '1 hour', now() - interval '1 hour') returning id`;
  return row!.id;
}
async function account(connectionId: string, kind: "current" | "card") {
  await sql`insert into public.accounts (connection_id, eb_account_uid, name, currency, kind)
    values (${connectionId}, ${`invented-${crypto.randomUUID()}`}, 'Invented Holder Name', 'PLN', ${kind})`;
}

describe("AC10 Konta — each connection's own accounts, by the app's names", () => {
  it("a renewed Lazur, a Orbita and an empty bank: no account of another connection, no holder name; a second account joins its own connection", async () => {
    const oldLazur = await connection("Lazur", "expired", 48);
    await account(oldLazur, "card");
    const lazur = await connection("Lazur", "active", 1);
    await account(lazur, "current");
    const orbita = await connection("Orbita", "active", 1);
    await account(orbita, "current");
    const empty = await connection("Invented Empty Bank", "active", 1);
    let data = await loadConnectionsData();
    expect(data.accountNames.get(lazur)).toEqual(["Lazur"]);
    expect(data.accountNames.get(oldLazur)).toEqual(["Lazur · karta"]);
    expect(data.accountNames.get(orbita)).toEqual(["Orbita"]);
    expect(data.accountNames.get(empty) ?? []).toEqual([]);
    expect(JSON.stringify([...data.accountNames.values()])).not.toContain("Invented Holder Name");
    await account(lazur, "card");
    data = await loadConnectionsData();
    expect([...data.accountNames.get(lazur)!].sort()).toEqual(["Lazur", "Lazur · karta"]);
    expect(data.accountNames.get(orbita)).toEqual(["Orbita"]);
  });
});

describe("AC11 Ostatnia — visible bank rows inserted inside the last run's window", () => {
  it("counts a bank row and a pending hold inside the window, nothing else; inflects 1, 2 and 5", async () => {
    const bank = await seedBank(sql, "Invented Run Bank");
    const start = new Date("2026-10-13T05:00:00Z"); // 7:00 in Warsaw
    const finish = new Date(start.getTime() + 10 * 60_000);
    const now = new Date("2026-10-13T10:00:00Z");
    const older = new Date(start.getTime() - 26 * 3_600_000);
    await sql`insert into public.sync_runs (started_at, finished_at, status) values (${older}, ${new Date(older.getTime() + 600_000)}, 'completed')`;
    await bankRow(sql, bank, "Invented older run's row", { insertedAt: new Date(older.getTime() + 60_000) });
    await sql`insert into public.sync_runs (started_at, finished_at, status) values (${start}, ${finish}, 'completed')`;
    const inside = (minutes: number) => new Date(start.getTime() + minutes * 60_000);
    await bankRow(sql, bank, "Invented counted", { insertedAt: inside(1) });
    const pending = await bankRow(sql, bank, "Invented pending", { insertedAt: inside(9), status: "HOLD" });
    await bankRow(sql, bank, "Invented expired", { insertedAt: inside(2), status: "HOLD", holdState: "expired" });
    const paired = await bankRow(sql, bank, "Invented paired", { insertedAt: inside(3), status: "HOLD", holdState: "paired" });
    await sql`update public.transactions set inserted_at = '2000-01-01T00:00:00Z' where id = (select paired_with from public.transactions where id = ${paired})`;
    const [cashCategory] = await sql<{ id: string }[]>`insert into public.categories (name) values ('Invented run cash') returning id`;
    await sql`insert into public.transactions (origin, status, currency, transaction_date_resolved, amount_minor, direction,
      merchant_display, category_id, category_source, inserted_at)
      values ('manual', 'BOOK', 'PLN', '2026-01-05', 500, 'DBIT', 'Invented cash', ${cashCategory!.id}, 'manual', ${inside(4)})`;
    await bankRow(sql, bank, "Invented after", { insertedAt: new Date(finish.getTime() + 1_000) });
    await bankRow(sql, bank, "Invented before", { insertedAt: new Date(start.getTime() - 1_000) });
    const line = async () => {
      const { lastRun } = await loadConnectionsData();
      expect(lastRun?.startedAt && new Date(lastRun.startedAt).getTime()).toBe(start.getTime());
      return lastRunLine({ startedAt: lastRun!.startedAt, newBankRows: lastRun!.newBankRows, now });
    };
    expect(await line()).toBe("dziś 7:00 · 2 nowe transakcje");
    await sql`delete from public.transactions where id = ${pending}`;
    expect(await line()).toBe("dziś 7:00 · 1 nowa transakcja");
    for (const minute of [5, 6, 7, 8]) await bankRow(sql, bank, `Invented counted ${minute}`, { insertedAt: inside(minute) });
    expect(await line()).toBe("dziś 7:00 · 5 nowych transakcji");
  });
});

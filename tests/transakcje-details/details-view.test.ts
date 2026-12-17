/**
 * Job 2 details AC22/AC23/§4.4 (#102: moved from tests/e2e/details.spec.ts): where the merchant's name
 * came from, the bank's whole description as it sent it, who the counterparty is, and where the category
 * came from (dated by the row's latest category change), as the details screen is given them. Read
 * through the app's own loader under a real member session. Expected words are the spec's.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  bankRow, category, connect, dropUsers, realUser, seedBank, snapshotPublic, type Bank, type RealUser,
} from "../support/real-household.ts";

const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
import { loadDetails } from "../../src/lib/transakcje/details.ts";

const sql = connect();
let restore: () => Promise<void>;
let member: RealUser;
let bank: Bank;
beforeAll(async () => {
  restore = await snapshotPublic(sql);
  member = await realUser(sql, { member: true, totp: true });
  state.client = member.client;
  bank = await seedBank(sql, "Invented Details Bank");
}, 60_000);
afterAll(async () => {
  try { if (restore) await restore(); }
  finally { if (member) await dropUsers(sql, [member.id]); await sql.end({ timeout: 5 }); }
});

describe("details AC22/AC23/§4.4", () => {
  it("a counterparty-named row: the bank gave the name, the counterparty is that name, the category is from merchant memory, the description is the bank's, untrimmed", async () => {
    const memory = await category(sql, "Invented memory category");
    const id = await bankRow(sql, bank, "Invented bank name", {
      date: "2026-05-01", merchantSource: "counterparty", description: "  Bank line 1\nBank line 2  ",
      categoryId: memory, categorySource: "merchant",
    });
    expect(await loadDetails(id)).toMatchObject({
      merchantSource: "nazwa podana przez bank",
      counterparty: "Invented bank name",
      provenance: "z pamięci sprzedawcy", // #205 short form (was „Z pamięci sprzedawcy”)
      bankDescription: "  Bank line 1\nBank line 2  ",
      ownTransferCategory: null,
    });
  });

  it("a description-named row in an own-transfer category set at import: named from the description, set by hand, and the own-transfer category named", async () => {
    const own = await category(sql, "Invented own transfer category", { own: true });
    const id = await bankRow(sql, bank, "Invented parsed name", {
      date: "2026-05-01", merchantSource: "description", description: "Invented card line", categoryId: own, categorySource: "import",
    });
    expect(await loadDetails(id)).toMatchObject({
      merchantSource: "nazwa z opisu transakcji",
      counterparty: null,
      provenance: "ręcznie", // #205 short form (was „Ustawiona ręcznie”)
      ownTransferCategory: "Invented own transfer category",
    });
  });

  it("a category set by hand is dated by the row's latest category change, on the Warsaw calendar", async () => {
    const memory = await category(sql, "Invented later category");
    const id = await bankRow(sql, bank, "Invented manual", { date: "2026-05-01", categoryId: memory, categorySource: "manual" });
    await sql`update public.activity_log set at = '2026-04-29T22:30:00Z' where entity = 'transaction' and entity_id = ${id}`;
    await sql`insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source, at)
      values (${member.id}, 'transaction', ${id}, 'update', 'category_id', null, ${sql.json(memory)}, 'manual', '2026-04-30T22:30:00Z')`;
    expect((await loadDetails(id))?.provenance).toBe("ręcznie · 1 maj"); // #205 short form (was „Ustawiona ręcznie 1 maj”)
  });

  it("an uncategorised row has no provenance; a cash entry has neither a name source nor a bank description", async () => {
    const plain = await bankRow(sql, bank, "Invented no category", { date: "2026-05-01" });
    expect((await loadDetails(plain))?.provenance).toBeNull();
    const cat = await category(sql, "Invented cash category");
    const [cash] = await sql<{ id: string }[]>`insert into public.transactions
      (origin, status, currency, transaction_date_resolved, amount_minor, direction, merchant_display, category_id, category_source, created_by)
      values ('manual', 'BOOK', 'PLN', '2026-04-12', 700, 'DBIT', 'Invented cash', ${cat}, 'manual', ${member.id}) returning id`;
    expect(await loadDetails(cash!.id)).toMatchObject({ merchantSource: null, bankDescription: null, counterparty: null });
  });
});

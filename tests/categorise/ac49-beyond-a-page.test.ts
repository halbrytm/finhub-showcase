/**
 * Job 1 AC49 (#102: moved from tests/e2e/categorise.spec.ts, the only guard of the candidate paging in
 * src/lib/transakcje/pick.ts). When a transfer's new category turns its merchant mixed, the old category
 * is seeded from the most recent OTHER transfer carrying it that yields a title, however many newer
 * title-less transfers come first. The pick is made as the drawer makes it, under a real member session.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  bankRow, category, connect, dropUsers, realUser, seedBank, snapshotPublic, type RealUser,
} from "../support/real-household.ts";

const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
import { performPick } from "../../src/lib/transakcje/pick.ts";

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

describe("AC49 — the seed is found past the first page of newer title-less transfers", () => {
  for (const newer of [49, 50, 51, 120]) {
    it(`with ${newer} newer title-less transfers of the old category, the older titled one still seeds it`, async () => {
      const token = crypto.randomUUID().slice(0, 8);
      const bank = await seedBank(sql, `Invented AC49 ${token}`);
      const old = await category(sql, `Invented standing ${token}`);
      const chosen = await category(sql, `Invented new ${token}`);
      const key = `INVENTED PAGED ${token}`;
      await sql`insert into public.merchant_categories (merchant_key, category_id, origin) values (${key}, ${old}, 'import')`;
      const transfer = { merchantKey: key, merchantSource: "counterparty" as const, categoryId: old, categorySource: "merchant" };
      for (let n = 0; n < newer; n++) await bankRow(sql, bank, `Invented blank ${n}`, { ...transfer, date: "2026-07-13", description: " " });
      await bankRow(sql, bank, "Invented older", { ...transfer, date: "2026-07-11", description: "Annual rent recurring" });
      const picked = await bankRow(sql, bank, "Invented changed", { date: "2026-07-14", merchantKey: key, merchantSource: "counterparty", description: "Different rent" });

      expect(await performPick({ transactionId: picked, categoryId: chosen, remember: false })).toMatchObject({ ok: true });

      expect(await sql`select category_id, category_source from public.transactions where id = ${picked}`)
        .toEqual([{ category_id: chosen, category_source: "manual" }]);
      expect(await sql`select is_mixed, mixed_source from public.merchant_settings where merchant_key = ${key}`)
        .toEqual([{ is_mixed: true, mixed_source: "automatic" }]);
      expect(await sql`select title_key, category_id from public.merchant_categories where merchant_key = ${key} order by title_key nulls first`)
        .toEqual([{ title_key: null, category_id: old }, { title_key: "ANNUAL RENT RECURRING", category_id: old }]);
    }, 60_000);
  }
});

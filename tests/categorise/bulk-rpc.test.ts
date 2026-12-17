/** Job 1 step 2.5 §7/AC25: invented fixtures; each DB transaction is rolled back. */
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Sql } from "postgres";
import { attempt, become, connect, inRolledBackTransaction, insertCategory, seedHousehold } from "../rls/support.ts";

let sql: Sql;
beforeAll(async () => { sql = await connect(); }, 30_000);
afterAll(async () => { if (sql) await sql.end({ timeout: 5 }); });

it("AC25 bulk: failure in a later pair write rolls back every selected row and the mixed flag", async () => {
  await inRolledBackTransaction(sql, async (tx) => {
    const h = await seedHousehold(tx);
    const chosen = await insertCategory(tx);
    const key = `INVENTED BULK ATOMIC ${crypto.randomUUID()}`;
    const [second] = await tx<{ id: string }[]>`insert into public.transactions
      (account_id, entry_reference, booking_date, transaction_date_resolved, status,
       amount_minor, currency, direction, raw_payload_id, merchant_display, merchant_key,
       merchant_source, description_raw)
      values (${h.accountId}, ${`invented-second-${crypto.randomUUID()}`}, '2026-02-04',
        '2026-02-04', 'BOOK', 321, 'PLN', 'DBIT', ${h.rawPayloadId},
        'Invented second', ${key}, 'counterparty', 'Invented second title') returning id`;
    await tx`update public.transactions set merchant_key = ${key}, merchant_source = 'counterparty',
      merchant_display = 'Invented first', description_raw = 'Invented first title'
      where id = ${h.transactionId}`;
    const plan = {
      transactions: [h.transactionId, second!.id].map(transactionId => ({
        transactionId, categoryId: chosen, categorySource: "manual",
      })),
      pairs: [{ merchantKey: key, titleKey: "INVENTED FIRST TITLE", categoryId: chosen, origin: "user", sourceIds: [h.transactionId, second!.id] }],
      mixed: [{ merchantKey: key, isMixed: true, mixedSource: "automatic", sourceIds: [h.transactionId, second!.id] }],
    };
    await tx.unsafe(`create function public.test_refuse_bulk_pair() returns trigger language plpgsql as $$
      begin raise exception 'invented bulk pair refusal'; end $$`);
    await tx.unsafe(`create trigger test_refuse_bulk_pair before insert on public.merchant_categories
      for each row execute function public.test_refuse_bulk_pair()`);
    await become(tx, "authenticated", h.memberId);
    const failed = await attempt(tx, sp => sp`select public.pick_category(${sp.json(plan)}::jsonb)`);
    expect(failed.refused).toBe(true);
    expect(failed.message).toContain("invented bulk pair refusal");
    const rows = await tx<{ id: string; category_id: string | null; category_source: string | null }[]>`
      select id, category_id, category_source from public.transactions
      where id in (${h.transactionId}, ${second!.id}) order by id`;
    expect(rows).toHaveLength(2);
    expect(rows.every(row => row.category_id === null && row.category_source === null)).toBe(true);
    expect(await tx`select id from public.merchant_categories where merchant_key = ${key}`).toHaveLength(0);
    expect(await tx`select merchant_key from public.merchant_settings where merchant_key = ${key}`).toHaveLength(0);
  });
});

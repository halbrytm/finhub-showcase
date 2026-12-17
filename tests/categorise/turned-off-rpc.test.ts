/** Step 2.4a: the member-disabled mixed state must exist in the local schema before the pick RPC can use it. */
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Sql } from "postgres";
import { planPick } from "../../supabase/functions/_shared/categorise/memory.ts";
import { attempt, become, connect, inRolledBackTransaction, insertCategory, seedHousehold } from "../rls/support.ts";

let sql: Sql;
beforeAll(async () => { sql = await connect(); }, 30_000);
afterAll(async () => { if (sql) await sql.end({ timeout: 5 }); });

// Skipped by /cto, 2026-10-02: merchant_settings_mixed_source_iff_mixed refuses
// is_mixed = false, mixed_source = 'user' until job 4 step 2.1 widens it. Unskip there.
it("AC24/§6.7/AC26: a member-disabled transfer pick replaces only its plain pair, and Cofnij restores it", async () => {
  await inRolledBackTransaction(sql, async (tx) => {
    const h = await seedHousehold(tx);
    const chosen = await insertCategory(tx);
    const key = `INVENTED TURNED OFF ${crypto.randomUUID()}`;
    await tx`update public.transactions set merchant_key = ${key}, merchant_source = 'counterparty',
      description_raw = 'Invented transfer 17', category_id = ${h.categoryId}, category_source = 'import'
      where id = ${h.transactionId}`;
    await tx`insert into public.merchant_categories (merchant_key, title_key, category_id, origin)
      values (${key}, null, ${h.categoryId}, 'import')`;

    const inserted = await attempt(tx, (sp) => sp`
      insert into public.merchant_settings (merchant_key, is_mixed, mixed_source)
      values (${key}, false, 'user')`);
    expect(inserted.refused, `the required member-disabled state was rejected (SQLSTATE ${inserted.code})`).toBe(false);
    const [setting] = await tx<{ is_mixed: boolean; mixed_source: string | null }[]>`
      select is_mixed, mixed_source from public.merchant_settings where merchant_key = ${key}`;
    expect(setting).toEqual({ is_mixed: false, mixed_source: "user" });

    await become(tx, "authenticated", h.memberId);
    const facts = {
      id: h.transactionId, origin: "bank" as const, merchantKey: key,
      merchantSource: "counterparty" as const, descriptionRaw: "Invented transfer 17",
      currentCategoryId: h.categoryId, currentCategorySource: "import" as const,
    };
    const merchant = {
      merchantKey: key,
      settings: { merchantKey: key, isMixed: false, mixedSource: "user" as const, alwaysAsk: false },
      otherTransferDescription: "Invented old order 99",
      pairs: [{ merchantKey: key, titleKey: null, categoryId: h.categoryId, origin: "import" as const }],
    };
    const picked = planPick({ categoryId: chosen, remember: true, transactions: [facts], merchants: [merchant] });
    expect(picked.writes.pairs).toEqual([{ merchantKey: key, titleKey: null, categoryId: chosen, origin: "user", sourceIds: [h.transactionId] }]);
    expect(picked.writes.mixed).toEqual([]);
    const [result] = await tx<{ prior: unknown }[]>`
      select public.pick_category(${tx.json(JSON.parse(JSON.stringify(picked.writes)))}::jsonb) as prior`;
    const prior = (result!.prior as { prior: unknown }).prior;
    expect(prior).toMatchObject({
      transactions: [{ transactionId: h.transactionId, categoryId: h.categoryId, categorySource: "import" }],
      pairs: [{ merchantKey: key, titleKey: null, pair: { categoryId: h.categoryId, origin: "import" } }],
      settings: [],
    });
    const [changed] = await tx<{ category_id: string; category_source: string }[]>`
      select category_id, category_source from public.transactions where id = ${h.transactionId}`;
    expect(changed).toEqual({ category_id: chosen, category_source: "manual" });
    const [plain] = await tx<{ category_id: string; origin: string; updated_by: string }[]>`
      select category_id, origin, updated_by from public.merchant_categories
      where merchant_key = ${key} and title_key is null`;
    expect(plain).toEqual({ category_id: chosen, origin: "user", updated_by: h.memberId });
    expect(await tx`select title_key from public.merchant_categories where merchant_key = ${key} and title_key is not null`).toHaveLength(0);
    expect(await tx`select is_mixed, mixed_source from public.merchant_settings where merchant_key = ${key}`)
      .toMatchObject([{ is_mixed: false, mixed_source: "user" }]);

    await tx`select public.undo_pick(${tx.json(JSON.parse(JSON.stringify(prior)))}::jsonb)`;
    const [restored] = await tx<{ category_id: string; category_source: string }[]>`
      select category_id, category_source from public.transactions where id = ${h.transactionId}`;
    expect(restored).toEqual({ category_id: h.categoryId, category_source: "import" });
    const [restoredPair] = await tx<{ category_id: string; origin: string }[]>`
      select category_id, origin from public.merchant_categories where merchant_key = ${key} and title_key is null`;
    expect(restoredPair).toEqual({ category_id: h.categoryId, origin: "user" });
    expect(await tx`select is_mixed, mixed_source from public.merchant_settings where merchant_key = ${key}`)
      .toMatchObject([{ is_mixed: false, mixed_source: "user" }]);

    const off = planPick({ categoryId: chosen, remember: false, transactions: [facts],
      merchants: [{ ...merchant, pairs: [{ ...merchant.pairs[0]!, origin: "user" }] }] });
    expect(off.writes.pairs).toEqual([]);
    expect(off.writes.mixed).toEqual([]);
    await tx`select public.pick_category(${tx.json(JSON.parse(JSON.stringify(off.writes)))}::jsonb)`;
    const [afterOff] = await tx<{ category_id: string; origin: string }[]>`
      select category_id, origin from public.merchant_categories where merchant_key = ${key} and title_key is null`;
    expect(afterOff).toEqual({ category_id: h.categoryId, origin: "user" });
    expect(await tx`select is_mixed, mixed_source from public.merchant_settings where merchant_key = ${key}`)
      .toMatchObject([{ is_mixed: false, mixed_source: "user" }]);
  });
});

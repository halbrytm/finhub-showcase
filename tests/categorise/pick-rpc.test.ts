/** Step 2.4: database assertions from AC18–AC26, AC48, AC51 and §6.3/§7.
 * Invented fixtures only; each test rolls its database transaction back.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";
import {
  attempt, become, becomeOwner, connect, inRolledBackTransaction,
  insertCategory, seedHousehold, type Household,
} from "../rls/support.ts";

let sql: Sql;
beforeAll(async () => { sql = await connect(); }, 30_000);
afterAll(async () => { if (sql) await sql.end({ timeout: 5 }); });

function plan(id: string, category: string, pairs: object[] = [], mixed: object[] = []) {
  return { transactions: [{ transactionId: id, categoryId: category, categorySource: "manual" }], pairs: pairs.map(write => ({ ...write, sourceIds: [id] })), mixed: mixed.map(write => ({ ...write, sourceIds: [id] })) };
}
async function callPick(tx: TransactionSql, value: object): Promise<unknown> {
  const [row] = await tx<{ prior: unknown }[]>`select public.pick_category(${tx.json(JSON.parse(JSON.stringify(value)))}::jsonb) as prior`;
  return (row!.prior as { prior: unknown }).prior;
}
async function callUndo(tx: TransactionSql, value: unknown): Promise<void> {
  await tx`select public.undo_pick(${tx.json(JSON.parse(JSON.stringify(value)))}::jsonb)`;
}
async function row(tx: TransactionSql, id: string) {
  const [found] = await tx<{ category_id: string | null; category_source: string | null }[]>`
    select category_id, category_source from public.transactions where id = ${id}`;
  return found;
}
async function pair(tx: TransactionSql, key: string, title: string | null = null) {
  const [found] = await tx<{ category_id: string; origin: string; updated_by: string | null }[]>`
    select category_id, origin, updated_by from public.merchant_categories
    where merchant_key = ${key} and title_key is not distinct from ${title}`;
  return found;
}
async function setting(tx: TransactionSql, key: string) {
  const [found] = await tx<{ is_mixed: boolean; mixed_source: string | null; updated_by: string | null }[]>`
    select is_mixed, mixed_source, updated_by from public.merchant_settings where merchant_key = ${key}`;
  return found;
}
async function otherRow(tx: TransactionSql, h: Household, key: string) {
  const [found] = await tx<{ id: string }[]>`insert into public.transactions
    (account_id, entry_reference, booking_date, transaction_date_resolved, status,
     amount_minor, currency, direction, raw_payload_id, merchant_key, merchant_display,
     merchant_source, description_raw)
    values (${h.accountId}, ${`invented-other-${crypto.randomUUID()}`}, '2026-02-04',
      '2026-02-04', 'BOOK', 321, 'PLN', 'DBIT', ${h.rawPayloadId}, ${key},
      'Invented second shop', 'description', 'Invented second shop') returning id`;
  return found!.id;
}

describe("2.4 pick and undo RPC", () => {
  it("AC18/AC19/AC21/AC26/AC48/AC51: saves the picked row and uncategorised merchant rows, preserves categorised rows and a card pair; undo deletes a new pair and logs the restoration", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const category = await insertCategory(tx);
      const key = `INVENTED CARD ${crypto.randomUUID()}`;
      await tx`update public.transactions set merchant_key = ${key}, merchant_source = 'description',
        merchant_display = 'Invented card shop' where id = ${h.transactionId}`;
      const other = await otherRow(tx, h, key);
      const untouched = await otherRow(tx, h, key);
      await tx`update public.transactions set category_id = ${h.categoryId}, category_source = 'import' where id = ${untouched}`;
      await become(tx, "authenticated", h.memberId);
      const prior = await callPick(tx, plan(h.transactionId, category,
        [{ merchantKey: key, titleKey: null, categoryId: category, origin: "user" }]));
      expect(await row(tx, h.transactionId)).toMatchObject({ category_id: category, category_source: "manual" });
      expect(await row(tx, other)).toMatchObject({ category_id: category, category_source: "merchant" });
      expect(await row(tx, untouched)).toMatchObject({ category_id: h.categoryId, category_source: "import" });
      expect(await pair(tx, key)).toMatchObject({ category_id: category, origin: "user", updated_by: h.memberId });
      await callUndo(tx, prior);
      expect(await row(tx, h.transactionId)).toMatchObject({ category_id: null, category_source: null });
      expect(await pair(tx, key)).toBeUndefined();
      expect(await row(tx, other)).toMatchObject({ category_id: null, category_source: null });
      expect(await row(tx, untouched)).toMatchObject({ category_id: h.categoryId, category_source: "import" });
      await becomeOwner(tx);
      const logs = await tx<{ actor: string | null; source: string; old_value: unknown; new_value: unknown }[]>`
        select actor, source, old_value, new_value from public.activity_log
        where entity = 'transaction' and entity_id = ${h.transactionId} order by id`;
      expect(logs.slice(-2)).toMatchObject([
        { actor: h.memberId, source: "manual", old_value: null, new_value: category },
        { actor: h.memberId, source: "manual", old_value: category, new_value: null },
      ]);
      const pairLogs = await tx<{ action: string; source: string; actor: string }[]>`
        select action, source, actor from public.activity_log
        where entity = 'merchant_category' and (new_value ->> 'merchant_key' = ${key}
          or old_value ->> 'merchant_key' = ${key}) order by id`;
      expect(pairLogs.map(({ action, source, actor }) => [action, source, actor]))
        .toEqual([["insert", "manual", h.memberId], ["delete", "manual", h.memberId]]);
    });
  });

  it("AC22/AC26: toggle-off pick preserves an existing pair; undo restores row's prior source", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const picked = await insertCategory(tx);
      await tx`update public.transactions set category_id = ${h.categoryId}, category_source = 'import'
        where id = ${h.transactionId}`;
      await become(tx, "authenticated", h.memberId);
      const prior = await callPick(tx, plan(h.transactionId, picked));
      expect(await row(tx, h.transactionId)).toMatchObject({ category_id: picked, category_source: "manual" });
      await callUndo(tx, prior);
      expect(await row(tx, h.transactionId)).toMatchObject({ category_id: h.categoryId, category_source: "import" });
      await becomeOwner(tx);
      const [stored] = await tx<{ category_id: string }[]>`select category_id from public.merchant_categories where id = ${h.merchantCategoryId}`;
      expect(stored?.category_id).toBe(h.categoryId);
    });
  });

  it("AC20/AC24/AC26/AC49/AC51: an atomic transfer plan creates two title pairs and mixed; undo restores a pre-existing plain pair and removes new setting", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const picked = await insertCategory(tx);
      const key = `INVENTED TRANSFER ${crypto.randomUUID()}`;
      await tx`insert into public.merchant_categories (merchant_key, category_id, origin)
        values (${key}, ${h.categoryId}, 'import')`;
      await tx`update public.transactions set merchant_key = ${key}, merchant_source = 'counterparty',
        description_raw = 'Invented transfer B', merchant_display = 'Invented counterparty'
        where id = ${h.transactionId}`;
      await become(tx, "authenticated", h.memberId);
      const prior = await callPick(tx, plan(h.transactionId, picked,
        [
          { merchantKey: key, titleKey: "INVENTED TRANSFER A", categoryId: h.categoryId, origin: "user" },
          { merchantKey: key, titleKey: "INVENTED TRANSFER B", categoryId: picked, origin: "user" },
        ], [{ merchantKey: key, isMixed: true, mixedSource: "automatic" }]));
      expect(await setting(tx, key)).toMatchObject({ is_mixed: true, mixed_source: "automatic", updated_by: h.memberId });
      expect(await pair(tx, key)).toMatchObject({ category_id: h.categoryId, origin: "import" });
      expect(await pair(tx, key, "INVENTED TRANSFER A")).toMatchObject({ category_id: h.categoryId });
      expect(await pair(tx, key, "INVENTED TRANSFER B")).toMatchObject({ category_id: picked });
      await callUndo(tx, prior);
      expect(await setting(tx, key)).toBeUndefined();
      expect(await pair(tx, key)).toMatchObject({ category_id: h.categoryId, origin: "import" });
      expect(await pair(tx, key, "INVENTED TRANSFER A")).toBeUndefined();
      expect(await pair(tx, key, "INVENTED TRANSFER B")).toBeUndefined();
      const laterKey = `INVENTED LATER ${crypto.randomUUID()}`;
      await tx`insert into public.merchant_settings (merchant_key, is_mixed, mixed_source)
        values (${laterKey}, true, 'automatic')`;
      await becomeOwner(tx);
      const logs = await tx<{ source: string; actor: string }[]>`select source, actor from public.activity_log
        where entity = 'merchant_setting' and entity_id = ${key} order by id`;
      expect(logs.map(l => [l.source, l.actor])).toEqual([
        ["app", h.memberId], ["manual", h.memberId],
      ]);
      const [laterLog] = await tx<{ source: string; actor: string }[]>`select source, actor
        from public.activity_log where entity = 'merchant_setting' and entity_id = ${laterKey}`;
      expect(laterLog).toMatchObject({ source: "app", actor: h.memberId });
    });
  });

  // Job 4 widens merchant_settings_mixed_source_iff_mixed to permit a user-disabled
  // mixed state. Until then this fixture cannot be stored; the reachable prior
  // setting/changed-pair case remains active in the next test.
  it("AC24/AC26/AC48: undo respects a user-disabled mixed flag and restores a replaced pair", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const chosen = await insertCategory(tx);
      const key = `INVENTED RESTORE ${crypto.randomUUID()}`;
      await tx`insert into public.merchant_categories (merchant_key, category_id, origin)
        values (${key}, ${h.categoryId}, 'import')`;
      await tx`insert into public.merchant_settings (merchant_key, is_mixed, mixed_source, always_ask)
        values (${key}, false, 'user', true)`;
      await become(tx, "authenticated", h.memberId);
      const prior = await callPick(tx, plan(h.transactionId, chosen,
        [{ merchantKey: key, titleKey: null, categoryId: chosen, origin: "user" }],
        [{ merchantKey: key, isMixed: true, mixedSource: "automatic" }]));
      expect(await pair(tx, key)).toMatchObject({ category_id: chosen, origin: "user" });
      // A member's explicit mixed-off decision must not be overridden by an automatic flag.
      expect(await setting(tx, key)).toMatchObject({ is_mixed: false, mixed_source: "user" });
      await callUndo(tx, prior);
      expect(await pair(tx, key)).toMatchObject({ category_id: h.categoryId, origin: "user", updated_by: h.memberId });
      expect(await setting(tx, key)).toMatchObject({ is_mixed: false, mixed_source: "user" });
      const [stillAlwaysAsk] = await tx<{ always_ask: boolean }[]>`select always_ask
        from public.merchant_settings where merchant_key = ${key}`;
      expect(stillAlwaysAsk?.always_ask).toBe(true);
    });
  });

  it("AC26/AC48: a normal existing setting and pair return to their prior values on undo", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const chosen = await insertCategory(tx);
      const key = `INVENTED EXISTING ${crypto.randomUUID()}`;
      await tx`insert into public.merchant_categories (merchant_key, category_id, origin)
        values (${key}, ${h.categoryId}, 'import')`;
      await tx`insert into public.merchant_settings (merchant_key, is_mixed, mixed_source, always_ask)
        values (${key}, false, null, true)`;
      await become(tx, "authenticated", h.memberId);
      const prior = await callPick(tx, plan(h.transactionId, chosen,
        [{ merchantKey: key, titleKey: null, categoryId: chosen, origin: "user" }],
        [{ merchantKey: key, isMixed: true, mixedSource: "automatic" }]));
      expect(await setting(tx, key)).toMatchObject({ is_mixed: true, mixed_source: "automatic" });
      await callUndo(tx, prior);
      expect(await row(tx, h.transactionId)).toMatchObject({ category_id: null, category_source: null });
      expect(await pair(tx, key)).toMatchObject({ category_id: h.categoryId, origin: "user", updated_by: h.memberId });
      const [restored] = await tx<{ is_mixed: boolean; mixed_source: string | null; always_ask: boolean }[]>`
        select is_mixed, mixed_source, always_ask from public.merchant_settings where merchant_key = ${key}`;
      expect(restored).toMatchObject({ is_mixed: false, mixed_source: null, always_ask: true });
    });
  });

  it("AC25: a pair-write failure after the row update rolls back row, pair and mixed flag", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const category = await insertCategory(tx);
      const key = `INVENTED FAIL ${crypto.randomUUID()}`;
      await tx.unsafe(`create function public.test_refuse_pair() returns trigger language plpgsql as $$
        begin raise exception 'invented pair refusal'; end $$`);
      await tx.unsafe(`create trigger test_refuse_pair before insert on public.merchant_categories
        for each row execute function public.test_refuse_pair()`);
      await become(tx, "authenticated", h.memberId);
      const failure = await attempt(tx, sp => sp`select public.pick_category(${sp.json(JSON.parse(JSON.stringify(plan(h.transactionId, category,
        [{ merchantKey: key, titleKey: null, categoryId: category, origin: "user" }],
        [{ merchantKey: key, isMixed: true, mixedSource: "automatic" }]))))}::jsonb)`);
      expect(failure.refused).toBe(true);
      expect(await row(tx, h.transactionId)).toMatchObject({ category_id: null, category_source: null });
      expect(await pair(tx, key)).toBeUndefined();
      expect(await setting(tx, key)).toBeUndefined();
    });
  });

  it("AC48: authenticated identity is forced on direct insert/update; postgres keeps import provenance", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const key = `INVENTED IDENTITY ${crypto.randomUUID()}`;
      await tx`insert into public.merchant_categories (merchant_key, category_id, origin, updated_by)
        values (${key}, ${h.categoryId}, 'import', ${h.outsiderId})`;
      expect(await pair(tx, key)).toMatchObject({ origin: "import", updated_by: h.outsiderId });
      await become(tx, "authenticated", h.memberId);
      await tx`update public.merchant_categories set origin = 'import', updated_by = ${h.outsiderId}
        where merchant_key = ${key}`;
      expect(await pair(tx, key)).toMatchObject({ origin: "user", updated_by: h.memberId });
      await tx`insert into public.merchant_settings (merchant_key, is_mixed, mixed_source, updated_by)
        values (${key}, true, 'automatic', ${h.outsiderId})`;
      expect(await setting(tx, key)).toMatchObject({ updated_by: h.memberId });
      await tx`update public.merchant_settings set updated_by = ${h.outsiderId} where merchant_key = ${key}`;
      expect(await setting(tx, key)).toMatchObject({ updated_by: h.memberId });
      await becomeOwner(tx);
      const serviceKey = `INVENTED SERVICE ${crypto.randomUUID()}`;
      await become(tx, "service_role", null);
      await tx`insert into public.merchant_categories (merchant_key, category_id, origin, updated_by)
        values (${serviceKey}, ${h.categoryId}, 'import', ${h.outsiderId})`;
      await tx`insert into public.merchant_settings (merchant_key, updated_by)
        values (${serviceKey}, ${h.outsiderId})`;
      expect(await pair(tx, serviceKey)).toMatchObject({ origin: "import", updated_by: h.outsiderId });
      expect(await setting(tx, serviceKey)).toMatchObject({ updated_by: h.outsiderId });
    });
  });

  it("§7: refuses unknown rows, inactive categories, extraneous keys and forged pair origin", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const inactive = await insertCategory(tx);
      await tx`update public.categories set active = false where id = ${inactive}`;
      await become(tx, "authenticated", h.memberId);
      const bad = [
        plan(crypto.randomUUID(), h.categoryId),
        plan(h.transactionId, inactive),
        { ...plan(h.transactionId, h.categoryId), extra: true },
        plan(h.transactionId, h.categoryId, [{ merchantKey: "INVENTED", titleKey: null,
          categoryId: h.categoryId, origin: "import" }]),
      ];
      for (const candidate of bad) {
        expect((await attempt(tx, sp => sp`select public.pick_category(${sp.json(JSON.parse(JSON.stringify(candidate)))}::jsonb)`)).refused)
          .toBe(true);
      }
      expect(await row(tx, h.transactionId)).toMatchObject({ category_id: null });
    });
  });

  it("§7 adversarial: a member can submit a hand-crafted prior, but it is still a member-scoped manual write", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      await become(tx, "authenticated", h.memberId);
      await callUndo(tx, { transactions: [{ transactionId: h.transactionId,
        categoryId: h.categoryId, categorySource: "manual" }], pairs: [], settings: [] });
      expect(await row(tx, h.transactionId)).toMatchObject({
        category_id: h.categoryId, category_source: "manual",
      });
      await becomeOwner(tx);
      const [entry] = await tx<{ actor: string; source: string }[]>`select actor, source
        from public.activity_log where entity = 'transaction' and entity_id = ${h.transactionId}
        order by id desc limit 1`;
      expect(entry).toMatchObject({ actor: h.memberId, source: "manual" });
    });
  });

  it("§8 adversarial: two quick picks are last-write-wins; a stale first undo restores its own prior", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const second = await insertCategory(tx);
      await become(tx, "authenticated", h.memberId);
      const firstPrior = await callPick(tx, plan(h.transactionId, h.categoryId));
      const secondPrior = await callPick(tx, plan(h.transactionId, second));
      expect(await row(tx, h.transactionId)).toMatchObject({ category_id: second, category_source: "manual" });
      expect(secondPrior).toMatchObject({ transactions: [{ categoryId: h.categoryId, categorySource: "manual" }] });
      await callUndo(tx, firstPrior);
      expect(await row(tx, h.transactionId)).toMatchObject({ category_id: null, category_source: null });
    });
  });

  it("§6.3 privileges and AC3b: anon, aal1 and non-member cannot use RPCs or see their effects", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const payload = plan(h.transactionId, h.categoryId);
      for (const [role, user, aal] of [
        ["anon", null, "aal2"], ["authenticated", h.memberId, "aal1"],
        ["authenticated", h.outsiderId, "aal2"],
      ] as const) {
        await become(tx, role, user, aal);
        expect((await attempt(tx, sp => sp`select public.pick_category(${sp.json(JSON.parse(JSON.stringify(payload)))}::jsonb)`)).refused).toBe(true);
        expect((await attempt(tx, sp => sp`select public.undo_pick(${sp.json(JSON.parse(JSON.stringify({ transactions: [{ transactionId: h.transactionId,
          categoryId: h.categoryId, categorySource: "manual" }], pairs: [], settings: [] }))) }::jsonb)`)).refused).toBe(true);
        await becomeOwner(tx);
      }
      expect(await row(tx, h.transactionId)).toMatchObject({ category_id: null });
      const privileges = await tx<{ proname: string; anon: boolean; member: boolean; definer: boolean }[]>`
        select proname, has_function_privilege('anon', p.oid, 'execute') as anon,
          has_function_privilege('authenticated', p.oid, 'execute') as member,
          p.prosecdef as definer from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and proname in
          ('pick_category', 'undo_pick', 'force_merchant_pair_identity', 'force_merchant_setting_identity')`;
      expect(privileges).toHaveLength(4);
      for (const p of privileges) {
        expect(p.anon).toBe(false);
        expect(p.definer).toBe(false);
        expect(p.member).toBe(["pick_category", "undo_pick"].includes(p.proname));
      }
    });
  });
});

/** Job 5 step 2.1, AC12 (phase-2 form): in the job 1 pick RPCs, a pending hold is a row like any
 * other (pickable, undoable, part of an "all uncategorised" plan); a paired or an expired hold is
 * refused as if it did not exist.
 *
 * Rewritten by the step 2.1 verifier from step 1.2's phase-1 file. Every phase-1 assertion about a
 * paired or an expired hold is kept, now looped over both states where it had used one. The
 * phase-1 assertions that a *pending* hold is refused are the criterion that changed; each is
 * replaced by its phase-2 counterpart (the same scenario, now expected to succeed) in a test named
 * for it. Invented fixtures only; every database change is rolled back.
 */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";
import {
  attempt, become, becomeOwner, connect, inRolledBackTransaction,
  insertCategory, seedHousehold, type Household,
} from "../rls/support.ts";

let sql: Sql;
beforeAll(async () => { sql = await connect(); }, 30_000);
afterAll(async () => { if (sql) await sql.end({ timeout: 5 }); });

type HoldState = "pending" | "paired" | "expired";
const INVISIBLE = ["paired", "expired"] as const;

function pick(id: string, category: string, merchant: string) {
  return {
    transactions: [{ transactionId: id, categoryId: category, categorySource: "manual" }],
    pairs: [{ merchantKey: merchant, titleKey: null, categoryId: category, origin: "user", sourceIds: [id] }],
    mixed: [],
  };
}

async function category(tx: TransactionSql, id: string) {
  const [row] = await tx<{ category_id: string | null }[]>`
    select category_id from public.transactions where id = ${id}`;
  return row?.category_id;
}

async function state(tx: TransactionSql, ids: string[], merchant: string) {
  const transactions = await tx`select id, category_id, category_source from public.transactions
    where id in ${tx(ids)} order by id`;
  const pairs = await tx`select merchant_key, title_key, category_id, origin from public.merchant_categories
    where merchant_key = ${merchant} order by title_key nulls first`;
  const settings = await tx`select merchant_key, is_mixed, mixed_source, always_ask
    from public.merchant_settings where merchant_key = ${merchant}`;
  return { transactions, pairs, settings };
}

/** A card hold as the sync stores it (no booking date; the trigger sets `pending`), then moved to
 * `holdState` the way the sync would. */
async function insertHold(tx: TransactionSql, h: Household, holdState: HoldState, options: {
  label: string; merchant?: string | null; categoryId?: string | null; date?: string;
} ) {
  const date = options.date ?? "2026-02-03";
  const [hold] = await tx<{ id: string }[]>`insert into public.transactions
    (account_id, entry_reference, transaction_date, transaction_date_resolved, status, amount_minor,
     currency, direction, raw_payload_id, merchant_key, merchant_display, merchant_source,
     category_id, category_source)
    values (${h.accountId}, ${`invented-hold-${crypto.randomUUID()}`}, ${date}, ${date}, 'HOLD', 77777,
      'PLN', 'DBIT', ${h.rawPayloadId}, ${options.merchant ?? null}, ${options.label},
      ${options.merchant ? "description" : null}, ${options.categoryId ?? null},
      ${options.categoryId ? "manual" : null}) returning id`;
  if (holdState !== "pending") {
    await tx`update public.transactions set hold_state = ${holdState},
      paired_with = ${holdState === "paired" ? h.transactionId : null} where id = ${hold!.id}`;
  }
  const [stored] = await tx<{ hold_state: string }[]>`select hold_state from public.transactions where id = ${hold!.id}`;
  expect(stored?.hold_state, "fixture hold_state").toBe(holdState);
  return hold!.id;
}

describe("AC12, phase 2: paired and expired holds stay out of SQL picks and undos", () => {
  for (const holdState of INVISIBLE) {
    it(`${holdState} hold stays untouched by a merchant-memory pick and its undo`, async () => {
      await inRolledBackTransaction(sql, async (tx) => {
        const h = await seedHousehold(tx);
        const chosen = await insertCategory(tx);
        const merchant = `INVENTED HOLD MERCHANT ${crypto.randomUUID()}`;
        await tx`update public.transactions set merchant_key = ${merchant},
          merchant_display = 'Invented hold merchant', merchant_source = 'description'
          where id = ${h.transactionId}`;
        const hold = await insertHold(tx, h, holdState, { label: "Invented hold merchant", merchant, categoryId: h.categoryId });
        await become(tx, "authenticated", h.memberId);
        const [result] = await tx<{ prior: unknown }[]>`
          select public.pick_category(${tx.json(pick(h.transactionId, chosen, merchant))}::jsonb) as prior`;
        expect(await category(tx, hold)).toBe(h.categoryId);
        await tx`select public.undo_pick(${tx.json(JSON.parse(JSON.stringify((result!.prior as { prior: unknown }).prior)))}::jsonb)`;
        expect(await category(tx, hold)).toBe(h.categoryId);
      });
    });

    it(`an all-uncategorised plan containing a ${holdState} hold is refused whole`, async () => {
      await inRolledBackTransaction(sql, async (tx) => {
        const h = await seedHousehold(tx);
        const chosen = await insertCategory(tx);
        const hold = await insertHold(tx, h, holdState, { label: "Invented bulk hold" });
        await become(tx, "authenticated", h.memberId);
        const plan = {
          transactions: [h.transactionId, hold].map((transactionId) => ({
            transactionId, categoryId: chosen, categorySource: "manual",
          })),
          pairs: [], mixed: [],
        };
        const result = await attempt(tx, (sp) => sp`select public.pick_category(${sp.json(plan)}::jsonb)`);
        await becomeOwner(tx);
        expect(result.refused).toBe(true);
        expect(await category(tx, h.transactionId)).toBeNull();
        expect(await category(tx, hold)).toBeNull();
      });
    });

    it(`a caller-supplied undo payload cannot restore a ${holdState} hold`, async () => {
      await inRolledBackTransaction(sql, async (tx) => {
        // For verifier mutation runs, replace the function only inside this rollback.
        if (process.env.FINHUB_UNDO_MUTATION_SQL) {
          await tx.unsafe(readFileSync(process.env.FINHUB_UNDO_MUTATION_SQL, "utf8"));
        }
        const h = await seedHousehold(tx);
        const hold = await insertHold(tx, h, holdState, { label: "Invented undo hold" });
        const prior = { transactions: [{ transactionId: hold,
          categoryId: h.categoryId, categorySource: "manual" }], pairs: [], settings: [] };
        await become(tx, "authenticated", h.memberId);
        const result = await attempt(tx, (sp) => sp`select public.undo_pick(${sp.json(prior)}::jsonb)`);
        await becomeOwner(tx);
        expect.soft(result.refused, `undo_pick accepted a ${holdState} hold id`).toBe(true);
        expect(await category(tx, hold)).toBeNull();
      });
    });

    it(`refuses the whole prior state when a BOOK row is named beside a ${holdState} hold, including pairs and settings`, async () => {
      await inRolledBackTransaction(sql, async (tx) => {
        const h = await seedHousehold(tx);
        const chosen = await insertCategory(tx);
        const merchant = `INVENTED UNDO ATOMIC ${crypto.randomUUID()}`;
        const hold = await insertHold(tx, h, holdState, { label: "Invented atomic hold" });
        await tx`insert into public.merchant_categories (merchant_key, category_id, origin)
          values (${merchant}, ${h.categoryId}, 'import')`;
        await tx`insert into public.merchant_settings (merchant_key, is_mixed, mixed_source)
          values (${merchant}, true, 'automatic')`;
        const ids = [h.transactionId, hold];
        const before = await state(tx, ids, merchant);
        const prior = {
          transactions: ids.map(transactionId => ({ transactionId, categoryId: chosen, categorySource: "manual" })),
          pairs: [{ merchantKey: merchant, titleKey: null, pair: null }],
          settings: [{ merchantKey: merchant, settings: null }],
        };
        await become(tx, "authenticated", h.memberId);
        const result = await attempt(tx, sp => sp`select public.undo_pick(${sp.json(prior)}::jsonb)`);
        await becomeOwner(tx);
        expect(result.refused).toBe(true);
        expect(result.code).toBe("22023");
        expect(await state(tx, ids, merchant)).toEqual(before);
      });
    });

    it(`refuses nonexistent and ${holdState} ids indistinguishably, without changing the BOOK row or merchant state`, async () => {
      await inRolledBackTransaction(sql, async (tx) => {
        const h = await seedHousehold(tx);
        const chosen = await insertCategory(tx);
        const merchant = `INVENTED UNDO UNKNOWN ${crypto.randomUUID()}`;
        const hold = await insertHold(tx, h, holdState, { label: "Invented unknown hold" });
        await tx`insert into public.merchant_categories (merchant_key, category_id, origin)
          values (${merchant}, ${h.categoryId}, 'import')`;
        await tx`insert into public.merchant_settings (merchant_key, is_mixed, mixed_source)
          values (${merchant}, true, 'automatic')`;
        const ids = [h.transactionId, hold];
        const before = await state(tx, ids, merchant);
        const results = [];
        for (const suspect of [hold, crypto.randomUUID()]) {
          const prior = {
            transactions: [h.transactionId, suspect].map(transactionId => ({ transactionId,
              categoryId: chosen, categorySource: "manual" })),
            pairs: [{ merchantKey: merchant, titleKey: null, pair: null }],
            settings: [{ merchantKey: merchant, settings: null }],
          };
          await become(tx, "authenticated", h.memberId);
          results.push(await attempt(tx, sp => sp`select public.undo_pick(${sp.json(prior)}::jsonb)`));
          await becomeOwner(tx);
          expect(await state(tx, ids, merchant)).toEqual(before);
        }
        expect(results.map(({ refused, code, message }) => ({ refused, code, message })))
          .toEqual([{ refused: true, code: "22023", message: results[0]!.message },
            { refused: true, code: "22023", message: results[0]!.message }]);
      });
    });

    it(`a pick planned while a hold was pending is refused whole once it has become ${holdState}`, async () => {
      await inRolledBackTransaction(sql, async (tx) => {
        const h = await seedHousehold(tx);
        const chosen = await insertCategory(tx);
        const hold = await insertHold(tx, h, "pending", { label: "Invented hold that moves on" });
        // The plan the screen built while the hold was listed; the sync moves it on before the tap.
        const plan = { transactions: [h.transactionId, hold].map((transactionId) => ({
          transactionId, categoryId: chosen, categorySource: "manual" })), pairs: [], mixed: [] };
        await tx`update public.transactions set hold_state = ${holdState},
          paired_with = ${holdState === "paired" ? h.transactionId : null} where id = ${hold}`;
        await become(tx, "authenticated", h.memberId);
        const result = await attempt(tx, (sp) => sp`select public.pick_category(${sp.json(plan)}::jsonb)`);
        await becomeOwner(tx);
        expect(result.refused).toBe(true);
        expect(await category(tx, h.transactionId)).toBeNull();
        expect(await category(tx, hold)).toBeNull();
      });
    });

    it(`Cofnij of a pick that included a pending hold is refused whole once the hold is ${holdState}`, async () => {
      await inRolledBackTransaction(sql, async (tx) => {
        const h = await seedHousehold(tx);
        const chosen = await insertCategory(tx);
        const hold = await insertHold(tx, h, "pending", { label: "Invented hold undone late" });
        const plan = { transactions: [h.transactionId, hold].map((transactionId) => ({
          transactionId, categoryId: chosen, categorySource: "manual" })), pairs: [], mixed: [] };
        await become(tx, "authenticated", h.memberId);
        const [picked] = await tx<{ prior: unknown }[]>`select public.pick_category(${tx.json(plan)}::jsonb) as prior`;
        await becomeOwner(tx);
        await tx`update public.transactions set hold_state = ${holdState},
          paired_with = ${holdState === "paired" ? h.transactionId : null} where id = ${hold}`;
        await become(tx, "authenticated", h.memberId);
        const result = await attempt(tx, (sp) => sp`
          select public.undo_pick(${sp.json(JSON.parse(JSON.stringify((picked!.prior as { prior: unknown }).prior)))}::jsonb)`);
        await becomeOwner(tx);
        expect(result.refused).toBe(true);
        expect(await category(tx, h.transactionId)).toBe(chosen);
        expect(await category(tx, hold)).toBe(chosen);
      });
    });
  }

  it("does not apply pairs or settings when the prior state has no transactions", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const merchant = `INVENTED EMPTY UNDO ${crypto.randomUUID()}`;
      await tx`insert into public.merchant_categories (merchant_key, category_id, origin)
        values (${merchant}, ${h.categoryId}, 'import')`;
      await tx`insert into public.merchant_settings (merchant_key, is_mixed, mixed_source)
        values (${merchant}, true, 'automatic')`;
      const before = await state(tx, [h.transactionId], merchant);
      const prior = { transactions: [],
        pairs: [{ merchantKey: merchant, titleKey: null, pair: null }],
        settings: [{ merchantKey: merchant, settings: null }] };
      await become(tx, "authenticated", h.memberId);
      const result = await attempt(tx, sp => sp`select public.undo_pick(${sp.json(prior)}::jsonb)`);
      await becomeOwner(tx);
      expect(result.refused).toBe(true);
      expect(result.code).toBe("22023");
      expect(await state(tx, [h.transactionId], merchant)).toEqual(before);
    });
  });

  it("still undoes a legitimate multi-BOOK pick and its merchant pair", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const chosen = await insertCategory(tx);
      const merchant = `INVENTED BULK UNDO ${crypto.randomUUID()}`;
      const [second] = await tx<{ id: string }[]>`insert into public.transactions
        (account_id, entry_reference, booking_date, transaction_date_resolved, status,
         amount_minor, currency, direction, raw_payload_id, merchant_display)
        values (${h.accountId}, ${`invented-bulk-book-${crypto.randomUUID()}`}, '2026-02-04',
          '2026-02-04', 'BOOK', 321, 'PLN', 'DBIT', ${h.rawPayloadId}, 'Invented second shop') returning id`;
      const ids = [h.transactionId, second!.id];
      await become(tx, "authenticated", h.memberId);
      const plan = { transactions: ids.map(transactionId => ({ transactionId,
        categoryId: chosen, categorySource: "manual" })),
        pairs: [{ merchantKey: merchant, titleKey: null, categoryId: chosen, origin: "user", sourceIds: [h.transactionId] }],
        mixed: [] };
      const [picked] = await tx<{ prior: unknown }[]>`select public.pick_category(${tx.json(plan)}::jsonb) as prior`;
      expect(await category(tx, ids[0]!)).toBe(chosen);
      expect(await category(tx, ids[1]!)).toBe(chosen);
      await tx`select public.undo_pick(${tx.json(JSON.parse(JSON.stringify((picked!.prior as { prior: unknown }).prior)))}::jsonb)`;
      await becomeOwner(tx);
      expect(await category(tx, ids[0]!)).toBeNull();
      expect(await category(tx, ids[1]!)).toBeNull();
      expect((await state(tx, ids, merchant)).pairs).toHaveLength(0);
    });
  });
});

describe("AC12, phase 2: a pending hold is picked and undone like any row", () => {
  it("a merchant-memory pick naming the pending hold categorises it, and Cofnij restores it (replaces phase 1's 'pending stays untouched')", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const chosen = await insertCategory(tx);
      const merchant = `INVENTED PENDING MERCHANT ${crypto.randomUUID()}`;
      await tx`update public.transactions set merchant_key = ${merchant},
        merchant_display = 'Invented pending merchant', merchant_source = 'description'
        where id = ${h.transactionId}`;
      const hold = await insertHold(tx, h, "pending", { label: "Invented pending merchant", merchant, categoryId: h.categoryId });
      const plan = {
        transactions: [h.transactionId, hold].map((transactionId) => ({ transactionId, categoryId: chosen, categorySource: "manual" })),
        pairs: [{ merchantKey: merchant, titleKey: null, categoryId: chosen, origin: "user", sourceIds: [h.transactionId] }],
        mixed: [],
      };
      const before = await state(tx, [h.transactionId, hold], merchant);
      await become(tx, "authenticated", h.memberId);
      const [result] = await tx<{ prior: unknown }[]>`select public.pick_category(${tx.json(plan)}::jsonb) as prior`;
      expect(await category(tx, hold)).toBe(chosen);
      expect(await category(tx, h.transactionId)).toBe(chosen);
      await tx`select public.undo_pick(${tx.json(JSON.parse(JSON.stringify((result!.prior as { prior: unknown }).prior)))}::jsonb)`;
      await becomeOwner(tx);
      expect(await state(tx, [h.transactionId, hold], merchant)).toEqual(before);
    });
  });

  it("an all-uncategorised plan containing a pending hold categorises both, and one undo restores both (replaces phase 1's refusal)", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const chosen = await insertCategory(tx);
      const hold = await insertHold(tx, h, "pending", { label: "Invented bulk pending hold" });
      await become(tx, "authenticated", h.memberId);
      const plan = {
        transactions: [h.transactionId, hold].map((transactionId) => ({ transactionId, categoryId: chosen, categorySource: "manual" })),
        pairs: [], mixed: [],
      };
      const [picked] = await tx<{ prior: unknown }[]>`select public.pick_category(${tx.json(plan)}::jsonb) as prior`;
      expect(await category(tx, h.transactionId)).toBe(chosen);
      expect(await category(tx, hold)).toBe(chosen);
      await tx`select public.undo_pick(${tx.json(JSON.parse(JSON.stringify((picked!.prior as { prior: unknown }).prior)))}::jsonb)`;
      await becomeOwner(tx);
      expect(await category(tx, h.transactionId)).toBeNull();
      expect(await category(tx, hold)).toBeNull();
    });
  });

  it("a caller-supplied undo payload naming a pending hold is applied (replaces phase 1's refusal)", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const hold = await insertHold(tx, h, "pending", { label: "Invented pending undo" });
      const prior = { transactions: [{ transactionId: hold, categoryId: h.categoryId, categorySource: "manual" }],
        pairs: [], settings: [] };
      await become(tx, "authenticated", h.memberId);
      const result = await attempt(tx, (sp) => sp`select public.undo_pick(${sp.json(prior)}::jsonb)`);
      await becomeOwner(tx);
      expect(result.refused).toBe(false);
      expect(await category(tx, hold)).toBe(h.categoryId);
    });
  });

  it("a pending hold in a closed month accepts a member's pick and undo like a booked row", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const chosen = await insertCategory(tx);
      const hold = await insertHold(tx, h, "pending", { label: "Invented closed-month hold", date: "2026-02-20" });
      await tx`insert into public.closed_months (month, closed_by) values ('2026-02-01', ${h.memberId})`;
      await become(tx, "authenticated", h.memberId);
      const onlyHold = { transactions: [{ transactionId: hold, categoryId: chosen, categorySource: "manual" }], pairs: [], mixed: [] };
      const picked = await attempt(tx, (sp) => sp`select public.pick_category(${sp.json(onlyHold)}::jsonb)`);
      const undone = await attempt(tx, (sp) => sp`select public.undo_pick(${sp.json({
        transactions: [{ transactionId: hold, categoryId: chosen, categorySource: "manual" }], pairs: [], settings: [],
      })}::jsonb)`);
      // A booked row uses the same member path.
      const bookPicked = await attempt(tx, (sp) => sp`select public.pick_category(${sp.json({
        transactions: [{ transactionId: h.transactionId, categoryId: chosen, categorySource: "manual" }], pairs: [], mixed: [],
      })}::jsonb)`);
      await becomeOwner(tx);
      expect(picked.refused).toBe(false);
      expect(undone.refused).toBe(false);
      expect(bookPicked.refused).toBe(false);
      expect(await category(tx, hold)).toBe(chosen);
    });
  });
});

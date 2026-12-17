/** Job 2 step 1.4: invented fixtures; every test transaction is rolled back. */
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";
import {
  attempt, become, becomeOwner, connect, createUser, inRolledBackTransaction,
  insertCategory, insertTransaction, provision, seedHousehold,
} from "../rls/support.ts";

let sql: Sql;
beforeAll(async () => { sql = await connect(); }, 30_000);
afterAll(async () => { if (sql) await sql.end({ timeout: 5 }); });

const plan = (ids: string[], categoryId: string) => ({
  transactions: ids.map(transactionId => ({ transactionId, categoryId, categorySource: "manual" })),
  pairs: [], mixed: [],
});
async function pick(tx: TransactionSql, ids: string[], categoryId: string) {
  const [result] = await tx<{ prior: unknown }[]>`
    select public.pick_category(${tx.json(plan(ids, categoryId))}::jsonb) as prior`;
  return (result!.prior as { prior: unknown }).prior;
}
async function cleared(tx: TransactionSql, transactionId: string) {
  return tx<{ user_id: string }[]>`select user_id from public.transaction_cleared
    where transaction_id = ${transactionId} order by user_id`;
}

it("AC2 single pick and undo clear the caller once, never the other member", async () => {
  await inRolledBackTransaction(sql, async tx => {
    const h = await seedHousehold(tx);
    const b = await createUser(tx, "other-member"); await provision(tx, b);
    const first = await insertCategory(tx), second = await insertCategory(tx);
    await become(tx, "authenticated", h.memberId);
    const prior = await pick(tx, [h.transactionId], first);
    expect(await cleared(tx, h.transactionId)).toEqual([{ user_id: h.memberId }]);
    await pick(tx, [h.transactionId], second);
    await tx`select public.undo_pick(${tx.json(JSON.parse(JSON.stringify(prior)))}::jsonb)`;
    expect(await cleared(tx, h.transactionId)).toEqual([{ user_id: h.memberId }]);
    await become(tx, "authenticated", b);
    expect(await cleared(tx, h.transactionId)).toEqual([]); // own-row visibility
    await pick(tx, [h.transactionId], first);
    await becomeOwner(tx);
    expect((await cleared(tx, h.transactionId)).map(r => r.user_id).sort())
      .toEqual([b, h.memberId].sort());
  });
});

it("AC2 bulk pick clears every selected row including one already cleared", async () => {
  await inRolledBackTransaction(sql, async tx => {
    const h = await seedHousehold(tx);
    const b = await createUser(tx, "other-member"); await provision(tx, b);
    const second = await insertTransaction(tx, h.accountId, h.rawPayloadId);
    const category = await insertCategory(tx);
    await become(tx, "authenticated", h.memberId);
    await pick(tx, [h.transactionId], h.categoryId);
    await pick(tx, [h.transactionId, second], category);
    expect(await cleared(tx, h.transactionId)).toEqual([{ user_id: h.memberId }]);
    expect(await cleared(tx, second)).toEqual([{ user_id: h.memberId }]);
    await becomeOwner(tx);
    expect((await cleared(tx, second)).some(r => r.user_id === b)).toBe(false);
  });
});

it("AC2 own-transfer category pick clears only the picker", async () => {
  await inRolledBackTransaction(sql, async tx => {
    const h = await seedHousehold(tx);
    const b = await createUser(tx, "other-member"); await provision(tx, b);
    const [own] = await tx<{ id: string }[]>`insert into public.categories (name, is_own_transfer)
      values ('Invented own transfer', true) returning id`;
    await become(tx, "authenticated", b);
    await pick(tx, [h.transactionId], own!.id);
    await becomeOwner(tx);
    expect(await cleared(tx, h.transactionId)).toEqual([{ user_id: b }]);
  });
});

it("AC2 other member's cash category edit clears the editor, not the creator", async () => {
  await inRolledBackTransaction(sql, async tx => {
    const h = await seedHousehold(tx);
    const b = await createUser(tx, "cash-editor"); await provision(tx, b);
    const next = await insertCategory(tx);
    await become(tx, "authenticated", h.memberId);
    const [cash] = await tx<{ id: string }[]>`insert into public.transactions
      (origin, transaction_date_resolved, status, amount_minor, currency, direction,
       merchant_display, category_id, category_source)
      values ('manual', '2026-02-03', 'BOOK', 123, 'PLN', 'DBIT', 'Invented cash',
        ${h.categoryId}, 'manual') returning id`;
    await become(tx, "authenticated", b);
    await tx`update public.transactions set category_id = ${next}, category_source = 'manual'
      where id = ${cash!.id}`;
    await becomeOwner(tx);
    expect(await cleared(tx, cash!.id)).toEqual([{ user_id: b }]);
  });
});

it("AC2 Ignoruj on and off clear once; no-op and unrelated edit do not clear", async () => {
  await inRolledBackTransaction(sql, async tx => {
    const h = await seedHousehold(tx);
    const other = await insertTransaction(tx, h.accountId, h.rawPayloadId);
    // An unrelated imported-data edit comes from the sync, not a member.
    await become(tx, "service_role", null);
    await tx`update public.transactions set description_raw = 'Invented description'
      where id = ${h.transactionId}`;
    await become(tx, "authenticated", h.memberId);
    await tx`update public.transactions set category_id = category_id,
      excluded_from_totals = excluded_from_totals where id = ${h.transactionId}`;
    expect(await cleared(tx, h.transactionId)).toEqual([]);
    await tx`update public.transactions set excluded_from_totals = true where id = ${other}`;
    await tx`update public.transactions set excluded_from_totals = false where id = ${other}`;
    expect(await cleared(tx, other)).toEqual([{ user_id: h.memberId }]);
  });
});

it("must not clear: service_role categorisation and pair_hold do not create member rows", async () => {
  await inRolledBackTransaction(sql, async tx => {
    const h = await seedHousehold(tx);
    const [hold] = await tx<{ id: string }[]>`insert into public.transactions
      (account_id, entry_reference, transaction_date, transaction_date_resolved,
       status, amount_minor, currency, direction, raw_payload_id, category_id, category_source)
      values (${h.accountId}, ${crypto.randomUUID()}, '2026-02-03', '2026-02-03',
        'HOLD', 123, 'PLN', 'DBIT', ${h.rawPayloadId}, ${h.categoryId}, 'merchant') returning id`;
    const booked = await insertTransaction(tx, h.accountId, h.rawPayloadId);
    await become(tx, "service_role", null);
    await tx`update public.transactions set category_id = ${h.categoryId}, category_source = 'merchant'
      where id = ${h.transactionId}`;
    await tx`select public.pair_hold(${hold!.id}::uuid, ${booked}::uuid)`;
    await becomeOwner(tx);
    expect(await cleared(tx, h.transactionId)).toEqual([]);
    expect(await cleared(tx, hold!.id)).toEqual([]);
    expect(await cleared(tx, booked)).toEqual([]);
  });
});

it("soft close: a closed-month category pick clears the transaction as in an open month", async () => {
  await inRolledBackTransaction(sql, async tx => {
    const h = await seedHousehold(tx);
    const category = await insertCategory(tx);
    await become(tx, "authenticated", h.memberId);
    await tx`insert into public.closed_months (month) values ('2026-02-01')`;
    const refused = await attempt(tx, sp => sp`select public.pick_category(${sp.json(plan([h.transactionId], category))}::jsonb)`);
    expect(refused.refused).toBe(false);
    await becomeOwner(tx);
    expect(await cleared(tx, h.transactionId)).toHaveLength(1);
  });
});

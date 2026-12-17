/** Job 5 step 2.2 verification. Invented fixtures; every write rolls back. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";
import {
  attempt, become, becomeOwner, connect, inRolledBackTransaction,
  insertCategory, seedHousehold, type Household,
} from "../rls/support.ts";

let sql: Sql;
beforeAll(async () => { sql = await connect(); }, 30_000);
afterAll(async () => { if (sql) await sql.end({ timeout: 5 }); });

async function add(tx: TransactionSql, h: Household, status: "HOLD" | "BOOK", date: string, category: string | null = null, source: string | null = null, excluded = false) {
  const [row] = await tx<{ id: string }[]>`insert into public.transactions
    (account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved,
     status, amount_minor, currency, direction, merchant_display, raw_payload_id,
     category_id, category_source, excluded_from_totals)
    values (${h.accountId}, ${`invented-carry-${crypto.randomUUID()}`},
      ${status === "BOOK" ? date : null}, ${date}, ${date}, ${status}, 4321, 'PLN', 'DBIT',
      'Invented paper shop', ${h.rawPayloadId}, ${category}, ${source}, ${excluded}) returning id`;
  return row!.id;
}
async function row(tx: TransactionSql, id: string) {
  const [found] = await tx<{ category_id: string | null; category_source: string | null;
    excluded_from_totals: boolean; transaction_date_resolved: string; hold_state: string | null;
    paired_with: string | null }[]>`select category_id, category_source, excluded_from_totals,
      transaction_date_resolved::text, hold_state, paired_with from public.transactions where id = ${id}`;
  return found!;
}
async function on(tx: TransactionSql) {
  await tx`update private.carry_settings set carry = true`;
}
async function pair(tx: TransactionSql, hold: string, booked: string) {
  await become(tx, "service_role", null);
  await tx`select public.pair_hold(${hold}::uuid, ${booked}::uuid)`;
  await becomeOwner(tx);
}
async function log(tx: TransactionSql, id: string) {
  return tx<{ field: string; source: string; old_value: unknown; new_value: unknown }[]>`
    select field, source, old_value, new_value from public.activity_log
    where entity = 'transaction' and entity_id = ${id} order by id`;
}

describe("job 5 step 2.2 carries", () => {
  it("S9/AC4: switch is seeded off and an off pairing changes no booked column", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const [setting] = await tx<{ carry: boolean }[]>`select carry from private.carry_settings`;
      expect(setting?.carry).toBe(false);
      const h = await seedHousehold(tx);
      const hold = await add(tx, h, "HOLD", "2026-03-10", h.categoryId, "manual", true);
      const booked = await add(tx, h, "BOOK", "2026-03-11");
      const [before] = await tx`select * from public.transactions where id = ${booked}`;
      await pair(tx, hold, booked);
      const [after] = await tx`select * from public.transactions where id = ${booked}`;
      expect(after).toEqual(before);
      expect(await row(tx, hold)).toMatchObject({ hold_state: "paired", paired_with: booked });
    });
  });

  it("AC4a/AC8: carries category and source, exclusion and purchase date; retry has no second log", async () => {
    await inRolledBackTransaction(sql, async tx => {
      await on(tx);
      const h = await seedHousehold(tx);
      const hold = await add(tx, h, "HOLD", "2026-03-10", h.categoryId, "manual", true);
      const booked = await add(tx, h, "BOOK", "2026-03-11");
      await pair(tx, hold, booked);
      expect(await row(tx, booked)).toMatchObject({ category_id: h.categoryId,
        category_source: "manual", excluded_from_totals: true, transaction_date_resolved: "2026-03-10" });
      const first = await log(tx, booked);
      expect(first).toEqual(expect.arrayContaining([
        expect.objectContaining({ field: "category_id", source: "hold", new_value: h.categoryId }),
        expect.objectContaining({ field: "excluded_from_totals", source: "hold", new_value: true }),
      ]));
      await pair(tx, hold, booked);
      expect(await log(tx, booked)).toEqual(first);
    });
  });

  it("defaults: an unlabelled, non-excluded hold never erases a booked category or exclusion; no-change carry writes no log", async () => {
    await inRolledBackTransaction(sql, async tx => {
      await on(tx);
      const h = await seedHousehold(tx);
      const hold = await add(tx, h, "HOLD", "2026-03-11");
      const booked = await add(tx, h, "BOOK", "2026-03-11", h.categoryId, "merchant", true);
      const before = await row(tx, booked);
      const [physicalBefore] = await tx<{ tid: string }[]>`select ctid::text as tid from public.transactions where id = ${booked}`;
      const beforeLog = await log(tx, booked);
      await pair(tx, hold, booked);
      expect(await row(tx, booked)).toEqual(before);
      const [physicalAfter] = await tx<{ tid: string }[]>`select ctid::text as tid from public.transactions where id = ${booked}`;
      expect(physicalAfter?.tid).toBe(physicalBefore?.tid);
      expect(await log(tx, booked)).toEqual(beforeLog);
    });
  });

  it("AC4a/AC14: a human category on a booked row wins, but an older merchant category loses to the hold's merchant category", async () => {
    await inRolledBackTransaction(sql, async tx => {
      await on(tx);
      const h = await seedHousehold(tx);
      const other = await insertCategory(tx);
      const human = await add(tx, h, "BOOK", "2026-03-11", other, "manual");
      const merchant = await add(tx, h, "BOOK", "2026-03-11", other, "merchant");
      const hold1 = await add(tx, h, "HOLD", "2026-03-10", h.categoryId, "merchant");
      const hold2 = await add(tx, h, "HOLD", "2026-03-10", h.categoryId, "merchant");
      await pair(tx, hold1, human);
      await pair(tx, hold2, merchant);
      expect(await row(tx, human)).toMatchObject({ category_id: other, category_source: "manual" });
      expect(await row(tx, merchant)).toMatchObject({ category_id: h.categoryId, category_source: "merchant" });
    });
  });

  it("S10/AC4a: an expired hold can still pair and carry", async () => {
    await inRolledBackTransaction(sql, async tx => {
      await on(tx);
      const h = await seedHousehold(tx);
      const hold = await add(tx, h, "HOLD", "2026-03-10", h.categoryId, "manual", true);
      const booked = await add(tx, h, "BOOK", "2026-03-11");
      await become(tx, "service_role", null);
      await tx`update public.transactions set hold_state = 'expired' where id = ${hold}`;
      await becomeOwner(tx);
      await pair(tx, hold, booked);
      expect(await row(tx, hold)).toMatchObject({ hold_state: "paired", paired_with: booked });
      expect(await row(tx, booked)).toMatchObject({ category_id: h.categoryId, excluded_from_totals: true });
    });
  });

  it("soft close AC4: category and exclusion carry into a closed booked month; direct writes also work", async () => {
    await inRolledBackTransaction(sql, async tx => {
      await on(tx);
      const h = await seedHousehold(tx);
      const hold = await add(tx, h, "HOLD", "2026-03-10", h.categoryId, "manual", true);
      const booked = await add(tx, h, "BOOK", "2026-03-11");
      await tx`insert into public.closed_months (month, closed_by) values ('2026-03-01', ${h.memberId})`;
      await pair(tx, hold, booked);
      expect(await row(tx, booked)).toMatchObject({ category_id: h.categoryId, excluded_from_totals: true,
        transaction_date_resolved: "2026-03-10" });
      const [openDay] = await tx<{ day: string }[]>`select to_char(
        (date_trunc('month', now() at time zone 'Europe/Warsaw') + interval '2 days')::date,
        'YYYY-MM-DD') as day`;
      const openHold = await add(tx, h, "HOLD", openDay!.day, h.categoryId, "manual", true);
      const openBooked = await add(tx, h, "BOOK", openDay!.day);
      await pair(tx, openHold, openBooked);
      const comparable = async (id: string) => (await log(tx, id)).map(entry =>
        entry.field === "transaction_date_resolved"
          ? { ...entry, old_value: "open-or-closed-day", new_value: "hold-day" }
          : entry);
      expect(await comparable(booked)).toEqual(await comparable(openBooked));
      await become(tx, "service_role", null);
      const direct = await attempt(tx, sp => sp`update public.transactions set excluded_from_totals = false where id = ${booked}`);
      expect(direct.refused).toBe(false);
      expect((await row(tx, booked)).excluded_from_totals).toBe(false);
    });
  });

  it("soft close AC4: a carried date in a closed month also pairs and can be edited", async () => {
    await inRolledBackTransaction(sql, async tx => {
      await on(tx);
      const h = await seedHousehold(tx);
      const hold = await add(tx, h, "HOLD", "2026-02-28", h.categoryId, "manual", true);
      const booked = await add(tx, h, "BOOK", "2026-03-01");
      await tx`insert into public.closed_months (month, closed_by) values ('2026-02-01', ${h.memberId})`;
      await pair(tx, hold, booked);
      expect(await row(tx, booked)).toMatchObject({ transaction_date_resolved: "2026-02-28", excluded_from_totals: true });
      await become(tx, "service_role", null);
      const direct = await attempt(tx, sp => sp`update public.transactions set excluded_from_totals = false where id = ${booked}`);
      expect(direct.refused).toBe(false);
      expect((await row(tx, booked)).excluded_from_totals).toBe(false);
    });
  });

  it("soft close AC4/§6: service_role needs no hold exception, but finhub.source still drives the log", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const h = await seedHousehold(tx);
      const booked = await add(tx, h, "BOOK", "2026-03-11");
      await tx`insert into public.closed_months (month, closed_by) values ('2026-03-01', ${h.memberId})`;
      await become(tx, "service_role", null);
      const without = await attempt(tx, sp => sp`update public.transactions
        set category_id = ${h.categoryId}, category_source = 'manual', excluded_from_totals = true
        where id = ${booked}`);
      expect(without.refused).toBe(false);
      await tx`update public.transactions set category_id = null, category_source = null, excluded_from_totals = false where id = ${booked}`;
      await tx`select set_config('finhub.source', 'hold', true)`;
      const withHold = await attempt(tx, sp => sp`update public.transactions
        set category_id = ${h.categoryId}, category_source = 'manual', excluded_from_totals = true
        where id = ${booked}`);
      expect(withHold.refused).toBe(false);
      await becomeOwner(tx);
      expect(await row(tx, booked)).toMatchObject({ category_id: h.categoryId, excluded_from_totals: true });
      expect(await log(tx, booked)).toEqual(expect.arrayContaining([
        expect.objectContaining({ field: "category_id", source: "hold", new_value: h.categoryId }),
        expect.objectContaining({ field: "excluded_from_totals", source: "hold", new_value: true }),
      ]));
    });
  });

  it("AC14: real member pick and exclusion RPC on pending hold carry to booked; booked human pick stays", async () => {
    await inRolledBackTransaction(sql, async tx => {
      await on(tx);
      const h = await seedHousehold(tx);
      const chosen = await insertCategory(tx);
      const hold = await add(tx, h, "HOLD", "2026-03-10");
      const booked = await add(tx, h, "BOOK", "2026-03-11");
      await become(tx, "authenticated", h.memberId);
      const plan = { transactions: [{ transactionId: hold, categoryId: h.categoryId, categorySource: "manual" }], pairs: [], mixed: [] };
      await tx`select public.pick_category(${tx.json(plan)}::jsonb)`;
      await tx`select public.set_excluded(${hold}::uuid, true)`;
      await becomeOwner(tx);
      await pair(tx, hold, booked);
      expect(await row(tx, booked)).toMatchObject({ category_id: h.categoryId, category_source: "manual", excluded_from_totals: true });
      const secondHold = await add(tx, h, "HOLD", "2026-03-10", h.categoryId, "manual");
      const secondBook = await add(tx, h, "BOOK", "2026-03-11");
      await become(tx, "authenticated", h.memberId);
      await tx`select public.pick_category(${tx.json({ transactions: [{ transactionId: secondBook, categoryId: chosen, categorySource: "manual" }], pairs: [], mixed: [] })}::jsonb)`;
      await becomeOwner(tx);
      await pair(tx, secondHold, secondBook);
      expect(await row(tx, secondBook)).toMatchObject({ category_id: chosen, category_source: "manual" });
    });
  });

  it("date pin: paired date resists member and service_role updates, even forged settings; unpaired date remains editable", async () => {
    await inRolledBackTransaction(sql, async tx => {
      await on(tx);
      const h = await seedHousehold(tx);
      const hold = await add(tx, h, "HOLD", "2026-03-10");
      const booked = await add(tx, h, "BOOK", "2026-03-11");
      const unpaired = await add(tx, h, "BOOK", "2026-03-11");
      await pair(tx, hold, booked);
      for (const role of ["authenticated", "service_role"] as const) {
        await become(tx, role, role === "authenticated" ? h.memberId : null);
        const change = await attempt(tx, sp => sp`update public.transactions set transaction_date_resolved = '2026-03-12' where id = ${booked}`);
        expect(change.refused).toBe(role === "authenticated");
        if (role === "authenticated") expect(change.code).toBe("42501");
        await becomeOwner(tx);
        expect((await row(tx, booked)).transaction_date_resolved).toBe("2026-03-10");
      }
      await become(tx, "service_role", null);
      await tx`select set_config('finhub.source', 'hold', true)`;
      await tx`select set_config('finhub.pair_hold', ${booked}, true)`;
      await tx`update public.transactions set transaction_date_resolved = '2026-03-12' where id = ${booked}`;
      await tx`update public.transactions set transaction_date_resolved = '2026-03-12' where id = ${unpaired}`;
      await becomeOwner(tx);
      expect((await row(tx, booked)).transaction_date_resolved).toBe("2026-03-10");
      expect((await row(tx, unpaired)).transaction_date_resolved).toBe("2026-03-12");
    });
  });

  it("privileges: only service_role executes pair_hold; no app role reads or writes the private switch", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const h = await seedHousehold(tx);
      const hold = await add(tx, h, "HOLD", "2026-03-10");
      const booked = await add(tx, h, "BOOK", "2026-03-11");
      for (const [role, uid, aal] of [
        ["anon", null, "aal2"], ["authenticated", h.memberId, "aal2"],
        ["authenticated", h.outsiderId, "aal2"], ["authenticated", h.memberId, "aal1"],
        ["service_role", null, "aal2"],
      ] as const) {
        await become(tx, role, uid, aal);
        const select = await attempt(tx, sp => sp`select * from private.carry_settings`);
        const update = await attempt(tx, sp => sp`update private.carry_settings set carry = true`);
        expect(select.refused, `${role}/${aal} SELECT`).toBe(true);
        expect(update.refused, `${role}/${aal} UPDATE`).toBe(true);
        if (role !== "service_role") {
          const run = await attempt(tx, sp => sp`select public.pair_hold(${hold}::uuid, ${booked}::uuid)`);
          expect(run.code, `${role}/${aal} pair`).toBe("42501");
        }
        await becomeOwner(tx);
      }
      await pair(tx, hold, booked);
      expect((await row(tx, hold)).hold_state).toBe("paired");
      const policies = await tx<{ schemaname: string; tablename: string; policyname: string; qual: string | null; with_check: string | null }[]>`
        select schemaname, tablename, policyname, qual, with_check from pg_policies
        where schemaname = 'private' and tablename = 'carry_settings'`;
      expect(policies).toEqual([]);
    });
  });
});

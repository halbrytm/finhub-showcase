/** Job 5 step 2.4: invented fixtures only; every write is rolled back. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";
import { isNewToMember } from "../../supabase/functions/_shared/seen/rule.ts";
import { attempt, become, becomeOwner, connect, createUser, inRolledBackTransaction,
  provision, seedHousehold, type Household } from "../rls/support.ts";

let sql: Sql;
beforeAll(async () => { sql = await connect(); });
afterAll(async () => { if (sql) await sql.end({ timeout: 5 }); });

async function transaction(tx: TransactionSql, h: Household, status: "HOLD" | "BOOK", date: string) {
  const [row] = await tx<{ id: string }[]>`insert into public.transactions
    (account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved,
     status, amount_minor, currency, direction, raw_payload_id)
    values (${h.accountId}, ${`invented-24-${crypto.randomUUID()}`},
      ${status === "BOOK" ? date : null}, ${date}, ${date}, ${status}, 2371, 'PLN', 'DBIT', ${h.rawPayloadId})
    returning id`;
  return row!.id;
}
async function pair(tx: TransactionSql, hold: string, booked: string) {
  await become(tx, "service_role", null);
  await tx`select public.pair_hold(${hold}::uuid, ${booked}::uuid)`;
  await becomeOwner(tx);
}
async function comment(tx: TransactionSql, id: string) {
  const [row] = await tx<{ body: string; updated_by: string; transaction_id: string }[]>`
    select body, updated_by, transaction_id from public.transaction_comments where transaction_id = ${id}`;
  return row;
}
async function bookedState(tx: TransactionSql, id: string) {
  const [row] = await tx<{ inserted_at: string; origin: "bank"; created_by: string | null;
    excluded_from_totals: boolean }[]>`select inserted_at::text, origin, created_by, excluded_from_totals
    from public.transactions where id = ${id}`;
  return row!;
}

describe("job 5 step 2.4 carries", () => {
  it("switch off leaves comments, cleared rows, and booked inserted_at unchanged", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const h = await seedHousehold(tx);
      const hold = await transaction(tx, h, "HOLD", "2026-03-10");
      const booked = await transaction(tx, h, "BOOK", "2026-03-11");
      await become(tx, "authenticated", h.memberId);
      await tx`select public.save_comment(${hold}::uuid, 'Invented hold note')`;
      await becomeOwner(tx);
      const before = await bookedState(tx, booked);
      const holdComment = await comment(tx, hold);
      const [holdCleared] = await tx`select * from public.transaction_cleared where transaction_id = ${hold}`;
      await pair(tx, hold, booked);
      expect(await bookedState(tx, booked)).toEqual(before);
      expect(await comment(tx, booked)).toBeUndefined();
      expect(await comment(tx, hold)).toEqual(holdComment);
      const cleared = await tx`select * from public.transaction_cleared where transaction_id = ${booked}`;
      expect(cleared).toEqual([]);
      expect(holdCleared).toBeDefined();
    });
  });

  it("AC4a/AC14: real comment RPC and clear pass to booked, only for that member; inserted_at passes and guard holds", async () => {
    await inRolledBackTransaction(sql, async tx => {
      await tx`update private.carry_settings set carry = true`;
      const h = await seedHousehold(tx);
      const other = await createUser(tx, "other-member");
      await provision(tx, other);
      const hold = await transaction(tx, h, "HOLD", "2026-03-10");
      const booked = await transaction(tx, h, "BOOK", "2026-03-11");
      await tx`update public.member_seen set baseline = '2026-01-01T00:00:00Z' where user_id in (${h.memberId}, ${other})`;
      await tx`update public.transactions set inserted_at = '2026-03-10T10:00:00Z' where id = ${hold}`;
      await tx`update public.transactions set inserted_at = '2026-03-11T10:00:00Z' where id = ${booked}`;
      await become(tx, "authenticated", h.memberId);
      await tx`select public.save_comment(${hold}::uuid, 'Invented hold note')`;
      await becomeOwner(tx);
      const before = await comment(tx, hold);
      const [clearedHold] = await tx<{ cleared_at: string }[]>`select cleared_at::text from public.transaction_cleared
        where user_id = ${h.memberId} and transaction_id = ${hold}`;
      expect(clearedHold).toBeDefined();
      await pair(tx, hold, booked);
      expect(await comment(tx, hold)).toBeUndefined();
      expect(await comment(tx, booked)).toEqual({ ...before, transaction_id: booked });
      const after = await bookedState(tx, booked);
      expect(new Date(after.inserted_at).toISOString()).toBe("2026-03-10T10:00:00.000Z");
      const rows = await tx<{ user_id: string; cleared_at: string }[]>`select user_id, cleared_at::text
        from public.transaction_cleared where transaction_id = ${booked}`;
      expect(rows).toEqual([{ user_id: h.memberId, cleared_at: clearedHold!.cleared_at }]);
      const candidate = { id: booked, insertedAt: after.inserted_at, origin: after.origin, createdBy: after.created_by };
      const state = { seenAt: "2026-03-12T00:00:00Z", baseline: "2026-01-01T00:00:00Z" };
      expect(isNewToMember(candidate, { userId: h.memberId, state }, new Set(rows.map(r => r.user_id === h.memberId ? booked : "")))).toBe(false);
      expect(isNewToMember(candidate, { userId: other, state }, new Set(rows.filter(r => r.user_id === other).map(() => booked)))).toBe(true);
      await become(tx, "authenticated", h.memberId);
      const change = await attempt(tx, sp => sp`update public.transactions
        set inserted_at = '2026-03-12T00:00:00Z' where id = ${booked}`);
      expect(change.code).toBe("42501");
    });
  });

  it("AC8: moving a comment logs its transaction_id with source hold", async () => {
    await inRolledBackTransaction(sql, async tx => {
      await tx`update private.carry_settings set carry = true`;
      const h = await seedHousehold(tx);
      const hold = await transaction(tx, h, "HOLD", "2026-03-10");
      const booked = await transaction(tx, h, "BOOK", "2026-03-11");
      await become(tx, "authenticated", h.memberId);
      await tx`select public.save_comment(${hold}::uuid, 'Invented move')`;
      await becomeOwner(tx);
      await pair(tx, hold, booked);
      const rows = await tx<{ source: string; field: string; new_value: string }[]>`
        select source, field, new_value #>> '{}' as new_value from public.activity_log
        where entity = 'comment' and entity_id = ${booked} and field = 'transaction_id'`;
      expect(rows).toEqual([{ source: "hold", field: "transaction_id", new_value: booked }]);
    });
  });

  it("AC4a/AC8/AC10: both comments append exactly once, booked author and existing clear win", async () => {
    await inRolledBackTransaction(sql, async tx => {
      await tx`update private.carry_settings set carry = true`;
      const h = await seedHousehold(tx);
      const other = await createUser(tx, "booked-author"); await provision(tx, other);
      const hold = await transaction(tx, h, "HOLD", "2026-03-10");
      const booked = await transaction(tx, h, "BOOK", "2026-03-11");
      await become(tx, "authenticated", h.memberId);
      await tx`select public.save_comment(${hold}::uuid, 'Hold words')`;
      await become(tx, "authenticated", other);
      await tx`select public.save_comment(${booked}::uuid, 'Booked words')`;
      await becomeOwner(tx);
      const [prior] = await tx<{ cleared_at: string }[]>`select cleared_at::text from public.transaction_cleared
        where user_id = ${other} and transaction_id = ${booked}`;
      await pair(tx, hold, booked);
      expect(await comment(tx, booked)).toEqual({ body: "Booked words\n— z blokady:\nHold words", updated_by: other, transaction_id: booked });
      expect((await comment(tx, hold))?.body).toBe("Hold words");
      const [retained] = await tx<{ cleared_at: string }[]>`select cleared_at::text from public.transaction_cleared
        where user_id = ${other} and transaction_id = ${booked}`;
      expect(retained?.cleared_at).toBe(prior?.cleared_at);
      const before = await tx`select * from public.activity_log where entity = 'comment' and entity_id = ${booked} and source = 'hold'`;
      expect(before).toEqual(expect.arrayContaining([expect.objectContaining({ field: "body", source: "hold" })]));
      await pair(tx, hold, booked);
      expect((await comment(tx, booked))?.body).toBe("Booked words\n— z blokady:\nHold words");
      expect(await tx`select * from public.activity_log where entity = 'comment' and entity_id = ${booked} and source = 'hold'`).toEqual(before);
      const cleared = await tx`select user_id from public.transaction_cleared where transaction_id = ${booked}`;
      expect(cleared).toHaveLength(2);
    });
  });

  it("choice 1: an overflowing append ends in an ellipsis; with fewer than two slots it leaves booked text", async () => {
    await inRolledBackTransaction(sql, async tx => {
      await tx`update private.carry_settings set carry = true`;
      const h = await seedHousehold(tx);
      for (const [length, expected] of [[1980, "…"], [1990, null]] as const) {
        const hold = await transaction(tx, h, "HOLD", "2026-03-10");
        const booked = await transaction(tx, h, "BOOK", "2026-03-11");
        await become(tx, "authenticated", h.memberId);
        await tx`select public.save_comment(${hold}::uuid, ${"H".repeat(50)})`;
        await tx`select public.save_comment(${booked}::uuid, ${"B".repeat(length)})`;
        await becomeOwner(tx);
        await pair(tx, hold, booked);
        const body = (await comment(tx, booked))!.body;
        if (expected === null) expect(body).toBe("B".repeat(length));
        else expect(body).toBe("B".repeat(length) + "\n— z blokady:\n" + "H".repeat(5) + "…");
        expect((await comment(tx, hold))?.body).toBe("H".repeat(50));
      }
    });
  });

  it("AC9: all carries pass a closed booked month, including exclusion", async () => {
    await inRolledBackTransaction(sql, async tx => {
      await tx`update private.carry_settings set carry = true`;
      const h = await seedHousehold(tx);
      const hold = await transaction(tx, h, "HOLD", "2026-03-10");
      const booked = await transaction(tx, h, "BOOK", "2026-03-11");
      await tx`update public.transactions set category_id = ${h.categoryId}, category_source = 'manual',
        excluded_from_totals = true, inserted_at = '2026-03-10T10:00:00Z' where id = ${hold}`;
      await become(tx, "authenticated", h.memberId);
      await tx`select public.save_comment(${hold}::uuid, 'Invented closed-month note')`;
      await becomeOwner(tx);
      await tx`insert into public.closed_months (month, closed_by) values ('2026-03-01', ${h.memberId})`;
      await pair(tx, hold, booked);
      const [row] = await tx<{ category_id: string; excluded_from_totals: boolean }[]>`
        select category_id, excluded_from_totals from public.transactions where id = ${booked}`;
      expect(row).toEqual({ category_id: h.categoryId, excluded_from_totals: true });
      expect((await comment(tx, booked))?.body).toBe("Invented closed-month note");
      expect(await tx`select user_id from public.transaction_cleared where transaction_id = ${booked}`).toHaveLength(1);
      expect(new Date((await bookedState(tx, booked)).inserted_at).toISOString()).toBe("2026-03-10T10:00:00.000Z");
    });
  });

  it("§6: both job 2 tables already grant service_role the needed rights", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const rows = await tx<{ name: string; select_ok: boolean; insert_ok: boolean; update_ok: boolean }[]>`
        select c.relname as name,
          has_table_privilege('service_role', c.oid, 'SELECT') as select_ok,
          has_table_privilege('service_role', c.oid, 'INSERT') as insert_ok,
          has_table_privilege('service_role', c.oid, 'UPDATE') as update_ok
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relname in ('transaction_comments', 'transaction_cleared') order by c.relname`;
      expect(rows).toEqual([
        { name: "transaction_cleared", select_ok: true, insert_ok: true, update_ok: true },
        { name: "transaction_comments", select_ok: true, insert_ok: true, update_ok: true },
      ]);
    });
  });
});

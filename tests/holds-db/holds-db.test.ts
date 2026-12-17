/** Job 5 step 1.1: AC2, AC9, §4.1, §6 and §8. Invented rows only;
 * every fixture and write is rolled back with its test transaction.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";
import {
  attempt, become, becomeOwner, connect, inRolledBackTransaction,
  insertAccount, seedHousehold, type Household,
} from "../rls/support.ts";

let sql: Sql;
beforeAll(async () => { sql = await connect(); }, 30_000);
afterAll(async () => { if (sql) await sql.end({ timeout: 5 }); });

async function bank(
  tx: TransactionSql, h: Household, status: "BOOK" | "HOLD",
  options: { accountId?: string; entry?: string; date?: string; amount?: number } = {},
): Promise<string> {
  const date = options.date ?? "2026-03-12";
  const entry = options.entry ?? `invented-card-${crypto.randomUUID()}`;
  const [row] = await tx<{ id: string }[]>`insert into public.transactions
    (account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved,
     status, amount_minor, currency, direction, merchant_display, raw_payload_id)
    values (${options.accountId ?? h.accountId}, ${entry},
      ${status === "HOLD" ? null : date}, ${date}, ${date},
      ${status}, ${options.amount ?? 1234}, 'PLN', 'DBIT', 'Invented card shop', ${h.rawPayloadId})
    returning id`;
  if (!row) throw new Error("fixture insert returned no row");
  return row.id;
}

async function pair(tx: TransactionSql, holdId: string, bookedId: string): Promise<void> {
  await tx`select public.pair_hold(${holdId}::uuid, ${bookedId}::uuid)`;
}

async function state(tx: TransactionSql, id: string) {
  const [row] = await tx<{ status: string; hold_state: string | null; paired_with: string | null;
    booking_date: string | null; transaction_date_resolved: string; merchant_display: string | null;
    amount_minor: string; category_id: string | null; excluded_from_totals: boolean }[]>`
    select status, hold_state, paired_with, to_char(booking_date, 'YYYY-MM-DD') as booking_date,
      to_char(transaction_date_resolved, 'YYYY-MM-DD') as transaction_date_resolved,
      merchant_display, amount_minor, category_id, excluded_from_totals
    from public.transactions where id = ${id}`;
  if (!row) throw new Error("fixture row missing");
  return row;
}

describe("AC2 and §6 — bank hold shape and deduplication", () => {
  it("stores a hold without booking date, defaults it to pending, and upserts bank fields once per account/reference without changing state", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const entry = `invented-repeat-${crypto.randomUUID()}`;
      const holdId = await bank(tx, h, "HOLD", { entry });
      expect(await state(tx, holdId)).toMatchObject({ status: "HOLD", hold_state: "pending",
        paired_with: null, booking_date: null, transaction_date_resolved: "2026-03-12" });

      const [updated] = await tx<{ id: string }[]>`insert into public.transactions
        (account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved,
         status, amount_minor, currency, direction, merchant_display, raw_payload_id)
        values (${h.accountId}, ${entry}, null, '2026-03-12', '2026-03-12',
          'HOLD', 2345, 'PLN', 'DBIT', 'Invented updated shop', ${h.rawPayloadId})
        on conflict (account_id, entry_reference) do update set
          amount_minor = excluded.amount_minor, merchant_display = excluded.merchant_display,
          transaction_date_resolved = excluded.transaction_date_resolved,
          hold_state = excluded.hold_state, paired_with = excluded.paired_with
        returning id`;
      expect(updated?.id).toBe(holdId);
      expect(await state(tx, holdId)).toMatchObject({ hold_state: "pending", paired_with: null,
        merchant_display: "Invented updated shop" });
      expect(Number((await state(tx, holdId)).amount_minor)).toBe(2345);
      const [count] = await tx<{ n: number }[]>`select count(*)::int as n from public.transactions
        where account_id = ${h.accountId} and entry_reference = ${entry}`;
      expect(count?.n).toBe(1);
      const otherAccount = await insertAccount(tx, h.connectionId);
      const otherId = await bank(tx, h, "HOLD", { accountId: otherAccount, entry });
      expect(otherId).not.toBe(holdId);
    });
  });

  it("keeps BOOK bank booking dates mandatory, cash rows BOOK-only, and rejects other statuses", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const missingBooking = await attempt(tx, (sp) => sp`insert into public.transactions
        (account_id, entry_reference, booking_date, transaction_date_resolved,
         status, amount_minor, currency, direction, raw_payload_id)
        values (${h.accountId}, ${`invented-no-booking-${crypto.randomUUID()}`}, null, '2026-03-12',
          'BOOK', 1234, 'PLN', 'DBIT', ${h.rawPayloadId})`);
      expect(missingBooking.refused).toBe(true);
      const invalidStatus = await attempt(tx, (sp) => sp`insert into public.transactions
        (account_id, entry_reference, booking_date, transaction_date_resolved,
         status, amount_minor, currency, direction, raw_payload_id)
        values (${h.accountId}, ${`invented-invalid-${crypto.randomUUID()}`}, null, '2026-03-12',
          'PENDING', 1234, 'PLN', 'DBIT', ${h.rawPayloadId})`);
      expect(invalidStatus.refused).toBe(true);
      const cashHold = await attempt(tx, (sp) => sp`insert into public.transactions
        (origin, transaction_date_resolved, status, amount_minor, currency, direction,
         category_id, category_source, merchant_display)
        values ('manual', '2026-03-12', 'HOLD', 1234, 'PLN', 'DBIT', ${h.categoryId},
          'manual', 'Invented cash')`);
      expect(cashHold.refused).toBe(true);
      const cashBook = await attempt(tx, (sp) => sp`insert into public.transactions
        (origin, transaction_date_resolved, status, amount_minor, currency, direction,
         category_id, category_source, merchant_display)
        values ('manual', '2026-03-12', 'BOOK', 1234, 'PLN', 'DBIT', ${h.categoryId},
          'manual', 'Invented cash')`);
      expect(cashBook.refused).toBe(false);
    });
  });
});

describe("§4.1 and §6 — pairing lifecycle and permissions", () => {
  it("pairs a hold with a bank BOOK row while carries are off, retries harmlessly, and preserves the caller's source", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const holdId = await bank(tx, h, "HOLD");
      const bookedId = await bank(tx, h, "BOOK");
      await tx`update public.transactions set category_id = ${h.categoryId},
        category_source = 'manual', excluded_from_totals = true where id = ${holdId}`;
      const beforeBooked = await state(tx, bookedId);
      await become(tx, "service_role", null);
      await tx`select set_config('finhub.source', 'invented-prior', true)`;
      await pair(tx, holdId, bookedId);
      await pair(tx, holdId, bookedId);
      const [source] = await tx<{ value: string }[]>`select current_setting('finhub.source', true) as value`;
      expect(source?.value).toBe("invented-prior");
      await becomeOwner(tx);
      expect(await state(tx, holdId)).toMatchObject({ hold_state: "paired", paired_with: bookedId });
      expect(await state(tx, bookedId)).toEqual(beforeBooked);
      // A later upsert names both system-owned columns via EXCLUDED; neither is lost.
      await become(tx, "service_role", null);
      await tx`insert into public.transactions
        (account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved,
         status, amount_minor, currency, direction, raw_payload_id)
        select account_id, entry_reference, null, transaction_date, transaction_date_resolved,
          'HOLD', 3456, currency, direction, raw_payload_id
        from public.transactions where id = ${holdId}
        on conflict (account_id, entry_reference) do update set
          amount_minor = excluded.amount_minor,
          hold_state = excluded.hold_state, paired_with = excluded.paired_with`;
      expect(await state(tx, holdId)).toMatchObject({ hold_state: "paired", paired_with: bookedId });
      await tx`select set_config('finhub.source', '', true)`;
      await pair(tx, holdId, bookedId);
      const [emptySource] = await tx<{ value: string }[]>`select current_setting('finhub.source', true) as value`;
      expect(emptySource?.value).toBe("");
    });
  });

  it("pins a paired booked row's bank date even while carries are off, but not an unpaired row", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const holdId = await bank(tx, h, "HOLD");
      const bookedId = await bank(tx, h, "BOOK");
      const unpairedId = await bank(tx, h, "BOOK");
      await become(tx, "service_role", null);
      await pair(tx, holdId, bookedId);
      await tx`update public.transactions set transaction_date_resolved = '2026-03-13'
        where id in (${bookedId}, ${unpairedId})`;
      expect((await state(tx, bookedId)).transaction_date_resolved).toBe("2026-03-12");
      expect((await state(tx, unpairedId)).transaction_date_resolved).toBe("2026-03-13");
    });
  });

  it("refuses malformed pairings and one booked row targeted twice, with no partial pair", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const hold1 = await bank(tx, h, "HOLD");
      const hold2 = await bank(tx, h, "HOLD");
      const booked1 = await bank(tx, h, "BOOK");
      const booked2 = await bank(tx, h, "BOOK");
      const otherAccount = await insertAccount(tx, h.connectionId);
      const otherBooked = await bank(tx, h, "BOOK", { accountId: otherAccount });
      const [cash] = await tx<{ id: string }[]>`insert into public.transactions
        (origin, transaction_date_resolved, status, amount_minor, currency, direction,
         category_id, category_source, merchant_display)
        values ('manual', '2026-03-12', 'BOOK', 1234, 'PLN', 'DBIT', ${h.categoryId},
          'manual', 'Invented cash') returning id`;
      if (!cash) throw new Error("cash fixture missing");
      await become(tx, "service_role", null);
      for (const [left, right] of [
        [booked1, booked2], [hold1, hold2], [hold1, cash.id],
        [hold1, otherBooked], [hold1, hold1],
      ] as const) {
        const result = await attempt(tx, (sp) => sp`select public.pair_hold(${left}::uuid, ${right}::uuid)`);
        expect(result.refused, `${left} -> ${right}`).toBe(true);
      }
      await pair(tx, hold1, booked1);
      const secondTarget = await attempt(tx, (sp) => sp`select public.pair_hold(${hold2}::uuid, ${booked1}::uuid)`);
      expect(secondTarget.refused).toBe(true);
      const changeTarget = await attempt(tx, (sp) => sp`select public.pair_hold(${hold1}::uuid, ${booked2}::uuid)`);
      expect(changeTarget.refused).toBe(true);
      await becomeOwner(tx);
      expect(await state(tx, hold1)).toMatchObject({ hold_state: "paired", paired_with: booked1 });
      expect(await state(tx, hold2)).toMatchObject({ hold_state: "pending", paired_with: null });
    });
  });

  it("lets service_role expire pending holds and pair expired holds, but forbids return from expired or paired", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const holdId = await bank(tx, h, "HOLD");
      const bookedId = await bank(tx, h, "BOOK");
      await become(tx, "service_role", null);
      await tx`update public.transactions set hold_state = 'expired' where id = ${holdId}`;
      expect(await state(tx, holdId)).toMatchObject({ hold_state: "expired", paired_with: null });
      await tx`update public.transactions set hold_state = 'pending' where id = ${holdId}`;
      expect(await state(tx, holdId)).toMatchObject({ hold_state: "expired", paired_with: null });
      await pair(tx, holdId, bookedId);
      await tx`update public.transactions set hold_state = 'expired', paired_with = null where id = ${holdId}`;
      expect(await state(tx, holdId)).toMatchObject({ hold_state: "paired", paired_with: bookedId });
    });
  });

  it("does not let a member alter hold_state or paired_with or execute pair_hold; anon is denied too", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const holdId = await bank(tx, h, "HOLD");
      const bookedId = await bank(tx, h, "BOOK");
      await become(tx, "authenticated", h.memberId);
      const forged = await attempt(tx, sp => sp`update public.transactions set hold_state = 'expired', paired_with = ${bookedId}
        where id = ${holdId}`);
      expect(forged.code).toBe("42501");
      expect(await state(tx, holdId)).toMatchObject({ hold_state: "pending", paired_with: null });
      const memberPair = await attempt(tx, (sp) => sp`select public.pair_hold(${holdId}::uuid, ${bookedId}::uuid)`);
      expect(memberPair.refused).toBe(true);
      expect(memberPair.code).toBe("42501");
      await becomeOwner(tx);
      await become(tx, "anon", null);
      const anonPair = await attempt(tx, (sp) => sp`select public.pair_hold(${holdId}::uuid, ${bookedId}::uuid)`);
      expect(anonPair.refused).toBe(true);
      expect(anonPair.code).toBe("42501");
    });
  });

  it("permits pending-to-paired only through pair_hold, not a service_role direct update", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const holdId = await bank(tx, h, "HOLD");
      const bookedId = await bank(tx, h, "BOOK");
      await become(tx, "service_role", null);
      await tx`select set_config('finhub.source', 'hold', true)`;
      const direct = await attempt(tx, (sp) => sp`update public.transactions
        set hold_state = 'paired', paired_with = ${bookedId} where id = ${holdId}`);
      expect(direct.refused || (await state(tx, holdId)).hold_state === "pending").toBe(true);
    });
  });

  it("refuses a direct pair even when service_role forges both hold settings", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const holdId = await bank(tx, h, "HOLD");
      const bookedId = await bank(tx, h, "BOOK");
      await become(tx, "service_role", null);
      await tx`select set_config('finhub.source', 'hold', true)`;
      await tx`select set_config('finhub.pair_hold', ${holdId}, true)`;
      const forged = await attempt(tx, (sp) => sp`update public.transactions
        set hold_state = 'paired', paired_with = ${bookedId} where id = ${holdId}`);
      expect(forged.refused || (await state(tx, holdId)).hold_state === "pending").toBe(true);
      expect(await state(tx, holdId)).toMatchObject({ hold_state: "pending", paired_with: null });
      // The marker must not disable the real RPC, and that RPC must restore it.
      await tx`select set_config('finhub.pair_hold', 'invented-previous-marker', true)`;
      await pair(tx, holdId, bookedId);
      expect(await state(tx, holdId)).toMatchObject({ hold_state: "paired", paired_with: bookedId });
      const [marker] = await tx<{ value: string }[]>`select current_setting('finhub.pair_hold', true) as value`;
      expect(marker?.value).toBe("invented-previous-marker");
    });
  });

  it("blocks direct pairing by application roles, even with forged settings, but exempts postgres", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const holdId = await bank(tx, h, "HOLD");
      const bookedId = await bank(tx, h, "BOOK");

      for (const role of ["anon", "authenticated", "service_role"] as const) {
        for (const forged of [false, true]) {
          await become(tx, role, role === "authenticated" ? h.memberId : null);
          await tx`select set_config('finhub.source', ${forged ? "hold" : ""}, true)`;
          await tx`select set_config('finhub.pair_hold', ${forged ? holdId : ""}, true)`;
          await attempt(tx, (sp) => sp`update public.transactions
            set hold_state = 'paired', paired_with = ${bookedId} where id = ${holdId}`);
          await becomeOwner(tx);
          expect(await state(tx, holdId), `${role} direct pairing (forged: ${forged})`).toMatchObject({
            hold_state: "pending", paired_with: null,
          });
        }
      }

      // Owner-run correction scripts use postgres deliberately; no RPC or marker is required.
      await tx`select set_config('finhub.source', '', true)`;
      await tx`select set_config('finhub.pair_hold', '', true)`;
      const ownerDirect = await attempt(tx, (sp) => sp`update public.transactions
        set hold_state = 'paired', paired_with = ${bookedId} where id = ${holdId}`);
      expect(ownerDirect.refused).toBe(false);
      expect(ownerDirect.rowCount).toBe(1);
      expect(await state(tx, holdId)).toMatchObject({
        hold_state: "paired", paired_with: bookedId,
      });
    });
  });

  it("does not let a member erase a hold's lifecycle by changing its status to BOOK", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const holdId = await bank(tx, h, "HOLD");
      await become(tx, "authenticated", h.memberId);
      const change = await attempt(tx, (sp) => sp`update public.transactions
        set status = 'BOOK', booking_date = '2026-03-12' where id = ${holdId}`);
      const after = await state(tx, holdId);
      expect(change.refused || (after.status === "HOLD" && after.hold_state === "pending")).toBe(true);
    });
  });

  it("refuses a member status change with 42501, but permits naming the same status", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const holdId = await bank(tx, h, "HOLD");
      await become(tx, "authenticated", h.memberId);
      const changed = await attempt(tx, (sp) => sp`update public.transactions
        set status = 'BOOK', booking_date = '2026-03-12' where id = ${holdId}`);
      expect(changed.code).toBe("42501");
      expect(await state(tx, holdId)).toMatchObject({ status: "HOLD", hold_state: "pending", booking_date: null });
      const unchanged = await attempt(tx, (sp) => sp`update public.transactions
        set status = 'HOLD', excluded_from_totals = true where id = ${holdId}`);
      expect(unchanged.refused).toBe(false);
      expect(await state(tx, holdId)).toMatchObject({ status: "HOLD", hold_state: "pending",
        excluded_from_totals: true });
    });
  });

  it("allows service_role and postgres re-sends to turn a HOLD into an ordinary BOOK row", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const holdId = await bank(tx, h, "HOLD");
      await become(tx, "service_role", null);
      await tx`update public.transactions set status = 'BOOK', booking_date = '2026-03-12'
        where id = ${holdId}`;
      expect(await state(tx, holdId)).toMatchObject({ status: "BOOK", hold_state: null,
        paired_with: null, booking_date: "2026-03-12" });
      await becomeOwner(tx);
      const ownerHoldId = await bank(tx, h, "HOLD");
      await tx`update public.transactions set status = 'BOOK', booking_date = '2026-03-12'
        where id = ${ownerHoldId}`;
      expect(await state(tx, ownerHoldId)).toMatchObject({ status: "BOOK", hold_state: null,
        paired_with: null, booking_date: "2026-03-12" });
    });
  });

  it("revokes trigger and pair function execution from PUBLIC, anon and authenticated", async () => {
    const rows = await sql<{ proname: string; definer: boolean; public_execute: boolean;
      anon: boolean; member: boolean; service: boolean; config: string[] | null }[]>`
      select p.proname, p.prosecdef as definer, p.proconfig as config,
        exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
          where acl.grantee = 0 and acl.privilege_type = 'EXECUTE') as public_execute,
        has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
        has_function_privilege('authenticated', p.oid, 'EXECUTE') as member,
        has_function_privilege('service_role', p.oid, 'EXECUTE') as service
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname in ('maintain_hold_state', 'pair_hold')
      order by p.proname`;
    expect(rows).toHaveLength(2);
    for (const fn of rows) {
      expect([fn.public_execute, fn.anon, fn.member], fn.proname).toEqual([false, false, false]);
      expect(fn.config).toContain('search_path=""');
    }
    expect(rows.find((fn) => fn.proname === "maintain_hold_state")?.definer).toBe(false);
    expect(rows.find((fn) => fn.proname === "pair_hold")).toMatchObject({ definer: true, service: true });
  });
});

describe("Soft close AC4 — closed month pairing without a lock exception", () => {
  it("pairs into a closed month and allows service-role and member changes", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const [d] = await tx<{ month: string; day: string }[]>`
        select to_char((date_trunc('month', now() at time zone 'Europe/Warsaw') - interval '1 month')::date,
          'YYYY-MM-DD') as month,
          to_char((date_trunc('month', now() at time zone 'Europe/Warsaw') - interval '1 month'
            + interval '2 days')::date, 'YYYY-MM-DD') as day`;
      if (!d) throw new Error("date fixture missing");
      const holdId = await bank(tx, h, "HOLD", { date: d.day });
      const bookedId = await bank(tx, h, "BOOK", { date: d.day });
      await become(tx, "authenticated", h.memberId);
      await tx`insert into public.closed_months (month) values (${d.month})`;
      await becomeOwner(tx);
      await become(tx, "service_role", null);
      await pair(tx, holdId, bookedId);
      expect(await state(tx, holdId)).toMatchObject({ hold_state: "paired", paired_with: bookedId });
      for (const update of [
        (sp: TransactionSql) => sp`update public.transactions set category_id = ${h.categoryId} where id = ${bookedId}`,
        (sp: TransactionSql) => sp`update public.transactions set excluded_from_totals = true where id = ${bookedId}`,
      ]) {
        const refused = await attempt(tx, update);
        expect(refused.refused).toBe(false);
      }
      await tx`select set_config('finhub.source', 'hold', true)`;
      await tx`update public.transactions set category_id = ${h.categoryId},
        category_source = 'manual', excluded_from_totals = true where id = ${bookedId}`;
      expect(await state(tx, bookedId)).toMatchObject({ category_id: h.categoryId, excluded_from_totals: true });
      await becomeOwner(tx);
      await become(tx, "authenticated", h.memberId);
      const member = await attempt(tx, (sp) => sp`update public.transactions
        set excluded_from_totals = false where id = ${bookedId}`);
      expect(member.refused).toBe(false);
      expect((await state(tx, bookedId)).excluded_from_totals).toBe(false);
    });
  });
});

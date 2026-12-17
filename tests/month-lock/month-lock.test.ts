/** Job 1 step 4.3: AC35/36/37/38/45/53 and spec §§6.2–6.3.
 * Invented fixtures only. Every write in this file rolls back.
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

async function dates(tx: TransactionSql) {
  const [row] = await tx<{ closed: string; open: string; future: string; closed_day: string; open_day: string }[]>`
    select to_char((date_trunc('month', now() at time zone 'Europe/Warsaw') - interval '1 month')::date, 'YYYY-MM-DD') as closed,
      to_char(date_trunc('month', now() at time zone 'Europe/Warsaw')::date, 'YYYY-MM-DD') as open,
      to_char((date_trunc('month', now() at time zone 'Europe/Warsaw') + interval '1 month')::date, 'YYYY-MM-DD') as future,
      to_char((date_trunc('month', now() at time zone 'Europe/Warsaw') - interval '1 month' + interval '2 days')::date, 'YYYY-MM-DD') as closed_day,
      to_char(date_trunc('month', now() at time zone 'Europe/Warsaw')::date, 'YYYY-MM-DD') as open_day`;
  if (!row) throw new Error("clock fixture missing");
  return row;
}

async function bank(tx: TransactionSql, h: Household, day: string) {
  const [row] = await tx<{ id: string }[]>`insert into public.transactions
    (account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved,
     status, amount_minor, currency, direction, raw_payload_id)
    values (${h.accountId}, ${`invented-locked-${crypto.randomUUID()}`}, ${day}, ${day}, ${day},
      'BOOK', 1234, 'PLN', 'DBIT', ${h.rawPayloadId}) returning id`;
  if (!row) throw new Error("bank fixture missing");
  return row.id;
}

async function cash(tx: TransactionSql, h: Household, day: string) {
  const [row] = await tx<{ id: string }[]>`insert into public.transactions
    (origin, transaction_date_resolved, status, amount_minor, currency, direction,
     category_id, category_source, merchant_display)
    values ('manual', ${day}, 'BOOK', 1234, 'PLN', 'DBIT', ${h.categoryId}, 'manual',
      'Invented cash note') returning id`;
  if (!row) throw new Error("cash fixture missing");
  return row.id;
}

async function close(tx: TransactionSql, h: Household, month: string) {
  await become(tx, "authenticated", h.memberId);
  await tx`insert into public.closed_months (month) values (${month})`;
}

async function allowed(tx: TransactionSql, body: (sp: TransactionSql) => Promise<unknown>) {
  const result = await attempt(tx, async (sp) => { await body(sp); return []; });
  expect(result.refused, result.message ?? "statement refused").toBe(false);
}

describe("AC35 and §6.2 — only a past first-of-month may be closed", () => {
  it("enforces Warsaw current/future cutoff for postgres too, and first-day key", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const d = await dates(tx);
      for (const month of [d.open, d.future]) {
        const outcome = await attempt(tx, (sp) => sp`insert into public.closed_months (month, closed_by)
          values (${month}, ${crypto.randomUUID()})`);
        expect(outcome.refused).toBe(true);
        expect(outcome.code).toBe("23514");
      }
      const badDay = await attempt(tx, (sp) => sp`insert into public.closed_months (month, closed_by)
        values (${d.closed_day}, ${crypto.randomUUID()})`);
      expect(badDay.refused).toBe(true);
      expect(badDay.code).toBe("23514");
      await tx`insert into public.closed_months (month, closed_by) values (${d.closed}, ${crypto.randomUUID()})`;
    });
  });

  it("rejects nonmember and aal1, forces an aal2 member's closed_by, and gives no app role UPDATE", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const d = await dates(tx);
      for (const [user, aal] of [[h.outsiderId, "aal2"], [h.memberId, "aal1"]] as const) {
        await become(tx, "authenticated", user, aal);
        const outcome = await attempt(tx, (sp) => sp`insert into public.closed_months (month, closed_by)
          values (${d.closed}, ${h.memberId})`);
        expect(outcome.refused || outcome.rowCount === 0).toBe(true);
        await becomeOwner(tx);
        expect(await tx`select month from public.closed_months where month = ${d.closed}`).toHaveLength(0);
      }
      await become(tx, "authenticated", h.memberId);
      const [saved] = await tx<{ closed_by: string; closed_at: Date }[]>`
        insert into public.closed_months (month, closed_by) values (${d.closed}, ${h.outsiderId})
        returning closed_by, closed_at`;
      expect(saved?.closed_by).toBe(h.memberId);
      expect(saved?.closed_at).toBeInstanceOf(Date);
      const update = await attempt(tx, (sp) => sp`update public.closed_months set closed_by = ${h.outsiderId}
        where month = ${d.closed}`);
      expect(update.refused).toBe(true);
      expect(update.code).toBe("42501");
      await becomeOwner(tx);
      for (const [user, aal] of [[h.outsiderId, "aal2"], [h.memberId, "aal1"]] as const) {
        await become(tx, "authenticated", user, aal);
        const unlock = await attempt(tx, (sp) => sp`delete from public.closed_months where month = ${d.closed}`);
        expect(unlock.refused || unlock.rowCount === 0).toBe(true);
        await becomeOwner(tx);
        expect(await tx`select month from public.closed_months where month = ${d.closed}`).toHaveLength(1);
      }
    });
  });
});

describe("Soft close AC1/AC2 — member writes in a closed month", () => {
  it("accepts bank category and exclusion while closed; imported dates stay pinned", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const d = await dates(tx);
      const closedId = await bank(tx, h, d.closed_day);
      const openId = await bank(tx, h, d.open_day);
      await close(tx, h, d.closed);
      await allowed(tx, (sp) => sp`update public.transactions set category_id = ${h.categoryId} where id = ${closedId}`);
      await allowed(tx, (sp) => sp`update public.transactions set category_source = 'manual' where id = ${closedId}`);
      await allowed(tx, (sp) => sp`update public.transactions set excluded_from_totals = true where id = ${closedId}`);
      expect((await attempt(tx, sp => sp`update public.transactions set category_id = ${h.categoryId},
        transaction_date_resolved = ${d.open_day} where id = ${closedId}`)).code).toBe("42501");
      expect((await attempt(tx, sp => sp`update public.transactions set category_id = ${h.categoryId},
        transaction_date_resolved = ${d.closed_day} where id = ${openId}`)).code).toBe("42501");
      const [saved] = await tx<{ excluded_from_totals: boolean; category_id: string }[]>`
        select excluded_from_totals, category_id from public.transactions where id = ${closedId}`;
      expect(saved).toMatchObject({ excluded_from_totals: true, category_id: h.categoryId });
      await tx`update public.transactions set category_id = ${h.categoryId}, category_source = 'manual'
        where id = ${openId}`;
      await tx`delete from public.closed_months where month = ${d.closed}`;
      await tx`update public.transactions set category_id = ${h.categoryId}, category_source = 'manual',
        excluded_from_totals = true where id = ${closedId}`;
    });
  });

  it("accepts cash insert, edit, delete and both date moves while closed", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const d = await dates(tx);
      const closedCash = await cash(tx, h, d.closed_day);
      const openCash = await cash(tx, h, d.open_day);
      const closedBank = await bank(tx, h, d.closed_day);
      await close(tx, h, d.closed);
      await allowed(tx, (sp) => cash(sp, h, d.closed_day));
      await allowed(tx, (sp) => sp`update public.transactions set amount_minor = 1500 where id = ${closedCash}`);
      await allowed(tx, (sp) => sp`update public.transactions set transaction_date_resolved = ${d.open_day}
        where id = ${closedCash}`);
      await allowed(tx, (sp) => sp`update public.transactions set transaction_date_resolved = ${d.closed_day}
        where id = ${openCash}`);
      expect((await attempt(tx, (sp) => sp`update public.transactions set origin = 'bank', account_id = ${h.accountId},
        entry_reference = ${`invented-flip-${crypto.randomUUID()}`}, raw_payload_id = ${h.rawPayloadId},
        booking_date = ${d.closed_day} where id = ${closedCash}`)).code).toBe("42501");
      expect((await attempt(tx, (sp) => sp`update public.transactions set origin = 'manual', account_id = null,
        entry_reference = null, raw_payload_id = null, booking_date = null,
        transaction_date = null, category_id = ${h.categoryId}, category_source = 'manual'
        where id = ${closedBank}`)).code).toBe("42501");
      await allowed(tx, (sp) => sp`delete from public.transactions where id = ${closedCash}`);
      await tx`update public.transactions set amount_minor = 1500 where id = ${openCash}`;
      await tx`delete from public.closed_months where month = ${d.closed}`;
      await cash(tx, h, d.closed_day);
      await tx`update public.transactions set amount_minor = 1600 where id = ${closedCash}`;
      await tx`delete from public.transactions where id = ${closedCash}`;
    });
  });

  it("accepts pick, undo and bulk picks through the RPC", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const d = await dates(tx);
      const chosen = await insertCategory(tx);
      const closedId = await bank(tx, h, d.closed_day);
      const openId = await bank(tx, h, d.open_day);
      await become(tx, "authenticated", h.memberId);
      const openPlan = { transactions: [{ transactionId: openId, categoryId: chosen, categorySource: "manual" }], pairs: [], mixed: [] };
      const [prior] = await tx<{ prior: unknown }[]>`select public.pick_category(${tx.json(openPlan)}::jsonb) as prior`;
      await tx`insert into public.closed_months (month) values (${d.closed})`;
      const closedPlan = { transactions: [{ transactionId: closedId, categoryId: chosen, categorySource: "manual" }], pairs: [], mixed: [] };
      await allowed(tx, (sp) => sp`select public.pick_category(${sp.json(closedPlan)}::jsonb)`);
      const bulk = { ...openPlan, transactions: [...openPlan.transactions,
        { transactionId: closedId, categoryId: chosen, categorySource: "manual" }] };
      await allowed(tx, (sp) => sp`select public.pick_category(${sp.json(bulk)}::jsonb)`);
      const [saved] = await tx<{ category_id: string | null }[]>`select category_id from public.transactions where id = ${closedId}`;
      expect(saved?.category_id).toBe(chosen);
      await allowed(tx, (sp) => sp`select public.undo_pick(${sp.json({ transactions: [{ transactionId: closedId, categoryId: null, categorySource: null }], pairs: [], settings: [] })}::jsonb)`);
      const [cleared] = await tx<{ category_id: string | null }[]>`select category_id from public.transactions where id = ${closedId}`;
      expect(cleared?.category_id).toBeNull();
      await tx`select public.undo_pick(${tx.json(JSON.parse(JSON.stringify((prior!.prior as { prior: unknown }).prior)))}::jsonb)`;
    });
  });
});

describe("Soft close AC3/AC4 and §6.2 — service role", () => {
  it("allows category and exclusion writes without a hold exception", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const d = await dates(tx);
      await close(tx, h, d.closed);
      await becomeOwner(tx);
      await become(tx, "service_role", null);
      const id = await bank(tx, h, d.closed_day);
      await tx`update public.transactions set amount_minor = 2200, merchant_display = 'Invented late merchant'
        where id = ${id}`;
      await allowed(tx, (sp) => sp`update public.transactions set category_id = ${h.categoryId}
        where id = ${id}`);
      await allowed(tx, (sp) => sp`update public.transactions set category_source = 'merchant'
        where id = ${id}`);
      await tx`select set_config('finhub.source', 'hold', true)`;
      await tx`update public.transactions set category_id = ${h.categoryId}, category_source = 'merchant'
        where id = ${id}`;
      await tx`update public.transactions set excluded_from_totals = true where id = ${id}`;
      const [withHold] = await tx<{ excluded_from_totals: boolean }[]>`
        select excluded_from_totals from public.transactions where id = ${id}`;
      expect(withHold?.excluded_from_totals).toBe(true);
      await tx`select set_config('finhub.source', '', true)`;
      await allowed(tx, (sp) => sp`update public.transactions set excluded_from_totals = false
        where id = ${id}`);
      await allowed(tx, (sp) => sp`update public.transactions set category_id = null where id = ${id}`);
      await becomeOwner(tx);
      await become(tx, "authenticated", h.memberId);
      expect((await attempt(tx, sp => sp`update public.transactions set amount_minor = 2300 where id = ${id}`)).code).toBe("42501");
      await becomeOwner(tx);
      await tx`update public.transactions set category_id = null, category_source = null where id = ${id}`;
      const [row] = await tx<{ category_id: string | null; amount_minor: number }[]>`
        select category_id, amount_minor from public.transactions where id = ${id}`;
      expect(row?.category_id).toBeNull();
      expect(Number(row?.amount_minor)).toBe(2200);
    });
  });
});

describe("AC45 and §6.3 — close/unlock audit and privileges", () => {
  it("writes exactly one log per close and unlock, with month, member, time and manual source", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const d = await dates(tx);
      await close(tx, h, d.closed);
      await tx`delete from public.closed_months where month = ${d.closed}`;
      const logs = await tx<{ actor: string | null; entity_id: string; action: string;
        field: string | null; source: string; at: Date; old_value: unknown; new_value: unknown }[]>`
        select actor, entity_id, action, field, source, at, old_value, new_value
          from public.activity_log where entity = 'month' and entity_id = ${d.closed} order by id`;
      expect(logs).toHaveLength(2);
      expect(logs.map((row) => [row.actor, row.entity_id, row.action, row.field, row.source]))
        .toEqual([[h.memberId, d.closed, 'insert', null, 'manual'],
          [h.memberId, d.closed, 'delete', null, 'manual']]);
      expect(logs[0]?.at).toBeInstanceOf(Date);
      expect(logs[1]?.at).toBeInstanceOf(Date);
      expect(logs[0]?.new_value).toMatchObject({ month: d.closed, closed_by: h.memberId });
      expect(logs[1]?.old_value).toMatchObject({ month: d.closed, closed_by: h.memberId });
    });
  });

  it("uses membership-only SELECT/INSERT/DELETE policies and the §6.2 table grants", async () => {
    const policies = await sql<{ policyname: string; cmd: string; qual: string | null;
      with_check: string | null }[]>`select policyname, cmd, qual, with_check from pg_policies
        where schemaname = 'public' and tablename = 'closed_months' order by cmd`;
    expect(policies).toHaveLength(3);
    expect(policies.map((p) => p.cmd).sort()).toEqual(['DELETE', 'INSERT', 'SELECT']);
    expect(policies.every((p) => (p.qual ?? p.with_check ?? '').includes('is_household_member()'))).toBe(true);
    const [grants] = await sql<{ member_select: boolean; member_insert: boolean;
      member_delete: boolean; member_update: boolean; service_select: boolean;
      service_insert: boolean; service_delete: boolean; anon_select: boolean }[]>`
      select has_table_privilege('authenticated','public.closed_months','SELECT') as member_select,
        has_table_privilege('authenticated','public.closed_months','INSERT') as member_insert,
        has_table_privilege('authenticated','public.closed_months','DELETE') as member_delete,
        has_table_privilege('authenticated','public.closed_months','UPDATE') as member_update,
        has_table_privilege('service_role','public.closed_months','SELECT') as service_select,
        has_table_privilege('service_role','public.closed_months','INSERT') as service_insert,
        has_table_privilege('service_role','public.closed_months','DELETE') as service_delete,
        has_table_privilege('anon','public.closed_months','SELECT') as anon_select`;
    expect(grants).toEqual({ member_select: true, member_insert: true, member_delete: true,
      member_update: false, service_select: true, service_insert: false,
      service_delete: false, anon_select: false });
  });

  it("revokes direct execute from PUBLIC, anon and authenticated on all new trigger functions", async () => {
    const functions = await sql<{ proname: string; definer: boolean; public_execute: boolean;
      anon: boolean; member: boolean; config: string[] | null }[]>`
      select p.proname, p.prosecdef as definer, p.proconfig as config,
        exists (
          select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
          where acl.grantee = 0 and acl.privilege_type = 'EXECUTE'
        ) as public_execute,
        has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
        has_function_privilege('authenticated', p.oid, 'EXECUTE') as member
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname in
        ('force_closed_month_closed_by', 'check_closed_month_is_over', 'log_closed_month_changes')
      order by p.proname`;
    expect(functions).toHaveLength(3);
    for (const fn of functions) {
      expect([fn.public_execute, fn.anon, fn.member], fn.proname).toEqual([false, false, false]);
      expect(fn.config).toContain('search_path=""');
    }
    expect(functions.find((fn) => fn.proname === 'enforce_month_lock')).toBeUndefined();
    expect(functions.find((fn) => fn.proname === 'log_closed_month_changes')?.definer).toBe(true);
  });
});

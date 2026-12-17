/** Soft-close #67: invented rows only; every fixture and log is rolled back. */
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";
import {
  attempt, become, becomeOwner, connect, inRolledBackTransaction,
  insertCategory, seedHousehold, type Household,
} from "../rls/support.ts";

let sql: Sql;
beforeAll(async () => { sql = await connect(); }, 30_000);
afterAll(async () => { if (sql) await sql.end({ timeout: 5 }); });

async function days(tx: TransactionSql) {
  const [d] = await tx<{ month: string; closed: string; open: string }[]>`
    select to_char((date_trunc('month', now() at time zone 'Europe/Warsaw') - interval '1 month')::date, 'YYYY-MM-DD') as month,
      to_char((date_trunc('month', now() at time zone 'Europe/Warsaw') - interval '1 month' + interval '2 days')::date, 'YYYY-MM-DD') as closed,
      to_char((date_trunc('month', now() at time zone 'Europe/Warsaw') + interval '2 days')::date, 'YYYY-MM-DD') as open`;
  return d!;
}
async function row(tx: TransactionSql, h: Household, day: string, origin: "bank" | "manual") {
  const [r] = origin === "bank" ? await tx<{ id: string }[]>`insert into public.transactions
    (account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved,
     status, amount_minor, currency, direction, raw_payload_id)
    values (${h.accountId}, ${`invented-soft-${crypto.randomUUID()}`}, ${day}, ${day}, ${day},
      'BOOK', 1234, 'PLN', 'DBIT', ${h.rawPayloadId}) returning id`
    : await tx<{ id: string }[]>`insert into public.transactions
    (origin, transaction_date_resolved, status, amount_minor, currency, direction, merchant_display,
     category_id, category_source)
    values ('manual', ${day}, 'BOOK', 1234, 'PLN', 'DBIT', 'Invented soft-close cash',
      ${h.categoryId}, 'manual') returning id`;
  return r!.id;
}
type Log = { action: string; field: string | null; actor: string | null; source: string;
  old_value: unknown; new_value: unknown };
async function logs(tx: TransactionSql, id: string) {
  return tx<Log[]>`select action, field, actor, source, old_value, new_value from public.activity_log
    where entity = 'transaction' and entity_id = ${id} order by id`;
}

it("§6: closed_months remains, while only the transaction month-lock trigger and function are absent", async () => {
  const [schema] = await sql<{ month_table: string | null; lock_function: string | null;
    lock_triggers: number; close_triggers: number }[]>`
    select to_regclass('public.closed_months')::text as month_table,
      to_regprocedure('public.enforce_month_lock()')::text as lock_function,
      (select count(*)::int from pg_trigger where tgrelid = 'public.transactions'::regclass
        and tgname = 'transactions_month_lock') as lock_triggers,
      (select count(*)::int from pg_trigger where tgrelid = 'public.closed_months'::regclass
        and not tgisinternal and tgname in ('closed_months_force_closed_by', 'closed_months_month_is_over')) as close_triggers`;
  expect(schema).toMatchObject({ month_table: "closed_months", lock_function: null,
    lock_triggers: 0, close_triggers: 2 });
});

it("AC1/AC5: bank category set/change/clear and cash changes, plus exclusion both ways, persist and log like open controls", async () => {
  await inRolledBackTransaction(sql, async tx => {
    const h = await seedHousehold(tx);
    const other = await insertCategory(tx);
    const d = await days(tx);
    const cases = [] as { closed: string; open: string; origin: "bank" | "manual" }[];
    for (const origin of ["bank", "manual"] as const) {
      cases.push({ closed: await row(tx, h, d.closed, origin), open: await row(tx, h, d.open, origin), origin });
    }
    await become(tx, "authenticated", h.memberId);
    await tx`insert into public.closed_months (month) values (${d.month})`;
    for (const pair of cases) for (const id of [pair.closed, pair.open]) {
      for (const category of pair.origin === "bank" ? [h.categoryId, other, null] : [other, h.categoryId]) {
        if (category === null) {
          await tx`update public.transactions set category_id = null, category_source = null where id = ${id}`;
        } else {
          const plan = { transactions: [{ transactionId: id, categoryId: category, categorySource: "manual" }], pairs: [], mixed: [] };
          await tx`select public.pick_category(${tx.json(plan)}::jsonb)`;
        }
        const [saved] = await tx<{ category_id: string | null }[]>`select category_id from public.transactions where id = ${id}`;
        expect(saved?.category_id).toBe(category);
      }
      for (const excluded of [true, false]) {
        await tx`select public.set_excluded(${id}::uuid, ${excluded})`;
        const [saved] = await tx<{ excluded_from_totals: boolean }[]>`select excluded_from_totals from public.transactions where id = ${id}`;
        expect(saved?.excluded_from_totals).toBe(excluded);
      }
    }
    await becomeOwner(tx);
    for (const pair of cases) {
      const shape = (items: Log[]) => items.map(({ action, field, actor, source, old_value, new_value }) =>
        ({ action, field, actor, source,
          old_value: field === null ? null : old_value,
          new_value: field === null ? null : new_value }));
      expect(shape(await logs(tx, pair.closed))).toEqual(shape(await logs(tx, pair.open)));
      const fields = (await logs(tx, pair.closed)).map(x => x.field);
      expect(fields.filter(x => x === "category_id")).toHaveLength(pair.origin === "bank" ? 3 : 2);
      expect(fields.filter(x => x === "excluded_from_totals")).toHaveLength(2);
    }
  });
});

// /cto, round 1 correction: AC1 accepts a change "exactly as in an open month" (spec section 4). A cash
// row may not lose its category in any month (`transactions_origin_shape`, 20261001100000), so the
// criterion demands the closed month answer a clear exactly as an open one does, for the same reason.
it("AC1: clearing a cash row's category is answered in a closed month exactly as in an open one", async () => {
  await inRolledBackTransaction(sql, async tx => {
    const h = await seedHousehold(tx);
    const d = await days(tx);
    await become(tx, "authenticated", h.memberId);
    await tx`insert into public.closed_months (month) values (${d.month})`;
    const results = [];
    for (const day of [d.closed, d.open]) {
      const id = await row(tx, h, day, "manual");
      results.push(await attempt(tx, sp => sp`update public.transactions
        set category_id = null, category_source = null where id = ${id}`));
    }
    const [closed, open] = results;
    expect(open?.refused).toBe(true);
    expect(closed?.refused).toBe(true);
    expect(closed?.message).toBe(open?.message);
    expect(closed?.message).toContain("transactions_origin_shape");
  });
});

it("AC2/AC5: cash insert, all requested edits, date moves and delete match an open-month control's log", async () => {
  await inRolledBackTransaction(sql, async tx => {
    const h = await seedHousehold(tx);
    const other = await insertCategory(tx);
    const d = await days(tx);
    await become(tx, "authenticated", h.memberId);
    await tx`insert into public.closed_months (month) values (${d.month})`;
    const closed = await row(tx, h, d.closed, "manual");
    const open = await row(tx, h, d.open, "manual");
    for (const id of [closed, open]) {
      await tx`update public.transactions set amount_minor = 5678,
        merchant_display = 'Invented edited cash', category_id = ${other}, category_source = 'manual'
        where id = ${id}`;
    }
    await tx`update public.transactions set transaction_date_resolved = ${d.open} where id = ${closed}`;
    await tx`update public.transactions set transaction_date_resolved = ${d.closed} where id = ${open}`;
    await tx`update public.transactions set transaction_date_resolved = ${d.closed} where id = ${closed}`;
    await tx`update public.transactions set transaction_date_resolved = ${d.open} where id = ${open}`;
    const saved = await tx<{ id: string; amount_minor: number; merchant_display: string; category_id: string }[]>`
      select id, amount_minor, merchant_display, category_id from public.transactions where id in (${closed}, ${open})`;
    expect(saved).toHaveLength(2);
    expect(saved.every(x => Number(x.amount_minor) === 5678 && x.merchant_display === "Invented edited cash" && x.category_id === other)).toBe(true);
    await tx`delete from public.transactions where id in (${closed}, ${open})`;
    await becomeOwner(tx);
    for (const id of [closed, open]) {
      const l = await logs(tx, id);
      expect(l[0]).toMatchObject({ action: "insert", actor: h.memberId, source: "manual" });
      expect(l.at(-1)).toMatchObject({ action: "delete", actor: h.memberId, source: "manual" });
      expect(l.map(x => x.field)).toEqual(expect.arrayContaining([
        "amount_minor", "merchant_display", "category_id", "transaction_date_resolved",
      ]));
    }
    const comparable = (l: Log[]) => l.filter(x => x.field !== "transaction_date_resolved").map(x =>
      ({ action: x.action, field: x.field, actor: x.actor, source: x.source,
        old_value: x.field === null ? null : x.old_value, new_value: x.field === null ? null : x.new_value }));
    expect(comparable(await logs(tx, closed))).toEqual(comparable(await logs(tx, open)));
  });
});

it("marker functions and private table reject anon and authenticated callers, including aal2 members", async () => {
  await inRolledBackTransaction(sql, async tx => {
    const h = await seedHousehold(tx);
    for (const [role, user] of [["anon", null], ["authenticated", h.outsiderId], ["authenticated", h.memberId]] as const) {
      await become(tx, role, user);
      for (const command of [
        (sp: TransactionSql) => sp`select public.one_time_pass_done('invented-check')`,
        (sp: TransactionSql) => sp`select public.mark_one_time_pass_done('invented-check')`,
        (sp: TransactionSql) => sp`select * from private.one_time_passes`,
        (sp: TransactionSql) => sp`insert into private.one_time_passes (name) values ('invented-check')`,
      ]) {
        const result = await attempt(tx, command);
        expect(result.refused).toBe(true);
        expect(result.code).toBe("42501");
      }
      await becomeOwner(tx);
    }
  });
});

it("dropping the lock does not admit anon, outsider or aal1 writes", async () => {
  await inRolledBackTransaction(sql, async tx => {
    const h = await seedHousehold(tx);
    const d = await days(tx);
    const id = await row(tx, h, d.closed, "bank");
    await tx`insert into public.closed_months (month, closed_by) values (${d.month}, ${h.memberId})`;
    for (const [role, user, aal] of [["anon", null, "aal2"], ["authenticated", h.outsiderId, "aal2"], ["authenticated", h.memberId, "aal1"]] as const) {
      await become(tx, role, user, aal);
      const outcome = await attempt(tx, sp => sp`update public.transactions set category_id = ${h.categoryId} where id = ${id}`);
      expect(outcome.refused || outcome.rowCount === 0).toBe(true);
      await becomeOwner(tx);
      const [saved] = await tx<{ category_id: string | null }[]>`select category_id from public.transactions where id = ${id}`;
      expect(saved?.category_id).toBeNull();
    }
  });
});

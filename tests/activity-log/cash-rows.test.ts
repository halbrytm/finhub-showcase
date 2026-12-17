/** Step 3.2: AC41/42/43 and §6.3, using only invented rows and rolled-back fixtures. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";
import {
  attempt, become, becomeOwner, connect, inRolledBackTransaction,
  insertCategory, seedHousehold, type Household,
} from "../rls/support.ts";

let sql: Sql;
beforeAll(async () => { sql = await connect(); }, 30_000);
afterAll(async () => { if (sql) await sql.end({ timeout: 5 }); });

type Entry = {
  actor: string | null; entity: string; entity_id: string; action: string;
  field: string | null; old_value: unknown; new_value: unknown;
  source: string; at: Date;
};

async function entries(tx: TransactionSql, id: string): Promise<Entry[]> {
  return tx<Entry[]>`select actor, entity, entity_id, action, field, old_value, new_value, source, at
    from public.activity_log where entity = 'transaction' and entity_id = ${id} order by id`;
}

async function cashRow(tx: TransactionSql, h: Household): Promise<string> {
  const [row] = await tx<{ id: string }[]>`insert into public.transactions
    (origin, transaction_date_resolved, status, amount_minor, currency, direction,
     category_id, category_source, merchant_display)
    values ('manual', '2026-02-03', 'BOOK', 1234, 'PLN', 'DBIT',
      ${h.categoryId}, 'manual', 'Invented cash note') returning id`;
  if (!row) throw new Error("cash fixture insert failed");
  return row.id;
}

async function bankRow(tx: TransactionSql, h: Household): Promise<string> {
  const [row] = await tx<{ id: string }[]>`insert into public.transactions
    (account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved,
     status, amount_minor, currency, direction, raw_payload_id)
    values (${h.accountId}, ${`invented-cash-log-${crypto.randomUUID()}`}, '2026-02-03',
      '2026-02-03', '2026-02-03', 'BOOK', 1234, 'PLN', 'DBIT', ${h.rawPayloadId}) returning id`;
  if (!row) throw new Error("bank fixture insert failed");
  return row.id;
}

function assertEntry(entry: Entry | undefined, expected: Partial<Entry>): void {
  expect(entry).toMatchObject(expected);
  expect(entry?.at).toBeInstanceOf(Date);
}

describe("AC41 — cash lifecycle", () => {
  it("inserts exactly one whole-row entry, not a second category entry, with member actor", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      await become(tx, "authenticated", h.memberId);
      const id = await cashRow(tx, h);
      await becomeOwner(tx);
      const log = await entries(tx, id);
      expect(log).toHaveLength(1);
      assertEntry(log[0], { actor: h.memberId, entity: "transaction", entity_id: id,
        action: "insert", field: null, old_value: null, source: "manual" });
      expect(log[0]?.new_value).toMatchObject({ id, origin: "manual", category_id: h.categoryId,
        category_source: "manual", amount_minor: 1234, merchant_display: "Invented cash note",
        created_by: h.memberId });
    });
  });

  it("logs each changed field of an edit once, with old/new values and no unchanged field", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const nextCategory = await insertCategory(tx);
      const id = await cashRow(tx, h);
      await become(tx, "authenticated", h.memberId);
      await tx`update public.transactions set amount_minor = 5678, direction = 'CRDT',
        transaction_date_resolved = '2026-02-04', merchant_display = null,
        category_id = ${nextCategory}, excluded_from_totals = true where id = ${id}`;
      await becomeOwner(tx);
      const log = (await entries(tx, id)).slice(1);
      expect(log).toHaveLength(6);
      expect(log.map((entry) => entry.field).sort()).toEqual([
        "amount_minor", "category_id", "direction", "excluded_from_totals",
        "merchant_display", "transaction_date_resolved",
      ]);
      for (const entry of log) {
        assertEntry(entry, { actor: h.memberId, entity_id: id, action: "update", source: "manual" });
      }
      const byField = Object.fromEntries(log.map((entry) => [entry.field, entry]));
      expect(byField["amount_minor"]).toMatchObject({ old_value: 1234, new_value: 5678 });
      expect(byField["category_id"]).toMatchObject({ old_value: h.categoryId, new_value: nextCategory });
      expect(byField["direction"]).toMatchObject({ old_value: "DBIT", new_value: "CRDT" });
      expect(byField["excluded_from_totals"]).toMatchObject({ old_value: false, new_value: true });
      expect(byField["merchant_display"]).toMatchObject({ old_value: "Invented cash note", new_value: null });
      expect(byField["transaction_date_resolved"]).toMatchObject({
        old_value: "2026-02-03", new_value: "2026-02-04",
      });
    });
  });

  it("does not silently omit less common cash-row columns from an edit", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const id = await cashRow(tx, h);
      const inventedCreator = crypto.randomUUID();
      await tx`update public.transactions set transaction_date = '2026-02-05',
        value_date = '2026-02-06', created_by = ${inventedCreator} where id = ${id}`;
      const changes = (await entries(tx, id)).slice(1);
      expect(changes.map(({ field }) => field).sort()).toEqual([
        "created_by", "transaction_date", "value_date",
      ]);
      expect(changes.find(({ field }) => field === "created_by")).toMatchObject({
        old_value: null, new_value: inventedCreator, source: "manual", actor: null,
      });
      expect(changes.find(({ field }) => field === "transaction_date")).toMatchObject({
        old_value: null, new_value: "2026-02-05",
      });
      expect(changes.find(({ field }) => field === "value_date")).toMatchObject({
        old_value: null, new_value: "2026-02-06",
      });
    });
  });

  it("deletes with one whole-row entry containing the old cash row", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const id = await cashRow(tx, h);
      await become(tx, "authenticated", h.memberId);
      await tx`delete from public.transactions where id = ${id}`;
      await becomeOwner(tx);
      const log = await entries(tx, id);
      expect(log).toHaveLength(2);
      assertEntry(log[1], { actor: h.memberId, entity_id: id, action: "delete",
        field: null, new_value: null, source: "manual" });
      expect(log[1]?.old_value).toMatchObject({ id, origin: "manual", amount_minor: 1234,
        category_id: h.categoryId, merchant_display: "Invented cash note" });
    });
  });
});

describe("§6.3 — cash source and actor", () => {
  it("a postgres script has no actor but still logs source manual", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const id = await cashRow(tx, h);
      expect(await entries(tx, id)).toMatchObject([{ actor: null, source: "manual", action: "insert" }]);
    });
  });

  it("a service-role cash insert has no actor and logs source manual", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      await become(tx, "service_role", null);
      const id = await cashRow(tx, h);
      await becomeOwner(tx);
      expect(await entries(tx, id)).toMatchObject([{ actor: null, source: "manual", action: "insert" }]);
    });
  });

  it("finhub.source wins over member and script mapping, then empty setting falls through", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      await tx`select set_config('finhub.source', 'hold', true)`;
      const id = await cashRow(tx, h);
      await become(tx, "authenticated", h.memberId);
      await tx`update public.transactions set amount_minor = 2000 where id = ${id}`;
      await tx`select set_config('finhub.source', '', true)`;
      await tx`update public.transactions set amount_minor = 3000 where id = ${id}`;
      await becomeOwner(tx);
      expect((await entries(tx, id)).map(({ actor, source }) => [actor, source])).toEqual([
        [null, "hold"], [h.memberId, "hold"], [h.memberId, "manual"],
      ]);
    });
  });
});

describe("AC43 and bank-row regression", () => {
  it("same-value and no-op cash updates add no entries", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const id = await cashRow(tx, h);
      await tx`update public.transactions set amount_minor = 1234, merchant_display = 'Invented cash note'
        where id = ${id}`;
      await tx`update public.transactions set id = id where id = ${id}`;
      expect(await entries(tx, id)).toHaveLength(1);
    });
  });

  it("a bank insert, bank-only update and delete retain step 2.1 logging boundaries", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const id = await bankRow(tx, h);
      expect(await entries(tx, id)).toHaveLength(0);
      await tx`update public.transactions set merchant_display = 'Invented bank shop' where id = ${id}`;
      expect(await entries(tx, id)).toHaveLength(0);
      await tx`update public.transactions set category_id = ${h.categoryId}, category_source = 'import',
        excluded_from_totals = true where id = ${id}`;
      let log = await entries(tx, id);
      expect(log).toHaveLength(2);
      expect(log.map(({ field }) => field).sort()).toEqual(["category_id", "excluded_from_totals"]);
      expect(log.find(({ field }) => field === "category_id")).toMatchObject({
        action: "update", old_value: null, new_value: h.categoryId, source: "import",
      });
      await tx`delete from public.transactions where id = ${id}`;
      log = await entries(tx, id);
      expect(log).toHaveLength(2);
    });
  });
});

describe("AC42 — cash logging cannot be forged by a member", () => {
  it("denies direct insert, update, delete and direct execution of the new trigger function", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const id = await cashRow(tx, h);
      const [entry] = await tx<{ id: string }[]>`select id from public.activity_log
        where entity = 'transaction' and entity_id = ${id}`;
      expect(entry).toBeDefined();
      await become(tx, "authenticated", h.memberId);
      for (const operation of [
        (sp: TransactionSql) => sp`insert into public.activity_log
          (entity, entity_id, action, source) values ('transaction', ${id}, 'insert', 'manual')`,
        (sp: TransactionSql) => sp`update public.activity_log set source = 'app' where id = ${entry!.id}`,
        (sp: TransactionSql) => sp`delete from public.activity_log where id = ${entry!.id}`,
        (sp: TransactionSql) => sp`select public.log_cash_row_changes()`,
      ]) {
        const outcome = await attempt(tx, operation);
        expect(outcome.refused).toBe(true);
        expect(outcome.code).toBe("42501");
      }
    });
  });

  it("new trigger function is security definer with pinned search_path and no app EXECUTE", async () => {
    const [fn] = await sql<{ security_definer: boolean; config: string[] | null;
      anon_execute: boolean; member_execute: boolean }[]>`
      select p.prosecdef as security_definer, p.proconfig as config,
        has_function_privilege('anon', p.oid, 'EXECUTE') as anon_execute,
        has_function_privilege('authenticated', p.oid, 'EXECUTE') as member_execute
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'log_cash_row_changes'`;
    expect(fn).toBeDefined();
    expect(fn).toMatchObject({ security_definer: true, anon_execute: false, member_execute: false });
    expect(fn?.config).toContain("search_path=\"\"");
  });
});

describe("§6.3 — origin flips use cash logging exactly once", () => {
  it("owner bank→manual and manual→bank changes each use the cash log, including origin and category", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const id = await bankRow(tx, h);
      // Only an owner may convert origins; audit still records the supplied actor.
      await becomeOwner(tx);
      await tx`select set_config('request.jwt.claims', ${JSON.stringify({sub:h.memberId,role:"authenticated",aal:"aal2"})}, true)`;
      await tx`update public.transactions set origin = 'manual', account_id = null,
        entry_reference = null, raw_payload_id = null, booking_date = null,
        category_id = ${h.categoryId}, category_source = 'manual',
        merchant_display = 'Invented converted cash' where id = ${id}`;
      await becomeOwner(tx);
      let log = await entries(tx, id);
      const toCash = log;
      expect(toCash.map(({ field }) => field).sort()).toEqual([
        "account_id", "booking_date", "category_id", "category_source",
        "entry_reference", "merchant_display", "origin", "raw_payload_id",
      ]);
      expect(toCash.every(({ actor, action, source }) =>
        actor === h.memberId && action === "update" && source === "manual")).toBe(true);
      expect(toCash.find(({ field }) => field === "origin")).toMatchObject({
        old_value: "bank", new_value: "manual",
      });
      expect(toCash.filter(({ field }) => field === "category_id")).toHaveLength(1);

      // Only an owner may convert origins; audit still records the supplied actor.
      await becomeOwner(tx);
      await tx`select set_config('request.jwt.claims', ${JSON.stringify({sub:h.memberId,role:"authenticated",aal:"aal2"})}, true)`;
      await tx`update public.transactions set origin = 'bank', account_id = ${h.accountId},
        entry_reference = ${`invented-rebank-${crypto.randomUUID()}`},
        raw_payload_id = ${h.rawPayloadId}, booking_date = '2026-02-03',
        category_id = null, category_source = null,
        merchant_display = null where id = ${id}`;
      await becomeOwner(tx);
      log = await entries(tx, id);
      const toBank = log.slice(toCash.length);
      expect(toBank.map(({ field }) => field).sort()).toEqual([
        "account_id", "booking_date", "category_id", "category_source",
        "entry_reference", "merchant_display", "origin", "raw_payload_id",
      ]);
      expect(toBank.every(({ actor, action, source }) =>
        actor === h.memberId && action === "update" && source === "manual")).toBe(true);
      expect(toBank.find(({ field }) => field === "origin")).toMatchObject({
        old_value: "manual", new_value: "bank",
      });
      expect(toBank.filter(({ field }) => field === "category_id")).toHaveLength(1);
    });
  });
});

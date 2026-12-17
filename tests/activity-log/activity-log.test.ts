/** Step 2.1: assertions are from AC39/40/42/43 and spec §6.3, not trigger internals.
 * All values are invented; every fixture and log entry rolls back with its test.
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

type Entry = {
  actor: string | null; entity: string; entity_id: string; action: string;
  field: string | null; old_value: unknown; new_value: unknown; source: string; at: Date;
};

async function entries(tx: TransactionSql, entity: string, entityId: string): Promise<Entry[]> {
  return tx<Entry[]>`select actor, entity, entity_id, action, field, old_value, new_value, source, at
    from public.activity_log where entity = ${entity} and entity_id = ${entityId} order by id`;
}

async function bankRow(tx: TransactionSql, h: Household, category: string | null = null,
  categorySource: string | null = null, prefix = "invented-log"): Promise<string> {
  const [row] = await tx<{ id: string }[]>`insert into public.transactions
    (account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved,
     status, amount_minor, currency, direction, raw_payload_id, category_id, category_source)
    values (${h.accountId}, ${`${prefix}-${crypto.randomUUID()}`}, '2026-02-03', '2026-02-03',
      '2026-02-03', 'BOOK', 1234, 'PLN', 'DBIT', ${h.rawPayloadId}, ${category}, ${categorySource})
    returning id`;
  if (!row) throw new Error("fixture insert failed");
  return row.id;
}

describe("AC39 — transaction changes", () => {
  it("logs category on insert, replacement and removal with old/new values, time and actor", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const other = await insertCategory(tx);
      const id = await bankRow(tx, h, h.categoryId, "import");
      let log = await entries(tx, "transaction", id);
      expect(log).toHaveLength(1);
      expect(log[0]).toMatchObject({ actor: null, action: "update", field: "category_id",
        old_value: null, new_value: h.categoryId, source: "import" });
      expect(log[0]!.at).toBeInstanceOf(Date);

      await tx`update public.transactions set category_id = ${other}, category_source = 'merchant' where id = ${id}`;
      await become(tx, "authenticated", h.memberId);
      await tx`update public.transactions set category_id = null where id = ${id}`;
      await becomeOwner(tx);
      log = await entries(tx, "transaction", id);
      expect(log).toHaveLength(3);
      expect(log[1]).toMatchObject({ actor: null, old_value: h.categoryId,
        new_value: other, source: "merchant" });
      expect(log[2]).toMatchObject({ actor: h.memberId, old_value: other,
        new_value: null, source: "manual" });
    });
  });

  it("logs one per row in a bulk category change and separately logs an exclusion toggle", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const ids: string[] = [];
      for (let i = 0; i < 3; i++) ids.push(await bankRow(tx, h));
      await tx`update public.transactions set category_id = ${h.categoryId},
        category_source = 'manual', excluded_from_totals = true
        where id in (${ids[0]!}, ${ids[1]!}, ${ids[2]!})`;
      for (const id of ids) {
        const log = await entries(tx, "transaction", id);
        expect(log).toHaveLength(2);
        expect(log.map((row) => row.field).sort()).toEqual(["category_id", "excluded_from_totals"]);
        expect(log.find((row) => row.field === "category_id")).toMatchObject({
          old_value: null, new_value: h.categoryId, source: "manual",
        });
        expect(log.find((row) => row.field === "excluded_from_totals")).toMatchObject({
          old_value: false, new_value: true, source: "manual",
        });
      }
    });
  });

  it("a repeated same-value category write and unrelated update add nothing", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const id = await bankRow(tx, h, h.categoryId, "manual");
      await tx`update public.transactions set category_id = ${h.categoryId}, description_raw = 'invented edit'
        where id = ${id}`;
      expect(await entries(tx, "transaction", id)).toHaveLength(1);
    });
  });

  it("service_role has no actor and a null category_source maps to app", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const id = await bankRow(tx, h);
      await become(tx, "service_role", null);
      await tx`update public.transactions set category_id = ${h.categoryId} where id = ${id}`;
      await becomeOwner(tx);
      expect(await entries(tx, "transaction", id)).toMatchObject([
        { actor: null, source: "app", old_value: null, new_value: h.categoryId },
      ]);
    });
  });
});

describe("AC40 — merchant changes", () => {
  it("records pair create, changed category, changed origin and delete with mapped sources", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const other = await insertCategory(tx);
      const [pair] = await tx<{ id: string }[]>`insert into public.merchant_categories
        (merchant_key, category_id, origin) values (${`INVENTED ${crypto.randomUUID()}`}, ${h.categoryId}, 'import') returning id`;
      if (!pair) throw new Error("fixture insert failed");
      await tx`update public.merchant_categories set category_id = ${other} where id = ${pair.id}`;
      await tx`update public.merchant_categories set origin = 'user' where id = ${pair.id}`;
      await tx`delete from public.merchant_categories where id = ${pair.id}`;
      const log = await entries(tx, "merchant_category", pair.id);
      expect(log).toHaveLength(4);
      expect(log.map((row) => [row.action, row.field, row.source])).toEqual([
        ["insert", null, "import"], ["update", "category_id", "import"],
        ["update", "origin", "manual"], ["delete", null, "manual"],
      ]);
      expect(log[0]!.old_value).toBeNull();
      expect(log[0]!.new_value).toMatchObject({ category_id: h.categoryId });
      expect(log[1]).toMatchObject({ old_value: h.categoryId, new_value: other });
      expect(log[3]!.old_value).toMatchObject({ category_id: other });
      expect(log[3]!.new_value).toBeNull();
    });
  });

  it("records mixed setting lifecycle, including automatic exception and a later manual toggle", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const key = `INVENTED ${crypto.randomUUID()}`;
      await become(tx, "authenticated", h.memberId);
      await tx`insert into public.merchant_settings (merchant_key, is_mixed, mixed_source)
        values (${key}, true, 'automatic')`;
      await tx`update public.merchant_settings set always_ask = true where merchant_key = ${key}`;
      await becomeOwner(tx);
      await tx`update public.merchant_settings set mixed_source = 'import' where merchant_key = ${key}`;
      await tx`delete from public.merchant_settings where merchant_key = ${key}`;
      const log = await entries(tx, "merchant_setting", key);
      expect(log.map((row) => [row.action, row.field, row.source, row.actor])).toEqual([
        ["insert", null, "app", h.memberId],
        ["update", "always_ask", "manual", h.memberId],
        ["update", "mixed_source", "import", null],
        ["delete", null, "import", null],
      ]);
      expect(log[0]!.new_value).toMatchObject({ is_mixed: true, mixed_source: "automatic" });
      expect(log[1]).toMatchObject({ old_value: false, new_value: true });
    });
  });

  it("treats a null mixed_source as app before overrides and ignores bookkeeping-only writes", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const key = `INVENTED ${crypto.randomUUID()}`;
      await tx`insert into public.merchant_settings (merchant_key) values (${key})`;
      await tx`update public.merchant_settings set updated_at = now(), updated_by = ${h.memberId}
        where merchant_key = ${key}`;
      expect(await entries(tx, "merchant_setting", key)).toMatchObject([{ source: "app" }]);
      await tx`update public.merchant_categories set updated_at = now(), updated_by = ${h.memberId}
        where id = ${h.merchantCategoryId}`;
      expect(await entries(tx, "merchant_category", h.merchantCategoryId)).toHaveLength(1);
    });
  });

  it("maps a member's user mixed flag to manual and an imported flag to import", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const key = `INVENTED ${crypto.randomUUID()}`;
      await become(tx, "authenticated", h.memberId);
      await tx`insert into public.merchant_settings (merchant_key, is_mixed, mixed_source)
        values (${key}, true, 'user')`;
      await becomeOwner(tx);
      await tx`update public.merchant_settings set mixed_source = 'import' where merchant_key = ${key}`;
      const log = await entries(tx, "merchant_setting", key);
      expect(log.map((row) => [row.source, row.actor])).toEqual([
        ["manual", h.memberId], ["import", null],
      ]);
    });
  });
});

describe("§6.3 override order and source boundaries", () => {
  it("finhub.source wins over authenticated, empty falls through, and invalid source aborts the write", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const other = await insertCategory(tx);
      const id = await bankRow(tx, h);
      await become(tx, "authenticated", h.memberId);
      await tx`select set_config('finhub.source', 'hold', true)`;
      await tx`update public.transactions set category_id = ${h.categoryId}, category_source = 'merchant' where id = ${id}`;
      await tx`select set_config('finhub.source', '', true)`;
      await tx`update public.transactions set category_id = ${other} where id = ${id}`;
      await tx`select set_config('finhub.source', 'wrong-source', true)`;
      const refused = await attempt(tx, (sp) => sp`update public.transactions set category_id = null where id = ${id}`);
      expect(refused.refused).toBe(true);
      expect(refused.code).toBe("23514");
      await becomeOwner(tx);
      const log = await entries(tx, "transaction", id);
      expect(log.map((row) => row.source)).toEqual(["hold", "manual"]);
      const [row] = await tx<{ category_id: string }[]>`select category_id from public.transactions where id = ${id}`;
      expect(row?.category_id).toBe(other);
    });
  });

  it("the same first-match order applies to merchant pairs and the automatic-setting exception", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const key = `INVENTED ${crypto.randomUUID()}`;
      const other = await insertCategory(tx);
      const [pair] = await tx<{ id: string }[]>`insert into public.merchant_categories
        (merchant_key, category_id, origin) values (${key}, ${h.categoryId}, 'import') returning id`;
      if (!pair) throw new Error("fixture pair failed");
      await become(tx, "authenticated", h.memberId);
      await tx`select set_config('finhub.source', 'hold', true)`;
      await tx`update public.merchant_categories set category_id = ${other} where id = ${pair.id}`;
      await tx`insert into public.merchant_settings (merchant_key, is_mixed, mixed_source)
        values (${key}, true, 'automatic')`;
      await tx`select set_config('finhub.source', '', true)`;
      await tx`update public.merchant_categories set category_id = ${h.categoryId} where id = ${pair.id}`;
      await tx`update public.merchant_settings set always_ask = true where merchant_key = ${key}`;
      await becomeOwner(tx);
      expect((await entries(tx, "merchant_category", pair.id)).map((row) => row.source))
        .toEqual(["import", "hold", "hold", "manual"]);
      expect((await entries(tx, "merchant_setting", key)).map((row) => row.source))
        .toEqual(["hold", "manual"]);
    });
  });
});

describe("AC42 — append-only through every application role", () => {
  it("has the §6.3 columns, defaults and restricted value vocabularies", async () => {
    const columns = await sql<{
      column_name: string; data_type: string; is_nullable: string;
      column_default: string | null; is_identity: string;
    }[]>`select column_name, data_type, is_nullable, column_default, is_identity
      from information_schema.columns where table_schema = 'public' and table_name = 'activity_log'`;
    const byName = Object.fromEntries(columns.map((column) => [column.column_name, column]));
    expect(Object.keys(byName).sort()).toEqual([
      "action", "actor", "at", "entity", "entity_id", "field", "id", "new_value",
      "old_value", "source",
    ]);
    expect(byName["id"]).toMatchObject({ data_type: "bigint", is_identity: "YES" });
    expect(byName["at"]).toMatchObject({ data_type: "timestamp with time zone", is_nullable: "NO",
      column_default: "now()" });
    expect(byName["actor"]).toMatchObject({ data_type: "uuid", is_nullable: "YES" });
    for (const name of ["old_value", "new_value"]) {
      expect(byName[name]).toMatchObject({ data_type: "jsonb", is_nullable: "YES" });
    }
    const constraints = await sql<{ definition: string }[]>`select pg_get_constraintdef(oid) as definition
      from pg_constraint where conrelid = 'public.activity_log'::regclass and contype = 'c'`;
    const all = constraints.map((row) => row.definition).join(" ");
    for (const vocabulary of ["transaction", "merchant_category", "merchant_setting", "month",
      "insert", "update", "delete", "manual", "merchant", "import", "app", "hold"]) {
      expect(all).toContain(vocabulary);
    }
  });

  it("member at aal2 reads but cannot write table, sequence or functions; anon/aal1 read nothing", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const id = await bankRow(tx, h, h.categoryId);
      const [entry] = await tx<{ id: string }[]>`select id from public.activity_log
        where entity = 'transaction' and entity_id = ${id}`;
      expect(entry).toBeDefined();
      await become(tx, "authenticated", h.memberId);
      const ownRead = await attempt(tx, (sp) => sp`select id from public.activity_log where id = ${entry!.id}`);
      expect(ownRead).toMatchObject({ refused: false, rowCount: 1 });
      for (const operation of [
        (sp: TransactionSql) => sp`insert into public.activity_log
          (entity, entity_id, action, source) values ('transaction', ${id}, 'update', 'manual')`,
        (sp: TransactionSql) => sp`update public.activity_log set actor = ${h.memberId} where id = ${entry!.id}`,
        (sp: TransactionSql) => sp`delete from public.activity_log where id = ${entry!.id}`,
        (sp: TransactionSql) => sp`select nextval('public.activity_log_id_seq')`,
        (sp: TransactionSql) => sp`select public.activity_log_source('manual')`,
        (sp: TransactionSql) => sp`select public.log_transaction_changes()`,
        (sp: TransactionSql) => sp`select public.log_merchant_category_changes()`,
        (sp: TransactionSql) => sp`select public.log_merchant_setting_changes()`,
      ]) {
        const result = await attempt(tx, operation);
        expect(result.refused, `operation unexpectedly allowed: ${operation.toString()}`).toBe(true);
        expect(result.code).toBe("42501");
      }
      await becomeOwner(tx);
      await become(tx, "authenticated", h.memberId, "aal1");
      expect((await attempt(tx, (sp) => sp`select * from public.activity_log where id = ${entry!.id}`)).rowCount).toBe(0);
      await becomeOwner(tx);
      await become(tx, "anon", null);
      const anonRead = await attempt(tx, (sp) => sp`select * from public.activity_log`);
      expect(anonRead.refused || anonRead.rowCount === 0).toBe(true);
    });
  });

  it("has only the membership SELECT policy and no callable log helpers for application roles", async () => {
    const policies = await sql<{ cmd: string; roles: string[]; qual: string }[]>`
      select cmd, roles, qual from pg_policies where schemaname = 'public' and tablename = 'activity_log'`;
    expect(policies).toEqual([{ cmd: "SELECT", roles: ["authenticated"], qual: "is_household_member()" }]);
    const privileges = await sql<{ proname: string; anon: boolean; authenticated: boolean }[]>`
      select p.proname, has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
        has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname in
        ('activity_log_source', 'log_transaction_changes', 'log_merchant_category_changes',
         'log_merchant_setting_changes') order by p.proname`;
    expect(privileges).toHaveLength(4);
    expect(privileges.every((row) => !row.anon && !row.authenticated)).toBe(true);
  });
});

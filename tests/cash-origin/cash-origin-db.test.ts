/** Job 1 §6.1: invented fixtures only; every statement is rolled back. */
import { readFileSync } from "node:fs";
import type { Sql, TransactionSql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  attempt, become, becomeOwner, connect, createUser, inRolledBackTransaction,
  provision, seedHousehold,
} from "../rls/support.ts";

let db: Sql;
beforeAll(async () => { db = await connect(); });
afterAll(async () => { await db?.end({ timeout: 5 }); });

async function cash(tx: TransactionSql, categoryId: string, createdBy?: string | null) {
  const rows = createdBy === undefined
    ? await tx<{ id: string; origin: string; created_by: string | null }[]>`
        insert into public.transactions
          (origin, transaction_date_resolved, status, amount_minor, currency, direction,
           category_id, category_source, merchant_display)
        values ('manual', '2026-06-02', 'BOOK', 1234, 'PLN', 'DBIT', ${categoryId}, 'manual', 'Invented cash note')
        returning id, origin, created_by`
    : await tx<{ id: string; origin: string; created_by: string | null }[]>`
        insert into public.transactions
          (origin, transaction_date_resolved, status, amount_minor, currency, direction,
           category_id, category_source, merchant_display, created_by)
        values ('manual', '2026-06-02', 'BOOK', 1234, 'PLN', 'DBIT', ${categoryId}, 'manual', 'Invented cash note', ${createdBy})
        returning id, origin, created_by`;
  return rows[0]!;
}

describe("job 1 §6.1 — origin and row shapes", () => {
  it("backfills bank origin by default; only bank/manual are accepted", async () => {
    await inRolledBackTransaction(db, async tx => {
      const h = await seedHousehold(tx);
      const [bank] = await tx<{ origin: string; created_by: string | null }[]>`
        select origin, created_by from public.transactions where id = ${h.transactionId}`;
      expect(bank).toEqual({ origin: "bank", created_by: null });
      const bad = await attempt(tx, sp => sp`
        update public.transactions set origin = 'other' where id = ${h.transactionId}`);
      expect(bad.refused).toBe(true);
      expect(bad.code).toBe("23514");
      const [defaultExpr] = await tx<{ column_default: string }[]>`
        select column_default from information_schema.columns
        where table_schema = 'public' and table_name = 'transactions' and column_name = 'origin'`;
      expect(defaultExpr?.column_default).toMatch(/'bank'/);
    });
  });

  it("the migration's origin DDL assigns bank to a row that predates the column", async () => {
    const migration = readFileSync(new URL(
      "../../supabase/migrations/20261001100000_transactions_origin_and_cash_rows.sql", import.meta.url,
    ), "utf8");
    const originDdl = /alter table public\.transactions\s+add column origin\b[^;]*;/i.exec(migration)?.[0];
    expect(originDdl).toBeDefined();
    await inRolledBackTransaction(db, async tx => {
      await tx.unsafe("create temporary table cash_origin_before_migration (id integer primary key)");
      await tx.unsafe("insert into cash_origin_before_migration (id) values (1)");
      await tx.unsafe(originDdl!.replace("public.transactions", "cash_origin_before_migration"));
      const rows = await tx<{ origin: string }[]>`
        select origin from cash_origin_before_migration where id = 1`;
      expect(rows).toEqual([{ origin: "bank" }]);
    });
  });

  it("enforces both origins' shape on INSERT and UPDATE, including the cash prose", async () => {
    await inRolledBackTransaction(db, async tx => {
      const h = await seedHousehold(tx);
      const good = await cash(tx, h.categoryId);
      expect(good.origin).toBe("manual");
      const [stored] = await tx<Record<string, unknown>[]>`
        select account_id, entry_reference, raw_payload_id, booking_date, merchant_key,
               merchant_source, description_raw, operation_type, status, currency,
               category_id, category_source, transaction_date_resolved::text as cash_date,
               merchant_display
        from public.transactions where id = ${good.id}`;
      expect(stored).toMatchObject({
        account_id: null, entry_reference: null, raw_payload_id: null, booking_date: null,
        merchant_key: null, merchant_source: null, description_raw: null,
        operation_type: null, status: "BOOK", currency: "PLN",
        category_id: h.categoryId, category_source: "manual", cash_date: "2026-06-02",
        merchant_display: "Invented cash note",
      });

      const manualChanges: Array<[string, string | null]> = [
        ["account_id", h.accountId], ["entry_reference", "invented-reference"],
        ["raw_payload_id", h.rawPayloadId], ["booking_date", "2026-06-02"],
        ["currency", "EUR"], ["category_id", null], ["category_source", null],
        ["category_source", "import"], ["merchant_key", "INVENTED"],
        ["merchant_source", "description"], ["description_raw", "INVENTED"],
        ["operation_type", "INVENTED"],
      ];
      for (const [column, value] of manualChanges) {
        const result = await attempt(tx, sp => sp.unsafe(
          `update public.transactions set ${column} = $1 where id = $2 returning id`,
          [value, good.id],
        ));
        expect(result.refused, `${column}=${value}`).toBe(true);
        expect(result.code, column).toBe("23514");
      }
      // status has its own pre-existing BOOK check, which is still binding.
      const badStatus = await attempt(tx, sp => sp`
        update public.transactions set status = 'PDNG' where id = ${good.id}`);
      expect(badStatus.refused).toBe(true);
      expect(badStatus.code).toBe("23514");

      for (const column of ["account_id", "entry_reference", "raw_payload_id", "booking_date"]) {
        const result = await attempt(tx, sp => sp.unsafe(
          `update public.transactions set ${column} = null where id = $1 returning id`,
          [h.transactionId],
        ));
        expect(result.refused, `bank.${column}`).toBe(true);
        expect(result.code).toBe("23514");
      }
      const manualInsert = await attempt(tx, sp => sp`
        insert into public.transactions
          (origin, transaction_date_resolved, status, amount_minor, currency, direction,
           category_source)
        values ('manual', '2026-06-02', 'BOOK', 1, 'PLN', 'DBIT', 'manual')`);
      expect(manualInsert.refused).toBe(true);
      expect(manualInsert.code).toBe("23514");
      const bankInsert = await attempt(tx, sp => sp`
        insert into public.transactions
          (origin, entry_reference, booking_date, transaction_date_resolved, status,
           amount_minor, currency, direction, raw_payload_id)
        values ('bank', 'invented-no-account', '2026-06-02', '2026-06-02',
                'BOOK', 1, 'PLN', 'DBIT', ${h.rawPayloadId})`);
      expect(bankInsert.refused).toBe(true);
      expect(bankInsert.code).toBe("23514");

      const second = await cash(tx, h.categoryId);
      const third = await cash(tx, h.categoryId);
      expect(new Set([good.id, second.id, third.id]).size).toBe(3);
      const [count] = await tx<{ count: number }[]>`
        select count(*)::int as count from public.transactions where id in (${good.id}, ${second.id}, ${third.id})`;
      expect(count?.count).toBe(3);
    });
  });

  it("forces the authenticated creator on insert and preserves it on update; service/postgres are not forced", async () => {
    await inRolledBackTransaction(db, async tx => {
      const h = await seedHousehold(tx);
      const editor = await createUser(tx, "invented-editor");
      await provision(tx, editor);
      await become(tx, "authenticated", h.memberId);
      const forged = await cash(tx, h.categoryId, h.outsiderId);
      const omitted = await cash(tx, h.categoryId);
      const explicitNull = await cash(tx, h.categoryId, null);
      expect([forged.created_by, omitted.created_by, explicitNull.created_by])
        .toEqual([h.memberId, h.memberId, h.memberId]);
      await becomeOwner(tx);
      await become(tx, "authenticated", editor);
      const [afterEdit] = await tx<{ created_by: string | null }[]>`
        update public.transactions set merchant_display = 'Edited by another member',
          created_by = ${h.outsiderId} where id = ${forged.id} returning created_by`;
      expect(afterEdit?.created_by).toBe(h.memberId);
      const [afterNull] = await tx<{ created_by: string | null }[]>`
        update public.transactions set created_by = null where id = ${forged.id} returning created_by`;
      expect(afterNull?.created_by).toBe(h.memberId);
      const [bank] = await tx<{ created_by: string | null }[]>`
        update public.transactions set category_id = ${h.categoryId}, category_source = 'manual'
        where id = ${h.transactionId} returning created_by`;
      expect(bank?.created_by).toBeNull();
      await becomeOwner(tx);
      await become(tx, "service_role", null);
      const serviceInsert = await cash(tx, h.categoryId, h.outsiderId);
      expect(serviceInsert.created_by).toBe(h.outsiderId);
      const [service] = await tx<{ created_by: string | null }[]>`
        update public.transactions set created_by = ${h.outsiderId}
        where id = ${h.transactionId} returning created_by`;
      expect(service?.created_by).toBe(h.outsiderId);
      await becomeOwner(tx);
      const ownerInsert = await cash(tx, h.categoryId, h.outsiderId);
      expect(ownerInsert.created_by).toBe(h.outsiderId);
      const [owner] = await tx<{ created_by: string | null }[]>`
        update public.transactions set created_by = null
        where id = ${h.transactionId} returning created_by`;
      expect(owner?.created_by).toBeNull();
      const [defaultExpr] = await tx<{ column_default: string }[]>`
        select column_default from information_schema.columns
        where table_schema = 'public' and table_name = 'transactions' and column_name = 'created_by'`;
      expect(defaultExpr?.column_default).toMatch(/auth\.uid\(\)/);
    });
  });

  it("does not let an outsider or an aal1 member insert a forged cash row", async () => {
    await inRolledBackTransaction(db, async tx => {
      const h = await seedHousehold(tx);
      await become(tx, "authenticated", h.outsiderId);
      const outsider = await attempt(tx, sp => sp`
        insert into public.transactions
          (origin, transaction_date_resolved, status, amount_minor, currency, direction,
           category_id, category_source, created_by)
        values ('manual', '2026-06-02', 'BOOK', 1, 'PLN', 'DBIT',
                ${h.categoryId}, 'manual', ${h.memberId}) returning id`);
      expect(outsider.refused).toBe(true);
      await becomeOwner(tx);
      await become(tx, "authenticated", h.memberId, "aal1");
      const lowAssurance = await attempt(tx, sp => sp`
        insert into public.transactions
          (origin, transaction_date_resolved, status, amount_minor, currency, direction,
           category_id, category_source, created_by)
        values ('manual', '2026-06-02', 'BOOK', 1, 'PLN', 'DBIT',
                ${h.categoryId}, 'manual', ${h.outsiderId}) returning id`);
      expect(lowAssurance.refused).toBe(true);
    });
  });
});

/** Step 1.3: §6.1a, §6.6 and the 50-row keyset decision. Invented data only. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";

import {
  attempt,
  become,
  becomeOwner,
  connect,
  inRolledBackTransaction,
  insertTransaction,
  seedHousehold,
} from "./support.ts";

let sql: Sql;

beforeAll(async () => { sql = await connect(); }, 30_000);
afterAll(async () => { if (sql) await sql.end({ timeout: 5 }); });

async function excludedColumn(tx: TransactionSql, relation: string) {
  const rows = await tx<{
    type: string; not_null: boolean; default_expression: string | null;
  }[]>`
    select format_type(a.atttypid, a.atttypmod) as type,
           a.attnotnull as not_null,
           pg_get_expr(d.adbin, d.adrelid) as default_expression
    from pg_attribute a
    left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
    where a.attrelid = to_regclass(${relation})
      and a.attname = 'excluded_from_totals' and not a.attisdropped
  `;
  return rows[0];
}

function expectExcludedColumn(column: Awaited<ReturnType<typeof excludedColumn>>) {
  expect(column, "transactions.excluded_from_totals must exist").toBeDefined();
  expect(column).toEqual({
    type: "boolean",
    not_null: true,
    default_expression: "false",
  });
}

async function addPagingRows(tx: TransactionSql, accountId: string, rawPayloadId: string) {
  await tx`
    insert into public.transactions
      (account_id, entry_reference, booking_date, transaction_date_resolved,
       status, amount_minor, currency, direction, raw_payload_id)
    select ${accountId}::uuid, 'invented-paging-' || n::text,
           date '2026-01-01' + (n % 80), date '2026-01-01' + (n % 80),
           'BOOK', 123, 'PLN', 'DBIT', ${rawPayloadId}::uuid
    from generate_series(1, 240) as n
  `;
}

function planText(rows: readonly Record<string, unknown>[]): string {
  return JSON.stringify(rows[0]?.["QUERY PLAN"] ?? rows);
}

describe("§6.1a — excluded_from_totals", () => {
  it("is boolean, NOT NULL, and DEFAULT false; omitted values read false", async () => {
    await inRolledBackTransaction(sql, async tx => {
      expectExcludedColumn(await excludedColumn(tx, "public.transactions"));
      const household = await seedHousehold(tx); // insertTransaction omits the new column
      const rows = await tx<{ excluded_from_totals: boolean }[]>`
        select excluded_from_totals from public.transactions where id = ${household.transactionId}
      `;
      expect(rows).toEqual([{ excluded_from_totals: false }]);
    });
  });

  it("refuses explicit NULL and permits a deliberate true value", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const household = await seedHousehold(tx);
      const denied = await attempt(tx, sp => sp`
        update public.transactions set excluded_from_totals = null
        where id = ${household.transactionId}
      `);
      expect(denied.refused).toBe(true);
      expect(denied.code).toBe("23502");
      const changed = await tx<{ excluded_from_totals: boolean }[]>`
        update public.transactions set excluded_from_totals = true
        where id = ${household.transactionId} returning excluded_from_totals
      `;
      expect(changed).toEqual([{ excluded_from_totals: true }]);
    });
  });

  it("detects removal of the default on a disposable table copy", async () => {
    await inRolledBackTransaction(sql, async tx => {
      await tx`create temp table verifier_transactions_copy (like public.transactions including defaults)`;
      expectExcludedColumn(await excludedColumn(tx, "pg_temp.verifier_transactions_copy"));
      await tx`alter table verifier_transactions_copy alter column excluded_from_totals drop default`;
      expect(() => expectExcludedColumn(undefined)).toThrow(); // missing column is not a pass
      const mutatedColumn = await excludedColumn(tx, "pg_temp.verifier_transactions_copy");
      expect(() => expectExcludedColumn(mutatedColumn)).toThrow();
    });
  });
});

describe("§6.6 — keyset and date-range indexes", () => {
  it("has a valid, unpartial btree index on resolved date DESC, id DESC", async () => {
    const rows = await sql<{
      access_method: string; key_count: number; column_1: string; column_2: string;
      descending_1: boolean; descending_2: boolean;
      valid: boolean; ready: boolean; unpartial: boolean; plain_columns: boolean;
    }[]>`
      select am.amname as access_method, i.indnkeyatts as key_count,
             pg_get_indexdef(i.indexrelid, 1, true) as column_1,
             pg_get_indexdef(i.indexrelid, 2, true) as column_2,
             (i.indoption[0] & 1) = 1 as descending_1,
             (i.indoption[1] & 1) = 1 as descending_2,
             i.indisvalid as valid, i.indisready as ready,
             i.indpred is null as unpartial, i.indexprs is null as plain_columns
      from pg_index i
      join pg_class c on c.oid = i.indexrelid
      join pg_am am on am.oid = c.relam
      where i.indrelid = 'public.transactions'::regclass
        and c.relname = 'transactions_resolved_date_id_desc_idx'
    `;
    expect(rows).toEqual([{
      access_method: "btree", key_count: 2,
      column_1: "transaction_date_resolved", column_2: "id",
      descending_1: true, descending_2: true,
      valid: true, ready: true, unpartial: true, plain_columns: true,
    }]);
  });

  it("uses the new index for the specified keyset query and a date-only range", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const household = await seedHousehold(tx);
      await addPagingRows(tx, household.accountId, household.rawPayloadId);
      const cursor = await tx<{ transaction_date_resolved: string; id: string }[]>`
        select transaction_date_resolved, id from public.transactions
        order by transaction_date_resolved desc, id desc offset 70 limit 1
      `;
      expect(cursor).toHaveLength(1);
      await tx`set local enable_seqscan = off`;
      await tx`set local enable_bitmapscan = off`;
      const keyset = await tx<Record<string, unknown>[]>`
        explain (format json, costs off)
        select id from public.transactions
        where (transaction_date_resolved, id) <
          (${cursor[0]!.transaction_date_resolved}::date, ${cursor[0]!.id}::uuid)
        order by transaction_date_resolved desc, id desc limit 50
      `;
      expect(planText(keyset)).toContain("transactions_resolved_date_id_desc_idx");
      expect(planText(keyset)).not.toContain("Seq Scan");
      const dateRange = await tx<Record<string, unknown>[]>`
        explain (format json, costs off)
        select id from public.transactions
        where transaction_date_resolved >= date '2026-02-01'
          and transaction_date_resolved < date '2026-03-01'
        order by transaction_date_resolved desc limit 50
      `;
      expect(planText(dateRange)).toContain("transactions_resolved_date_id_desc_idx");
      expect(planText(dateRange)).not.toContain("Seq Scan");
    });
  });

  it("does not repeat or skip tied-date rows if a new row arrives above the cursor", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const h = await seedHousehold(tx);
      await addPagingRows(tx, h.accountId, h.rawPayloadId);
      const baseline = await tx<{ id: string; transaction_date_resolved: string }[]>`
        select id, transaction_date_resolved from public.transactions
        order by transaction_date_resolved desc, id desc
      `;
      expect(baseline).toHaveLength(241);
      const first = await tx<{ id: string; transaction_date_resolved: string }[]>`
        select id, transaction_date_resolved from public.transactions
        order by transaction_date_resolved desc, id desc limit 50
      `;
      const loaded = [...first];
      let cursor = first.at(-1)!;
      const inserted = await tx<{ id: string }[]>`
        insert into public.transactions
          (account_id, entry_reference, booking_date, transaction_date_resolved,
           status, amount_minor, currency, direction, raw_payload_id)
        values (${h.accountId}, 'invented-late-sync', '2026-12-31', '2026-12-31',
                'BOOK', 123, 'PLN', 'DBIT', ${h.rawPayloadId}) returning id
      `;
      for (let pageNumber = 0; pageNumber < 10; pageNumber++) {
        const page = await tx<{ id: string; transaction_date_resolved: string }[]>`
          select id, transaction_date_resolved from public.transactions
          where (transaction_date_resolved, id) <
            (${cursor.transaction_date_resolved}::date, ${cursor.id}::uuid)
          order by transaction_date_resolved desc, id desc limit 50
        `;
        if (page.length === 0) break;
        loaded.push(...page);
        cursor = page.at(-1)!;
      }
      expect(loaded.map(row => row.id)).toEqual(baseline.map(row => row.id));
      expect(new Set(loaded.map(row => row.id)).size).toBe(baseline.length);
      expect(loaded.map(row => row.id)).not.toContain(inserted[0]!.id);
    });
  });
});

describe("unchanged privileges and row-level access", () => {
  it("keeps anon denied and authenticated/service_role table privileges exactly as before", async () => {
    const privileges = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"];
    for (const role of ["anon", "authenticated", "service_role"] as const) {
      const rows = await sql<{ privilege: string; allowed: boolean; column_allowed: boolean }[]>`
        select p.privilege,
               has_table_privilege(${role}, 'public.transactions', p.privilege) as allowed,
               case when p.privilege in ('SELECT', 'INSERT', 'UPDATE')
                 then has_column_privilege(${role}, 'public.transactions',
                                           'excluded_from_totals', p.privilege)
                 else false end as column_allowed
        from unnest(${privileges}::text[]) as p(privilege)
      `;
      for (const row of rows) {
        const expected = role !== "anon" && ["SELECT", "INSERT", "UPDATE", "DELETE"].includes(row.privilege);
        expect(row.allowed, `${role} ${row.privilege}`).toBe(expected);
        if (["SELECT", "INSERT", "UPDATE"].includes(row.privilege)) {
          expect(row.column_allowed, `${role} ${row.privilege} new column`).toBe(expected);
        }
      }
    }
  });

  it("lets an aal2 member set/read it, but no aal1 member or aal2 non-member can", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const h = await seedHousehold(tx);
      for (const [userId, aal] of [[h.memberId, "aal1"], [h.outsiderId, "aal2"]] as const) {
        await become(tx, "authenticated", userId, aal);
        const read = await attempt(tx, sp => sp`
          select excluded_from_totals from public.transactions where id = ${h.transactionId}
        `);
        expect(read.rows).toHaveLength(0);
        const update = await attempt(tx, sp => sp`
          update public.transactions set excluded_from_totals = true
          where id = ${h.transactionId} returning id
        `);
        expect(update.rowCount).toBe(0);
        await becomeOwner(tx);
        const stillFalse = await tx<{ excluded_from_totals: boolean }[]>`
          select excluded_from_totals from public.transactions where id = ${h.transactionId}
        `;
        expect(stillFalse).toEqual([{ excluded_from_totals: false }]);
      }
      await become(tx, "anon", null);
      const anonymousRead = await attempt(tx, sp => sp`
        select excluded_from_totals from public.transactions where id = ${h.transactionId}
      `);
      expect(anonymousRead.refused).toBe(true);
      const anonymousWrite = await attempt(tx, sp => sp`
        update public.transactions set excluded_from_totals = true
        where id = ${h.transactionId}
      `);
      expect(anonymousWrite.refused).toBe(true);
      await becomeOwner(tx);
      await become(tx, "authenticated", h.memberId, "aal2");
      const updated = await tx<{ excluded_from_totals: boolean }[]>`
        update public.transactions set excluded_from_totals = true
        where id = ${h.transactionId} returning excluded_from_totals
      `;
      expect(updated).toEqual([{ excluded_from_totals: true }]);
    });
  });

  it("does not prevent service_role sync-style inserts that omit the column", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const h = await seedHousehold(tx);
      await become(tx, "service_role", null, "aal1");
      const id = await insertTransaction(tx, h.accountId, h.rawPayloadId);
      const read = await tx<{ excluded_from_totals: boolean }[]>`
        select excluded_from_totals from public.transactions where id = ${id}
      `;
      expect(read).toEqual([{ excluded_from_totals: false }]);
    });
  });
});

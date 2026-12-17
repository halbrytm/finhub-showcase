/**
 * Job 5 step 1.4, round 2: `transactions.inserted_at`, pulled forward from job
 * 2's spec §6.1 ("`timestamptz not null default now()`, backfilled to the
 * migration instant"). Every fixture is invented and every test runs in a
 * rolled-back transaction, so the database is left as it was found.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { Sql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  become,
  becomeOwner,
  connect,
  inRolledBackTransaction,
  insertAccount,
  insertConnection,
  insertRawPayload,
  seedHousehold,
} from "../rls/support.ts";

const MIGRATION = fileURLToPath(
  new URL("../../supabase/migrations/20261001160000_transactions_inserted_at.sql", import.meta.url),
);

let sql: Sql;
beforeAll(async () => { sql = await connect(); });
afterAll(async () => { if (sql) await sql.end({ timeout: 5 }); });

describe("job 2 §6.1 / job 5 AC3: the inserted_at column", () => {
  it("is timestamptz, not null, default now()", async () => {
    const [column] = await sql<{ data_type: string; is_nullable: string; column_default: string }[]>`
      select data_type, is_nullable, column_default from information_schema.columns
      where table_schema = 'public' and table_name = 'transactions' and column_name = 'inserted_at'`;
    expect(column).toEqual({ data_type: "timestamp with time zone", is_nullable: "NO", column_default: "now()" });
  });

  it("the migration backfills every existing row to one instant, the migration's own, and later inserts get their own", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      // Take the database back to the state before this migration, with rows
      // already present, and replay the migration file as written.
      await tx.unsafe("alter table public.transactions drop column inserted_at");
      const connectionId = await insertConnection(tx);
      const accountId = await insertAccount(tx, connectionId);
      const rawPayloadId = await insertRawPayload(tx, connectionId);
      for (const ref of ["invented-old-1", "invented-old-2"]) {
        await tx`insert into public.transactions
          (account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved,
           status, amount_minor, currency, direction, raw_payload_id)
          values (${accountId}, ${ref}, '2026-01-02', '2026-01-02', '2026-01-02', 'BOOK', 100, 'PLN', 'DBIT', ${rawPayloadId})`;
      }
      await tx`select pg_sleep(0.01)`;
      const [instantRow] = await tx<{ migration_instant: string }[]>`select now()::text as migration_instant`;
      const migration_instant = instantRow!.migration_instant;
      await tx.unsafe(readFileSync(MIGRATION, "utf8"));
      const rows = await tx<{ inserted_at: string | null }[]>`select inserted_at::text from public.transactions
        where account_id = ${accountId}`;
      expect(rows).toHaveLength(2);
      expect(rows.every((row) => row.inserted_at === migration_instant)).toBe(true);
      // A later insert in a later transaction gets its own instant; within this
      // rolled-back transaction `now()` is fixed, so read the default instead.
      const [defaultRow] = await tx<{ column_default: string }[]>`select column_default
        from information_schema.columns where table_schema = 'public' and table_name = 'transactions'
          and column_name = 'inserted_at'`;
      expect(defaultRow?.column_default).toBe("now()");
    });
  });

  it("the existing grants cover it: authenticated and service_role may select it, anon may not", async () => {
    const rows = await sql<{ role: string; can_select: boolean }[]>`
      select r as role, has_column_privilege(r, 'public.transactions', 'inserted_at', 'SELECT') as can_select
      from unnest(array['authenticated', 'service_role', 'anon']) as r`;
    expect(Object.fromEntries(rows.map((row) => [row.role, row.can_select]))).toEqual({
      authenticated: true, service_role: true, anon: false,
    });
  });

  it("a member's aal2 session reads inserted_at through RLS like any column; an outsider and an aal1 member read no row", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const household = await seedHousehold(tx);
      const [ownerRow] = await tx<{ inserted_at: string }[]>`select inserted_at::text
        from public.transactions where id = ${household.transactionId}`;
      const asOwner = ownerRow!.inserted_at;
      expect(asOwner).toMatch(/^\d{4}-\d{2}-\d{2} /);

      await become(tx, "authenticated", household.memberId);
      const member = await tx<{ inserted_at: string }[]>`select inserted_at::text
        from public.transactions where id = ${household.transactionId}`;
      expect(member).toEqual([{ inserted_at: asOwner }]);
      await becomeOwner(tx);

      await become(tx, "authenticated", household.outsiderId);
      expect(await tx`select inserted_at from public.transactions where id = ${household.transactionId}`).toEqual([]);
      await becomeOwner(tx);

      await become(tx, "authenticated", household.memberId, "aal1");
      expect(await tx`select inserted_at from public.transactions where id = ${household.transactionId}`).toEqual([]);
      await becomeOwner(tx);
    });
  });
});

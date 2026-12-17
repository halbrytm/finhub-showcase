/** Independent database verification for job 2 step 1.1. Invented fixtures only. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";
import { toUpsertRow } from "../../supabase/functions/_shared/normalise/transaction.ts";
import { attempt, become, becomeOwner, connect, createUser, inRolledBackTransaction, insertTransaction, provision, seedHousehold } from "../rls/support.ts";

let sql: Sql;
beforeAll(async () => { sql = await connect(); }, 30_000);
afterAll(async () => { if (sql) await sql.end({ timeout: 5 }); });

const iso = (value: unknown) => new Date(value as string).getTime();
async function seen(tx: TransactionSql, id: string) {
  const [row] = await tx<{ seen_at: string; baseline: string }[]>`select seen_at, baseline from public.member_seen where user_id = ${id}`;
  return row;
}

// A fresh db:reset has no household members at migration time. The seed's SQL
// semantics are asserted here, but the actual pre-existing-member upgrade is not replayed.
it("AC4 replays the migration after members and transactions already exist", async () => {
  await inRolledBackTransaction(sql, async tx => {
    const h = await seedHousehold(tx);
    const other = await createUser(tx, "existing"); await provision(tx, other);
    const [stored] = await tx<{ inserted_at: string }[]>`select inserted_at from public.transactions where id = ${h.transactionId}`;
    await tx.unsafe("drop function public.open_app() cascade");
    await tx.unsafe("drop table public.member_seen cascade");
    await tx.unsafe("drop table public.transaction_cleared cascade");
    await tx.unsafe("drop table public.member_profiles cascade");
    await tx.unsafe("drop trigger transactions_guard_inserted_at on public.transactions");
    await tx.unsafe("drop function public.guard_transactions_inserted_at()");
    await tx.unsafe("drop function public.force_seen_user_id()");
    const migration = readFileSync(fileURLToPath(new URL("../../supabase/migrations/20261002100000_job2_seen_state.sql", import.meta.url)), "utf8");
    await tx.unsafe(migration);
    const rows = await tx<{ user_id: string; seen_at: string; baseline: string }[]>`select user_id, seen_at, baseline from public.member_seen order by user_id`;
    expect(rows.map(x => x.user_id).sort()).toEqual([h.memberId, other].sort());
    for (const row of rows) {
      expect(row.seen_at).toEqual(row.baseline);
      expect(iso(row.baseline)).toBeGreaterThanOrEqual(iso(stored!.inserted_at));
    }
  });
});

it("AC4 seed SQL gives every pre-existing member the migration instant", () => {
  const migration = readFileSync(fileURLToPath(new URL("../../supabase/migrations/20261002100000_job2_seen_state.sql", import.meta.url)), "utf8");
  expect(migration).toMatch(/insert\s+into\s+public\.member_seen\s*\(user_id,\s*seen_at,\s*baseline\)\s*select\s+user_id,\s*now\(\),\s*now\(\)\s+from\s+public\.household_members\s*;/i);
});

describe("§6.2 open_app and AC6", () => {
  it("gives a later member no old rows on first open, including a just-inserted row", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const h = await seedHousehold(tx);
      const later = await createUser(tx, "later");
      await provision(tx, later);
      const old = await tx<{ inserted_at: string }[]>`select inserted_at from public.transactions where id = ${h.transactionId}`;
      const freshId = await insertTransaction(tx, h.accountId, h.rawPayloadId);
      const fresh = await tx<{ inserted_at: string }[]>`select inserted_at from public.transactions where id = ${freshId}`;
      expect(await seen(tx, later)).toBeUndefined();
      await become(tx, "authenticated", later);
      const [opened] = await tx<{ seen_at: string; baseline: string }[]>`select * from public.open_app()`;
      expect(opened).toBeDefined();
      expect(iso(opened!.baseline)).toBeGreaterThanOrEqual(iso(old[0]!.inserted_at));
      expect(iso(opened!.baseline)).toBeGreaterThanOrEqual(iso(fresh[0]!.inserted_at));
      expect(opened!.baseline).toEqual(opened!.seen_at);
    });
  });

  it("moves only the caller's baseline on a strictly later active success, regardless of another failed bank", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const h = await seedHousehold(tx);
      const other = await createUser(tx, "other"); await provision(tx, other);
      const t0 = "2026-09-01T10:00:00Z", t1 = "2026-09-02T10:00:00Z";
      await tx`insert into public.member_seen (user_id, seen_at, baseline) values (${h.memberId}, ${t0}, '2026-08-01T00:00:00Z'), (${other}, ${t1}, '2026-08-02T00:00:00Z')`;
      await tx`update public.bank_connections set last_successful_sync_at = ${t1} where id = ${h.connectionId}`;
      await tx`insert into public.bank_connections (institution_name, eb_session_id, consent_valid_until, status, last_error)
        values ('Invented failed bank', ${crypto.randomUUID()}, '2035-01-01', 'active', 'invented failure')`;
      await become(tx, "authenticated", h.memberId);
      const [a] = await tx<{ baseline: string; seen_at: string }[]>`select * from public.open_app()`;
      expect(iso(a!.baseline)).toBe(iso(t0));
      expect(iso(a!.seen_at)).toBeGreaterThan(iso(t0));
      await becomeOwner(tx);
      expect(iso((await seen(tx, other))!.baseline)).toBe(iso("2026-08-02T00:00:00Z"));
      expect(iso((await seen(tx, other))!.seen_at)).toBe(iso(t1));
      await become(tx, "authenticated", other);
      const [b] = await tx<{ baseline: string }[]>`select * from public.open_app()`;
      expect(iso(b!.baseline)).toBe(iso("2026-08-02T00:00:00Z")); // equality is not greater
    });
  });

  it("does not move baseline for an expired connection, or for an equal timestamp; seen_at still advances", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const h = await seedHousehold(tx);
      const prior = "2026-09-01T10:00:00Z";
      await tx`insert into public.member_seen values (${h.memberId}, ${prior}, '2026-08-01T00:00:00Z')`;
      await tx`update public.bank_connections set status = 'expired', last_successful_sync_at = '2030-01-01T00:00:00Z' where id = ${h.connectionId}`;
      await become(tx, "authenticated", h.memberId);
      const [expired] = await tx<{ baseline: string; seen_at: string }[]>`select * from public.open_app()`;
      expect(iso(expired!.baseline)).toBe(iso("2026-08-01T00:00:00Z"));
      expect(iso(expired!.seen_at)).toBeGreaterThan(iso(prior));
      await becomeOwner(tx);
      await tx`update public.bank_connections set status = 'active', last_successful_sync_at = ${expired!.seen_at} where id = ${h.connectionId}`;
      await become(tx, "authenticated", h.memberId);
      const [equal] = await tx<{ baseline: string }[]>`select * from public.open_app()`;
      expect(iso(equal!.baseline)).toBe(iso("2026-08-01T00:00:00Z"));
    });
  });

  it("twice in one transaction does not duplicate the first-open row", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const id = await createUser(tx, "twice"); await provision(tx, id);
      await become(tx, "authenticated", id);
      const first = await tx`select * from public.open_app()`;
      const second = await tx`select * from public.open_app()`;
      expect(first).toHaveLength(1); expect(second).toHaveLength(1);
      expect(second[0]!["baseline"]).toEqual(first[0]!["baseline"]);
      const [count] = await tx<{ n: number }[]>`select count(*)::int as n from public.member_seen`;
      expect(count!.n).toBe(1);
    });
  });
});

describe("§6 intro, §6.2 own rows and §6.3 profiles", () => {
  it("denies anon and aal1 every new table; open_app refuses them loudly", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const h = await seedHousehold(tx);
      await tx`insert into public.member_seen values (${h.memberId}, now(), now())`;
      await tx`insert into public.transaction_cleared (user_id, transaction_id) values (${h.memberId}, ${h.transactionId})`;
      await tx`insert into public.member_profiles values (${h.memberId}, 'Invented member')`;
      for (const [role, id, aal] of [["anon", null, "aal2"], ["authenticated", h.memberId, "aal1"], ["authenticated", h.outsiderId, "aal2"]] as const) {
        await become(tx, role, id, aal);
        for (const table of ["member_seen", "transaction_cleared", "member_profiles"] as const) {
          const read = await attempt(tx, sp => sp`select * from public.${sp(table)}`);
          expect(role === "anon" ? read.refused : read.rowCount === 0, `${role}/${aal} read ${table}`).toBe(true);
          const write = table === "member_seen"
            ? await attempt(tx, sp => sp`insert into public.member_seen values (${h.memberId}, now(), now())`)
            : table === "transaction_cleared"
              ? await attempt(tx, sp => sp`insert into public.transaction_cleared (user_id, transaction_id) values (${h.memberId}, ${h.transactionId})`)
              : await attempt(tx, sp => sp`insert into public.member_profiles values (${h.memberId}, 'Forbidden')`);
          expect(write.refused, `${role}/${aal} write ${table}`).toBe(true);
          expect(write.code, `${role}/${aal} ${table} must be denied by privileges/RLS`).toBe("42501");
        }
        const rpc = await attempt(tx, sp => sp`select public.open_app()`);
        expect(rpc.refused, `${role}/${aal} must get an error`).toBe(true);
      }
    });
  });

  it("policies retain membership and aal2 gates; household membership remains own-row", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const h = await seedHousehold(tx);
      const other = await createUser(tx, "other"); await provision(tx, other);
      await tx`insert into public.member_profiles values (${h.memberId}, 'Invented A'), (${other}, 'Invented B')`;
      await become(tx, "authenticated", h.memberId);
      const names = await tx<{ display_name: string }[]>`select display_name from public.member_profiles order by display_name`;
      expect(names.map(x => x.display_name)).toEqual(["Invented A", "Invented B"]);
      const ownMembership = await tx`select user_id from public.household_members`;
      expect(ownMembership.map(x => x["user_id"])).toEqual([h.memberId]);
      for (const action of [
        (sp: TransactionSql) => sp`insert into public.member_profiles values (${crypto.randomUUID()}, 'Forbidden')`,
        (sp: TransactionSql) => sp`update public.member_profiles set display_name = 'Forbidden'`,
        (sp: TransactionSql) => sp`delete from public.member_profiles`,
      ]) expect((await attempt(tx, action)).refused).toBe(true);
    });
  });

  it("lists every new-table policy and demands membership predicate in each", async () => {
    const policies = await sql<{ tablename: string; policyname: string; qual: string | null; with_check: string | null }[]>`
      select tablename, policyname, qual, with_check from pg_policies where schemaname = 'public'
      and tablename in ('member_seen', 'transaction_cleared', 'member_profiles')`;
    expect(policies.map(x => x.policyname).sort()).toEqual([
      "member_profiles_select_members", "member_seen_insert_own", "member_seen_select_own",
      "member_seen_update_own", "transaction_cleared_delete_own", "transaction_cleared_insert_own", "transaction_cleared_select_own",
    ]);
    for (const p of policies) expect(`${p.qual ?? ""} ${p.with_check ?? ""}`).toContain("is_household_member()");
  });

  it("adversarial: a member can directly move their own baseline backward and forward", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const h = await seedHousehold(tx);
      await tx`insert into public.member_seen values (${h.memberId}, now(), now())`;
      await become(tx, "authenticated", h.memberId);
      for (const instant of ["2000-01-01T00:00:00Z", "2035-01-01T00:00:00Z"]) {
        const [row] = await tx<{ baseline: string }[]>`update public.member_seen set baseline = ${instant}
          where user_id = ${h.memberId} returning baseline`;
        expect(iso(row!.baseline)).toBe(iso(instant));
      }
    });
  });

  it("cascades cleared rows when a transaction is deleted", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const h = await seedHousehold(tx);
      await tx`insert into public.transaction_cleared (user_id, transaction_id) values (${h.memberId}, ${h.transactionId})`;
      await tx`delete from public.transactions where id = ${h.transactionId}`;
      const rows = await tx`select * from public.transaction_cleared where transaction_id = ${h.transactionId}`;
      expect(rows).toHaveLength(0);
    });
  });
});

describe("§6.1 inserted_at", () => {
  it("forces now on member insert; rejects a changed update but permits same-value and ordinary updates", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const h = await seedHousehold(tx);
      await become(tx, "authenticated", h.memberId);
      const [created] = await tx<{ id: string; inserted_at: string }[]>`insert into public.transactions
        (origin, transaction_date_resolved, status, amount_minor, currency, direction, category_id, category_source, inserted_at)
        values ('manual', '2026-09-01', 'BOOK', 101, 'PLN', 'DBIT', ${h.categoryId}, 'manual',
          '2000-01-01T00:00:00Z') returning id, inserted_at`;
      expect(iso(created!.inserted_at)).toBeGreaterThan(iso("2026-01-01T00:00:00Z"));
      expect((await attempt(tx, sp => sp`update public.transactions set inserted_at = '2000-01-01T00:00:00Z' where id = ${created!.id}`)).code).toBe("42501");
      const same = await attempt(tx, sp => sp`update public.transactions set inserted_at = inserted_at where id = ${created!.id} returning id`);
      expect(same.refused, same.message ?? "").toBe(false); expect(same.rows).toHaveLength(1);
      const ordinary = await attempt(tx, sp => sp`update public.transactions set excluded_from_totals = true where id = ${created!.id} returning id`);
      expect(ordinary.refused).toBe(false); expect(ordinary.rows).toHaveLength(1);
    });
  });

  it("a member-created cash entry gets a fresh inserted_at", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const h = await seedHousehold(tx);
      await become(tx, "authenticated", h.memberId);
      const [cash] = await tx<{ id: string; inserted_at: string; created_by: string }[]>`insert into public.transactions
        (origin, transaction_date_resolved, status, amount_minor, currency, direction, category_id,
         category_source, merchant_display, inserted_at)
        values ('manual', '2026-09-01', 'BOOK', 105, 'PLN', 'DBIT', ${h.categoryId}, 'manual',
          'Invented cash', '2000-01-01T00:00:00Z') returning id, inserted_at, created_by`;
      expect(cash!.created_by).toBe(h.memberId);
      expect(iso(cash!.inserted_at)).toBeGreaterThan(iso("2026-01-01T00:00:00Z"));
    });
  });

  it("service_role sync-shaped re-upsert preserves the original inserted_at", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const h = await seedHousehold(tx);
      const entry = `invented-upsert-${crypto.randomUUID()}`;
      const row = toUpsertRow({ accountId: h.accountId, entryReference: entry, bookingDate: "2026-09-01", transactionDate: "2026-09-01", valueDate: null,
        transactionDateResolved: "2026-09-01", status: "BOOK", amountMinor: 101, currency: "PLN", direction: "DBIT",
        descriptionRaw: "Invented first", merchantDisplay: null, merchantKey: null, merchantSource: null, operationType: null, counterpartyNumber: null, rawPayloadId: h.rawPayloadId });
      expect(Object.hasOwn(row, "inserted_at")).toBe(false);
      await become(tx, "service_role", null);
      const [first] = await tx<{ id: string; inserted_at: string }[]>`insert into public.transactions
        (account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved, status,
         amount_minor, currency, direction, description_raw, raw_payload_id, inserted_at)
        values (${h.accountId}, ${entry}, '2026-09-01', '2026-09-01', '2026-09-01', 'BOOK', 101, 'PLN', 'DBIT',
          'Invented first', ${h.rawPayloadId}, '2025-01-01T00:00:00Z') returning id, inserted_at`;
      const [second] = await tx<{ id: string; inserted_at: string; description_raw: string }[]>`insert into public.transactions
        (account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved, status,
         amount_minor, currency, direction, description_raw, raw_payload_id)
        values (${h.accountId}, ${entry}, '2026-09-01', '2026-09-01', '2026-09-01', 'BOOK', 202, 'PLN', 'DBIT',
          'Invented second', ${h.rawPayloadId})
        on conflict (account_id, entry_reference) do update set amount_minor = excluded.amount_minor,
          description_raw = excluded.description_raw, raw_payload_id = excluded.raw_payload_id
        returning id, inserted_at, description_raw`;
      expect(second!.id).toBe(first!.id);
      expect(second!.inserted_at).toEqual(first!.inserted_at);
      expect(second!.description_raw).toBe("Invented second");
    });
  });
});

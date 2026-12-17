/**
 * #200 (notify part) verifier, N1: `public.notify_checklist_upload_dates()` also returns each
 * account's latest `uploaded_at`; owner, `security definer`, empty `search_path` and grants exactly
 * as before (EXECUTE for service_role only).
 *
 * Written from the criterion's words: "two uploads for one account (different days) → both rows carry
 * the later uploaded_at; a synced account or one with a connection is not returned; anon/authenticated
 * cannot execute; service_role can". Rolled-back transactions only; invented values only.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";

import { attempt, become, connect, createUser, inRolledBackTransaction, insertConnection, provision } from "../rls/support.ts";

const FN = "public.notify_checklist_upload_dates()";

let sql: Sql;
beforeAll(async () => {
  sql = await connect();
});
afterAll(async () => {
  await sql?.end({ timeout: 5 });
});

let ibanSeq = 0;
async function savingsAccount(tx: TransactionSql, name: string, id?: string): Promise<string> {
  ibanSeq += 1;
  const iban = `PL00${String(Date.now() % 1e9).padStart(9, "0")}${String(ibanSeq).padStart(4, "0")}200200200200`;
  const [row] = id
    ? await tx`insert into public.accounts (id, name, currency, kind, own_number, display_name)
        values (${id}, ${name}, 'PLN', 'savings', ${iban}, ${name}) returning id`
    : await tx`insert into public.accounts (name, currency, kind, own_number, display_name)
        values (${name}, 'PLN', 'savings', ${iban}, ${name}) returning id`;
  return row!.id as string;
}

/** Inserted as the table owner, so `uploaded_at` is the given instant (the guard only stamps it for `authenticated`). */
async function upload(tx: TransactionSql, account: string, user: string, newest: string, uploadedAt: string): Promise<void> {
  await tx`insert into public.account_uploads (account_id, uploaded_by, uploaded_at, rows_added, rows_present, newest_booking_date, oldest_resolved_date, balance_minor, balance_as_of, file_name, file)
    values (${account}, ${user}, (${uploadedAt}::text)::timestamptz, 1, 1, ${newest}, '2026-01-01', 424242, ${newest}, 'wymyslony-200.csv', '\\x00'::bytea)`;
}

type Row = { account_id: string; d: string; at: string };
async function readAsServiceRole(tx: TransactionSql): Promise<Row[]> {
  await tx`set local timezone = 'UTC'`;
  await become(tx, "service_role", null);
  const rows = await tx<Row[]>`select account_id, newest_booking_date::text as d, last_uploaded_at::text as at from public.notify_checklist_upload_dates()`;
  await tx.unsafe("reset role");
  return rows;
}

describe("N1: what it returns", () => {
  it("result columns are exactly account_id, newest_booking_date, last_uploaded_at (no balance, file or author)", async () => {
    const [row] = await sql<{ result: string }[]>`select pg_get_function_result(${FN}::regprocedure) as result`;
    expect(row!.result).toBe("TABLE(account_id uuid, newest_booking_date date, last_uploaded_at timestamp with time zone)");
  });

  it("two uploads for one account on different days → both rows carry the later uploaded_at, whichever file reaches further", async () =>
    inRolledBackTransaction(sql, async (tx) => {
      const user = await createUser(tx, "n1-200");
      await provision(tx, user);
      const acc = await savingsAccount(tx, "Wgrywane N1");
      // The later upload is the file with the OLDER newest booking: the maximum is per account,
      // not taken from the row with the greatest booking date.
      await upload(tx, acc, user, "2026-08-18", "2026-09-02 09:15:00.123456+00");
      await upload(tx, acc, user, "2026-07-31", "2026-09-20 18:40:00.654321+00");
      const rows = (await readAsServiceRole(tx)).filter((r) => r.account_id === acc);
      expect(rows).toEqual([
        { account_id: acc, d: "2026-07-31", at: "2026-09-20 18:40:00.654321+00" },
        { account_id: acc, d: "2026-08-18", at: "2026-09-20 18:40:00.654321+00" },
      ]);
    }));

  it("the maximum is per account: a second account keeps its own latest upload, not the other's", async () =>
    inRolledBackTransaction(sql, async (tx) => {
      const user = await createUser(tx, "n1-200b");
      await provision(tx, user);
      const low = await savingsAccount(tx, "Wgrywane Niskie", "00000000-0000-4000-8000-000000000200");
      const high = await savingsAccount(tx, "Wgrywane Wysokie", "ffffffff-ffff-4fff-8fff-ffffffff0200");
      await upload(tx, low, user, "2026-08-10", "2026-08-11 10:00:00+00");
      await upload(tx, low, user, "2026-08-12", "2026-08-13 10:00:00+00");
      await upload(tx, high, user, "2026-09-18", "2026-10-05 10:00:00+00");
      const rows = (await readAsServiceRole(tx)).filter((r) => r.account_id === low || r.account_id === high);
      expect(rows).toEqual([
        { account_id: low, d: "2026-08-10", at: "2026-08-13 10:00:00+00" },
        { account_id: low, d: "2026-08-12", at: "2026-08-13 10:00:00+00" },
        { account_id: high, d: "2026-09-18", at: "2026-10-05 10:00:00+00" },
      ]);
    }));

  it("uploads tied to the microsecond: one value, kept to the microsecond; one microsecond later wins", async () =>
    inRolledBackTransaction(sql, async (tx) => {
      const user = await createUser(tx, "n1-200c");
      await provision(tx, user);
      const tie = await savingsAccount(tx, "Wgrywane Remis");
      await upload(tx, tie, user, "2026-09-10", "2026-10-01 07:00:00.000001+00");
      await upload(tx, tie, user, "2026-09-18", "2026-10-01 07:00:00.000001+00");
      const step = await savingsAccount(tx, "Wgrywane Krok");
      await upload(tx, step, user, "2026-09-10", "2026-10-01 07:00:00.000002+00");
      await upload(tx, step, user, "2026-09-18", "2026-10-01 07:00:00.000001+00");
      const rows = await readAsServiceRole(tx);
      expect(rows.filter((r) => r.account_id === tie).map((r) => [r.d, r.at])).toEqual([
        ["2026-09-10", "2026-10-01 07:00:00.000001+00"],
        ["2026-09-18", "2026-10-01 07:00:00.000001+00"],
      ]);
      expect(rows.filter((r) => r.account_id === step).map((r) => r.at)).toEqual([
        "2026-10-01 07:00:00.000002+00",
        "2026-10-01 07:00:00.000002+00",
      ]);
    }));

  it("a synced account (one with a connection) is not returned, even when it holds upload rows", async () =>
    inRolledBackTransaction(sql, async (tx) => {
      const user = await createUser(tx, "n1-200d");
      await provision(tx, user);
      // (1) An uploaded account later turned into a connected one: the schema allows the update as a
      // whole row (accounts_connection_xor_upload), and its uploads stay behind.
      const converted = await savingsAccount(tx, "Wgrywane Potem Bank");
      await upload(tx, converted, user, "2026-09-18", "2026-10-05 10:00:00+00");
      const conn = await insertConnection(tx);
      await tx`update public.accounts set kind = 'current', connection_id = ${conn}, eb_account_uid = 'wymyslone-200',
        own_number = null, display_name = null where id = ${converted}`;
      // (2) A current, connected account with an upload row the guard would refuse (trigger bypassed).
      const [synced] = await tx`insert into public.accounts (connection_id, eb_account_uid, name, currency, kind)
        values (${conn}, 'wymyslone-200-b', 'Konto bankowe', 'PLN', 'current') returning id`;
      await tx`set local session_replication_role = replica`;
      await upload(tx, synced!.id as string, user, "2026-09-25", "2026-10-06 10:00:00+00");
      await tx`set local session_replication_role = origin`;
      // (3) A savings account with no upload has no row either.
      const empty = await savingsAccount(tx, "Wgrywane Puste");
      // Control: an uploaded account in the same transaction is returned.
      const kept = await savingsAccount(tx, "Wgrywane Zostaje");
      await upload(tx, kept, user, "2026-09-18", "2026-10-05 10:00:00+00");

      const ids = new Set((await readAsServiceRole(tx)).map((r) => r.account_id));
      expect(ids.has(kept)).toBe(true);
      expect(ids.has(converted)).toBe(false);
      expect(ids.has(synced!.id as string)).toBe(false);
      expect(ids.has(empty)).toBe(false);
    }));
});

describe("N1: owner, security definer, empty search_path, grants exactly as before", () => {
  it("owner postgres, security definer, stable, search_path empty; ACL is postgres + service_role only", async () => {
    const [meta] = await sql<{ owner: string; secdef: boolean; vol: string; config: string[] | null; acl: string }[]>`
      select pg_get_userbyid(proowner) as owner, prosecdef as secdef, provolatile as vol, proconfig as config, proacl::text as acl
      from pg_proc where oid = ${FN}::regprocedure`;
    expect(meta!.owner).toBe("postgres");
    expect(meta!.secdef).toBe(true);
    expect(meta!.vol).toBe("s");
    expect(meta!.config).toEqual(['search_path=""']);
    // Measured on the local stack before the migration (old signature): {postgres=X/postgres,service_role=X/postgres}.
    expect(meta!.acl).toBe("{postgres=X/postgres,service_role=X/postgres}");
  });

  it("has_function_privilege: public, anon, authenticated no; service_role yes", async () => {
    for (const [role, ok] of [["public", false], ["anon", false], ["authenticated", false], ["service_role", true]] as const) {
      const [row] = await sql<{ ok: boolean }[]>`select has_function_privilege(${role}, ${FN}, 'execute') as ok`;
      expect(row!.ok, role).toBe(ok);
    }
  });

  it("anon and an aal2 household member are refused 42501; service_role executes and gets rows", async () =>
    inRolledBackTransaction(sql, async (tx) => {
      const user = await createUser(tx, "n1-200e");
      await provision(tx, user);
      const acc = await savingsAccount(tx, "Wgrywane Prawa");
      await upload(tx, acc, user, "2026-09-18", "2026-10-05 10:00:00+00");
      await become(tx, "authenticated", user, "aal2");
      expect((await attempt(tx, (sp) => sp.unsafe(`select * from ${FN}`))).code).toBe("42501");
      await tx.unsafe("reset role");
      await become(tx, "anon", null);
      expect((await attempt(tx, (sp) => sp.unsafe(`select * from ${FN}`))).code).toBe("42501");
      await tx.unsafe("reset role");
      await become(tx, "service_role", null);
      const rows = await tx`select * from public.notify_checklist_upload_dates()`;
      expect(rows.some((r) => r.account_id === acc)).toBe(true);
      expect(Object.keys(rows[0]!).sort()).toEqual(["account_id", "last_uploaded_at", "newest_booking_date"]);
      const text = JSON.stringify(rows);
      expect(text).not.toContain("424242");
      expect(text).not.toContain("wymyslony-200.csv");
      expect(text).not.toContain(user);
    }));

  it("service_role still has no grant on account_uploads itself (the definer is its only way in)", async () => {
    const t = await sql`select privilege_type from information_schema.role_table_grants
      where table_schema = 'public' and table_name = 'account_uploads' and grantee = 'service_role'`;
    expect(t).toHaveLength(0);
  });
});

describe("N1: the drop + create left nothing depending on the old signature", () => {
  it("one function by that name, no object depends on it, no other function body or view names it", async () => {
    const overloads = await sql`select oid from pg_proc where proname = 'notify_checklist_upload_dates'`;
    expect(overloads).toHaveLength(1);
    const deps = await sql`select classid::regclass::text as c from pg_depend
      where refobjid = ${FN}::regprocedure and deptype <> 'i'`;
    expect(deps).toEqual([]);
    const callers = await sql<{ name: string }[]>`select p.oid::regprocedure::text as name from pg_proc p
      where p.prosrc like '%notify_checklist_upload_dates%' and p.oid <> ${FN}::regprocedure`;
    expect(callers).toEqual([]);
    const views = await sql`select viewname from pg_views where definition like '%notify_checklist_upload_dates%'`;
    expect(views).toEqual([]);
  });
});

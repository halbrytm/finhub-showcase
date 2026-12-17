/**
 * #150 P4 verifier: the two definer functions the scheduled check reads the manual tables through
 * (/cto: "service_role reads the manual tables only through two definer functions"; brief: they
 * return no amount, note or file; no table grant to service_role on the manual tables, as
 * tests/manual-balances-70 intends). Rolled-back transactions; invented values only.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";

import { attempt, become, connect, createUser, inRolledBackTransaction, insertAccount, insertConnection, provision } from "../rls/support.ts";

let sql: Sql;
beforeAll(async () => {
  sql = await connect();
});
afterAll(async () => {
  await sql?.end({ timeout: 5 });
});

const FNS = ["public.notify_checklist_manual_items()", "public.notify_checklist_upload_dates()"];
const MANUAL_TABLES = ["manual_items", "manual_balances", "account_uploads"];

describe("who may call them", () => {
  for (const fn of FNS) {
    it(`${fn}: service_role only`, async () => {
      const expected: Record<string, boolean> = { public: false, anon: false, authenticated: false, service_role: true };
      for (const [role, ok] of Object.entries(expected)) {
        const [row] = await sql<{ ok: boolean }[]>`select has_function_privilege(${role}, ${fn}, 'execute') as ok`;
        expect(row!.ok, role).toBe(ok);
      }
      const [meta] = await sql<{ secdef: boolean; owner: string; config: string[] | null; volatile: string }[]>`
        select prosecdef as secdef, pg_get_userbyid(proowner) as owner, proconfig as config, provolatile as volatile
        from pg_proc where oid = ${fn}::regprocedure`;
      expect(meta!.secdef).toBe(true);
      expect(meta!.owner).toBe("postgres");
      expect(meta!.config).toContain('search_path=""');
    });

    it(`${fn}: an aal2 household member and anon are refused 42501`, async () =>
      inRolledBackTransaction(sql, async (tx) => {
        const user = await createUser(tx, "p4-definer");
        await provision(tx, user);
        await become(tx, "authenticated", user, "aal2");
        expect((await attempt(tx, (sp) => sp.unsafe(`select * from ${fn}`))).code).toBe("42501");
        await tx.unsafe("reset role");
        await become(tx, "anon", null);
        expect((await attempt(tx, (sp) => sp.unsafe(`select * from ${fn}`))).code).toBe("42501");
      }));
  }

  it("the definer allow-list for `authenticated` is unchanged: neither function is callable by it", async () => {
    const rows = await sql<{ name: string }[]>`
      select p.proname as name from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.prosecdef and has_function_privilege('authenticated', p.oid, 'execute')
        and p.proname like 'notify_%'`;
    expect(rows).toEqual([]);
  });
});

describe("what they return: no amount, note, author, balance or file", () => {
  it("result columns are exactly the checklist's", async () => {
    const rows = await sql<{ fn: string; result: string }[]>`
      select p.proname as fn, pg_get_function_result(p.oid) as result from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'notify_checklist_%' order by 1`;
    expect(rows).toEqual([
      { fn: "notify_checklist_manual_items", result: 'TABLE(name text, "position" bigint, latest_as_of date)' },
      // #200 N1 (20261030180000): the latest upload instant per account joins the date; still no balance or file.
      { fn: "notify_checklist_upload_dates", result: "TABLE(account_id uuid, newest_booking_date date, last_uploaded_at timestamp with time zone)" },
    ]);
  });

  async function seed(tx: TransactionSql) {
    const user = await createUser(tx, "p4-seed");
    await provision(tx, user);
    // `position` is an identity column: insertion order is position order.
    const [active] = await tx`insert into public.manual_items (name, item_group) values ('Gotówka wymyślona', 'konta') returning id`;
    const [archived] = await tx`insert into public.manual_items (name, item_group) values ('Zarchiwizowana', 'konta') returning id`;
    const [never] = await tx`insert into public.manual_items (name, item_group) values ('Bez wpisu', 'oszczednosci') returning id`;
    for (const [item, asOf] of [[active!.id, "2026-08-31"], [active!.id, "2026-09-30"], [archived!.id, "2026-09-30"]] as const) {
      await tx`insert into public.manual_balances (item_id, as_of, amount_minor, note, entered_by) values (${item}, ${asOf}, 987654, 'NOTATKA-WYMYSLONA', ${user})`;
    }
    await tx`update public.manual_items set archived_at = now() where id = ${archived!.id}`;
    const [savings] = await tx`insert into public.accounts (name, currency, kind, own_number, display_name)
      values ('Wgrywane', 'PLN', 'savings', 'PL00123456789012345678901234', 'Wgrywane') returning id`;
    for (const [account, newest] of [[savings!.id, "2026-10-15"], [savings!.id, "2026-10-20"]] as const) {
      await tx`insert into public.account_uploads (account_id, uploaded_by, rows_added, rows_present, newest_booking_date, oldest_resolved_date, balance_minor, balance_as_of, file_name, file)
        values (${account}, ${user}, 1, 1, ${newest}, '2026-01-01', 555555, ${newest}, 'wymyslony.csv', '\\x00'::bytea)`;
    }
    // A connected account's upload, if the schema allows one at all, must not appear.
    const current = await insertAccount(tx, await insertConnection(tx));
    await attempt(tx, (sp) => sp`insert into public.account_uploads (account_id, uploaded_by, rows_added, rows_present, newest_booking_date, oldest_resolved_date, balance_minor, balance_as_of, file_name, file)
        values (${current}, ${user}, 1, 1, '2026-10-21', '2026-01-01', 555555, '2026-10-21', 'wymyslony.csv', '\\x00'::bytea)`);
    return { active: active!.id, never: never!.id, savings: savings!.id, current };
  }

  it("manual items: active only, by position, each with its newest „Stan na” (null with none)", async () =>
    inRolledBackTransaction(sql, async (tx) => {
      await seed(tx);
      await become(tx, "service_role", null);
      const rows = await tx`select * from public.notify_checklist_manual_items()`;
      expect(Object.keys(rows[0] ?? {}).sort()).toEqual(["latest_as_of", "name", "position"]);
      const asText = await tx<{ name: string; d: string | null }[]>`select name, latest_as_of::text as d from public.notify_checklist_manual_items()`;
      // The migrations seed default items of their own; only this test's three are asserted.
      const mine = asText.filter((r) => ["Gotówka wymyślona", "Zarchiwizowana", "Bez wpisu"].includes(r.name));
      expect(mine).toEqual([{ name: "Gotówka wymyślona", d: "2026-09-30" }, { name: "Bez wpisu", d: null }]);
      // Exactly the active items, as Miesiąc reads them.
      await tx.unsafe("reset role");
      const [active] = await tx<{ n: number }[]>`select count(*)::int as n from public.manual_items where archived_at is null`;
      expect(asText.length).toBe(active!.n);
      const text = JSON.stringify(rows);
      expect(text).not.toContain("987654");
      expect(text).not.toContain("NOTATKA");
    }));

  it("upload dates: only uploaded savings accounts (no connection), no balance or file", async () =>
    inRolledBackTransaction(sql, async (tx) => {
      const ids = await seed(tx);
      await become(tx, "service_role", null);
      const rows = await tx<{ account_id: string; d: string }[]>`select account_id, newest_booking_date::text as d from public.notify_checklist_upload_dates()`;
      expect(rows).toEqual([
        { account_id: ids.savings, d: "2026-10-15" },
        { account_id: ids.savings, d: "2026-10-20" },
      ]);
      const raw = JSON.stringify(await tx`select * from public.notify_checklist_upload_dates()`);
      expect(raw).not.toContain("555555");
      expect(raw).not.toContain("wymyslony.csv");
    }));
});

describe("no table grant to service_role on the manual tables", () => {
  for (const table of MANUAL_TABLES) {
    it(`${table}: no table or column privilege for service_role, and a direct read is refused`, async () => {
      const t = await sql`select privilege_type from information_schema.role_table_grants
        where table_schema = 'public' and table_name = ${table} and grantee = 'service_role'`;
      expect(t).toHaveLength(0);
      const c = await sql`select column_name from information_schema.column_privileges
        where table_schema = 'public' and table_name = ${table} and grantee = 'service_role'`;
      expect(c).toHaveLength(0);
      await inRolledBackTransaction(sql, async (tx) => {
        await become(tx, "service_role", null);
        expect((await attempt(tx, (sp) => sp.unsafe(`select 1 from public.${table} limit 1`))).code).toBe("42501");
      });
    });
  }
});

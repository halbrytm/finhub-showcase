/** Job 3 step 1.2 schema/privilege verification, independent of implementation text. */
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Sql } from "postgres";
import { connect } from "../rls/support.ts";

let sql: Sql;
beforeAll(async () => { sql = await connect(); });
afterAll(async () => { if (sql) await sql.end({ timeout: 5 }); });

it("§6 has the per-member/per-key primary key, required dismissal level and timestamp", async () => {
  const columns = await sql<{ column_name: string; data_type: string; is_nullable: string; column_default: string | null }[]>`
    select column_name, data_type, is_nullable, column_default from information_schema.columns
    where table_schema = 'public' and table_name = 'banner_dismissals' order by ordinal_position`;
  expect(columns.map(c => [c.column_name, c.data_type, c.is_nullable])).toEqual([
    ["user_id", "uuid", "NO"], ["banner_key", "text", "NO"], ["level", "text", "NO"],
    ["dismissed_at", "timestamp with time zone", "NO"],
  ]);
  expect(columns.find(c => c.column_name === "dismissed_at")?.column_default).toBe("now()");
  const pk = await sql<{ column_name: string }[]>`
    select a.attname as column_name from pg_constraint c
    join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace
    join unnest(c.conkey) with ordinality as k(attnum, ord) on true
    join pg_attribute a on a.attrelid = t.oid and a.attnum = k.attnum
    where n.nspname = 'public' and t.relname = 'banner_dismissals' and c.contype = 'p' order by k.ord`;
  expect(pk.map(x => x.column_name)).toEqual(["user_id", "banner_key"]);
});

it("§6 own-row policies all require caller identity plus household membership; RLS is enabled", async () => {
  const [table] = await sql<{ relrowsecurity: boolean }[]>`select relrowsecurity from pg_class where oid = 'public.banner_dismissals'::regclass`;
  expect(table?.relrowsecurity).toBe(true);
  const policies = await sql<{ policyname: string; roles: string[]; cmd: string; qual: string | null; with_check: string | null }[]>`
    select policyname, roles, cmd, qual, with_check from pg_policies
    where schemaname = 'public' and tablename = 'banner_dismissals'`;
  expect(policies.map(p => p.cmd).sort()).toEqual(["INSERT", "SELECT", "UPDATE"]);
  for (const p of policies) {
    expect(p.roles).toEqual(["authenticated"]);
    for (const expression of [p.qual, p.with_check].filter(Boolean)) {
      expect(expression).toContain("is_household_member()");
      expect(expression).toContain("auth.uid()");
    }
  }
});

it("§6 grants table writes only to authenticated, and RPC only to authenticated with invoker security", async () => {
  const [rights] = await sql<{ authenticated: boolean; anon: boolean }[]>`
    select has_table_privilege('authenticated', 'public.banner_dismissals', 'SELECT, INSERT, UPDATE') as authenticated,
      has_table_privilege('anon', 'public.banner_dismissals', 'SELECT') as anon`;
  expect(rights).toEqual({ authenticated: true, anon: false });
  const [fn] = await sql<{ invoker: boolean; authenticated: boolean; anon: boolean }[]>`
    select not p.prosecdef as invoker,
      has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated,
      has_function_privilege('anon', p.oid, 'EXECUTE') as anon
    from pg_proc p where p.oid = 'public.dismiss_banner(text,text)'::regprocedure`;
  expect(fn).toEqual({ invoker: true, authenticated: true, anon: false });
});

/** Job 5 step 2.1: the migration that widens `pick_category` and `undo_pick` keeps both functions'
 * security mode, `search_path` and grants.
 *
 * The expected values are not read from the migration: the step 2.1 verifier replayed the chain to
 * 20261001140000 (`supabase db reset --version 20261001140000`), read `pg_proc` and
 * `has_function_privilege` there, then replayed to the head and found them identical. This file
 * pins what was measured before the widening. Read-only; touches no row.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import { connect } from "../rls/support.ts";

let sql: Sql;
beforeAll(async () => { sql = await connect(); }, 30_000);
afterAll(async () => { if (sql) await sql.end({ timeout: 5 }); });

describe("step 2.1 migration: pick_category and undo_pick keep their security", () => {
  it("are security invoker, search_path = '', and executable by authenticated and service_role only", async () => {
    const rows = await sql<{ proname: string; args: string; prosecdef: boolean; proconfig: string[] | null; acl: string }[]>`
      select p.proname, pg_get_function_identity_arguments(p.oid) as args, p.prosecdef, p.proconfig,
        p.proacl::text as acl
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname in ('pick_category', 'undo_pick') order by p.proname`;
    expect(rows).toEqual([
      { proname: "pick_category", args: "p_plan jsonb", prosecdef: false, proconfig: ['search_path=""'],
        acl: "{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}" },
      { proname: "undo_pick", args: "p_prior jsonb", prosecdef: false, proconfig: ['search_path=""'],
        acl: "{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}" },
    ]);
    const privileges = await sql<{ role: string; fn: string; can: boolean }[]>`
      select r as role, f as fn, has_function_privilege(r, f, 'execute') as can
      from unnest(array['anon', 'authenticated', 'service_role']) r
      cross join unnest(array['public.pick_category(jsonb)', 'public.undo_pick(jsonb)']) f order by 1, 2`;
    expect(privileges.filter((p) => p.can).map((p) => `${p.role} ${p.fn}`)).toEqual([
      "authenticated public.pick_category(jsonb)", "authenticated public.undo_pick(jsonb)",
      "service_role public.pick_category(jsonb)", "service_role public.undo_pick(jsonb)",
    ]);
  });
});

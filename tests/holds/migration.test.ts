/** Job 5 step 1.2: replay the old and new RPC definitions in one rollback-only
 * transaction and compare live catalog metadata, not migration text claims. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";
import { connect, inRolledBackTransaction } from "../rls/support.ts";

let sql: Sql;
beforeAll(async () => { sql = await connect(); }, 30_000);
afterAll(async () => { if (sql) await sql.end({ timeout: 5 }); });

const migrations = resolve(import.meta.dirname, "../../supabase/migrations");

function definition(file: string, name: "pick_category" | "undo_pick") {
  const source = readFileSync(resolve(migrations, file), "utf8");
  const start = source.indexOf(`create function public.${name}(`) >= 0
    ? source.indexOf(`create function public.${name}(`)
    : source.indexOf(`create or replace function public.${name}(`);
  if (start < 0) throw new Error(`${name} definition absent`);
  const end = source.indexOf("$$;", start);
  if (end < 0) throw new Error(`${name} definition incomplete`);
  return source.slice(start, end + 3).replace(/^create function/, "create or replace function");
}

async function metadata(tx: TransactionSql, name: string) {
  const [routine] = await tx<{ security_definer: boolean; config: string[] | null;
    anon: boolean; authenticated: boolean; service_role: boolean }[]>`
    select p.prosecdef as security_definer, p.proconfig as config,
      has_function_privilege('anon', p.oid, 'execute') as anon,
      has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
      has_function_privilege('service_role', p.oid, 'execute') as service_role
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = ${name}`;
  const grants = await tx<{ grantee: string; privilege_type: string }[]>`
    select grantee, privilege_type from information_schema.routine_privileges
    where routine_schema = 'public' and routine_name = ${name}
    order by grantee, privilege_type`;
  return { routine, grants };
}

describe("AC12 migration compatibility", () => {
  for (const name of ["pick_category", "undo_pick"] as const) it(`${name} preserves security mode, search_path, grants and revokes after replay`, async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      await tx.unsafe(definition("20260930190000_pick_and_undo.sql", name));
      const before = await metadata(tx, name);
      await tx.unsafe(definition("20261001140000_visibility_in_job1_rpcs.sql", name));
      const after = await metadata(tx, name);
      expect(after).toEqual(before);
      expect(after.routine).toMatchObject({
        security_definer: false, config: ['search_path=""'], anon: false,
        authenticated: true, service_role: true,
      });
      expect(after.grants.some((grant) => grant.grantee === "PUBLIC")).toBe(false);
    });
  });
});

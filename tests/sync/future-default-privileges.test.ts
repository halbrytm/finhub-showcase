/**
 * LI-2 — AFTER all migrations are replayed, WHEN postgres creates a new
 * table in public, THEN anon, authenticated and service_role shall each
 * receive zero table privileges by default, while owner postgres keeps its
 * normal privileges. Existing explicit table grants and defaults for
 * functions, sequences, schemas and types shall remain unchanged.
 *
 * Derived from the criterion's own words in the verification brief, not
 * from 20260922132000_future_public_table_defaults.sql's body. Every probe
 * runs inside a transaction that is rolled back, including the invented
 * table it creates, so this file needs no db:reset afterwards and leaves
 * the database exactly as it found it.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { APP_ROLES, connect, inRolledBackTransaction } from "../rls/support.ts";
import type { Sql, TransactionSql } from "postgres";

let sql: Sql;

/** The seven ordinary table privileges named in the criterion. */
const TABLE_PRIVILEGES = [
  "SELECT",
  "INSERT",
  "UPDATE",
  "DELETE",
  "TRUNCATE",
  "REFERENCES",
  "TRIGGER",
] as const;

beforeAll(async () => {
  sql = await connect();
}, 30_000);

afterAll(async () => {
  if (sql) await sql.end({ timeout: 5 });
});

/** has_table_privilege for every (role, privilege) pair, as booleans. */
async function privilegeMatrix(
  tx: TransactionSql,
  table: string,
  roles: readonly string[],
): Promise<Record<string, Record<string, boolean>>> {
  const rows = await tx<{ grantee: string; privilege: string; allowed: boolean }[]>`
    select
      r.role as grantee,
      p.privilege,
      has_table_privilege(r.role, ${`public.${table}`}, p.privilege) as allowed
    from unnest(${roles}::text[]) as r(role)
    cross join unnest(${TABLE_PRIVILEGES}::text[]) as p(privilege)
  `;
  const matrix: Record<string, Record<string, boolean>> = {};
  for (const row of rows) {
    matrix[row.grantee] ??= {};
    matrix[row.grantee]![row.privilege] = row.allowed;
  }
  return matrix;
}

describe("LI-2 — future public table default privileges", () => {
  it("gives anon, authenticated and service_role zero privileges on a table postgres creates after replay, while postgres keeps its own", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const table = `li2_future_${crypto.randomUUID().replaceAll("-", "")}`;
      await tx.unsafe(`create table public.${table} (id integer)`);

      const matrix = await privilegeMatrix(tx, table, [...APP_ROLES, "postgres"]);

      for (const role of APP_ROLES) {
        for (const privilege of TABLE_PRIVILEGES) {
          expect(matrix[role]?.[privilege], `${role} ${privilege} on ${table}`).toBe(false);
        }
      }
      for (const privilege of TABLE_PRIVILEGES) {
        expect(matrix["postgres"]?.[privilege], `postgres ${privilege} on ${table}`).toBe(true);
      }

      const [owner] = await tx<{ owner: string }[]>`
        select pg_get_userbyid(relowner) as owner
        from pg_class
        where oid = ${`public.${table}`}::regclass
      `;
      expect(owner?.owner).toBe("postgres");
    });
  });

  it("still gives postgres zero anon table privileges on the same future table — the 20260919 revoke is not shadowed by the 20260922 one", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const table = `li2_anon_still_zero_${crypto.randomUUID().replaceAll("-", "")}`;
      await tx.unsafe(`create table public.${table} (id integer)`);

      const grants = await tx<{ privilege_type: string }[]>`
        select privilege_type
        from information_schema.role_table_grants
        where table_schema = 'public' and table_name = ${table} and grantee = 'anon'
      `;
      expect(grants).toEqual([]);
    });
  });

  it("leaves an existing table's explicit grants unchanged", async () => {
    // connection_accesses was created by 20260919162115_connection_access_budget.sql
    // with an explicit revoke-then-grant block, before LI-2's own migration
    // exists. If LI-2 revoked from an existing table, or from postgres, this
    // would change.
    const grants = await sql<{ grantee: string; privilege_type: string }[]>`
      select grantee, privilege_type
      from information_schema.role_table_grants
      where table_schema = 'public' and table_name = 'connection_accesses'
      order by grantee, privilege_type
    `;
    const byGrantee: Record<string, string[]> = {};
    for (const grant of grants) {
      (byGrantee[grant.grantee] ??= []).push(grant.privilege_type);
    }
    expect(byGrantee["anon"]).toBeUndefined();
    expect(byGrantee["authenticated"]).toEqual(["SELECT"]);
    expect(byGrantee["service_role"]).toEqual(["SELECT"]);
    expect(byGrantee["postgres"]?.sort()).toEqual(
      ["DELETE", "INSERT", "REFERENCES", "SELECT", "TRIGGER", "TRUNCATE", "UPDATE"].sort(),
    );
  });

  it("does not alter default privileges for sequences, functions, schemas or types", async () => {
    // pg_default_acl carries one row per (role, schema, object kind) that has
    // ever had "alter default privileges" run against it. LI-2 touches only
    // kind 'r' (relations/tables). If it — or anything else replayed after
    // it — had touched another kind for role postgres in schema public,
    // these would differ from what 20260919162115 alone produces.
    const rows = await sql<{ kind: string; grantee: string; privilege: string }[]>`
      select
        defaclobjtype as kind,
        (aclexplode(defaclacl)).grantee::regrole::text as grantee,
        (aclexplode(defaclacl)).privilege_type as privilege
      from pg_default_acl
      where defaclrole = 'postgres'::regrole and defaclnamespace = 'public'::regnamespace
      order by kind, grantee, privilege
    `;

    const byKind = new Map<string, Set<string>>();
    for (const row of rows) {
      if (!byKind.has(row.kind)) byKind.set(row.kind, new Set());
      byKind.get(row.kind)!.add(row.grantee);
    }

    // Sequences: untouched by any migration to date — Supabase's own
    // built-in default still grants USAGE/SELECT/UPDATE to all three roles.
    expect([...(byKind.get("S") ?? [])].sort()).toEqual(
      ["anon", "authenticated", "postgres", "service_role"].sort(),
    );

    // Functions: untouched — still EXECUTE to all three roles by default.
    expect([...(byKind.get("f") ?? [])].sort()).toEqual(
      ["anon", "authenticated", "postgres", "service_role"].sort(),
    );

    // Schemas and types: no migration has ever run "alter default
    // privileges ... on schemas/types" for role postgres in schema public,
    // so no row exists for either kind at all — the cluster's own default
    // applies, unmodified.
    expect(byKind.has("n")).toBe(false);
    expect(byKind.has("T")).toBe(false);

    // Tables: exactly what LI-2 plus the 20260919 revoke should leave —
    // postgres only. This is the one kind LI-2 is allowed to have changed.
    expect([...(byKind.get("r") ?? [])].sort()).toEqual(["postgres"]);
  });
});

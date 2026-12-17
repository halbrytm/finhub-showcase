/**
 * Step 1.1 — AC27, written from the criterion's own words.
 *
 *   AC27. The system shall permit a provisioned household user to read and
 *         write every row of household data, and shall permit no access to
 *         any other caller.
 *
 * "Provisioned" means a row in `household_members`; the migration seeds none,
 * because the two accounts are created out of band (D6). "Every row of
 * household data" means all eight tables of §6, `merchant_categories`
 * included — §6 says in as many words that a policy written for only the
 * obvious four would leave it readable.
 *
 * Everything runs in a transaction that is rolled back; fixtures are invented.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "postgres";

import {
  APP_ROLES,
  HOUSEHOLD_TABLES,
  attempt,
  become,
  becomeOwner,
  connect,
  createUser,
  inRolledBackTransaction,
  insertInto,
  provision,
  seedHousehold,
  seededRow,
} from "./support.ts";

let sql: Sql;

/** AC5 makes raw_payloads append-only, so "write" there means insert only. */
const APPEND_ONLY = new Set<string>(["raw_payloads"]);

/**
 * Brief D13 ("Category management in the MVP: add, rename, deactivate") and job 4 AC8: a category
 * is only ever deactivated, never deleted. Job 4 step 1.1, round 2
 * (`20261003110000_job4_categories.sql` section 5) made that a database rule: a member's delete of
 * a category is refused, because a delete was a route around AC8 that left no log entry. "Write"
 * there means insert and update; the delete half of this test now asserts the refusal instead
 * (job 4 step 1.1 verifier, round 2 — the narrower, later rule wins, as AC5 does above).
 */
const NO_MEMBER_DELETE = new Set<string>(["categories"]);

beforeAll(async () => {
  sql = await connect();
}, 30_000);

afterAll(async () => {
  if (sql) await sql.end({ timeout: 5 });
});

describe("AC27 — a provisioned household user reads and writes every row", () => {
  it("covers all eight household tables of §6", () => {
    expect([...HOUSEHOLD_TABLES].sort()).toEqual([
      "accounts",
      "balances",
      "bank_connections",
      "categories",
      "merchant_categories",
      "raw_payloads",
      "sync_runs",
      "transactions",
    ]);
  });

  for (const table of HOUSEHOLD_TABLES) {
    it(`lets a provisioned user read, insert, update and delete in ${table}`, async () => {
      await inRolledBackTransaction(sql, async (tx) => {
        const household = await seedHousehold(tx);
        const seeded = seededRow(table, household);

        await become(tx, "authenticated", household.memberId);

        const read = await attempt(tx, (sp) => sp`select * from public.${sp(table)}`);
        expect(read.refused, `a provisioned user must be able to read ${table}`).toBe(false);
        expect(read.rowCount, `a provisioned user must see the row in ${table}`).toBeGreaterThan(0);

        let insertedId = "";
        const insert = await attempt(tx, async (sp) => {
          if (table === "transactions") {
            // The later imported-data rule narrows member CRUD to manual rows.
            const [cash] = await sp`insert into public.transactions(origin,transaction_date_resolved,status,amount_minor,currency,direction,category_id,category_source)
              values('manual','2026-02-03','BOOK',100,'PLN','DBIT',${household.categoryId},'manual') returning id`;
            insertedId = cash!.id;
            seeded.id = insertedId; seeded.column = "merchant_display"; seeded.value = "Invented cash edit";
          } else insertedId = await insertInto(sp, table, household);
          return [];
        });
        expect(insert.refused, `a provisioned user must be able to insert into ${table}`).toBe(false);

        const update = await attempt(
          tx,
          (sp) => sp`
            update public.${sp(table)}
            set ${sp(seeded.column)} = ${seeded.value}
            where id = ${seeded.id}
          `,
        );
        // Deletes the row just inserted, not the seeded one: the seeded row is
        // a parent in the fixture graph and a foreign key, not an access rule,
        // would refuse that delete.
        const remove = await attempt(
          tx,
          (sp) => sp`delete from public.${sp(table)} where id = ${insertedId}`,
        );

        if (APPEND_ONLY.has(table)) {
          // AC5 is the narrower rule and wins for this one table.
          expect(update.refused, `${table} is append-only under AC5`).toBe(true);
          expect(remove.refused, `${table} is append-only under AC5`).toBe(true);
          return;
        }

        expect(update.refused, `a provisioned user must be able to update ${table}`).toBe(false);
        expect(update.rowCount, `the update must reach the row in ${table}`).toBe(1);
        if (NO_MEMBER_DELETE.has(table)) {
          expect(remove.refused, `${table} is never deleted by a member (D13, job 4 AC8)`).toBe(true);
          expect(remove.code).toBe("42501");
          await becomeOwner(tx);
          const survivors = await tx`select id from public.${tx(table)} where id = ${insertedId}`;
          expect(survivors.length, `the row the member tried to delete in ${table} must survive`).toBe(1);
          return;
        }
        expect(remove.refused, `a provisioned user must be able to delete from ${table}`).toBe(false);
        expect(remove.rowCount, `the delete must reach the row in ${table}`).toBe(1);
      });
    });
  }
});

describe("AC27 — a caller who is authenticated but not provisioned gets nothing", () => {
  for (const table of HOUSEHOLD_TABLES) {
    it(`shows an unprovisioned user no row of ${table} and lets them change none`, async () => {
      await inRolledBackTransaction(sql, async (tx) => {
        const household = await seedHousehold(tx);
        const seeded = seededRow(table, household);

        await become(tx, "authenticated", household.outsiderId);

        const read = await attempt(tx, (sp) => sp`select * from public.${sp(table)}`);
        expect(read.refused, `reading ${table} must not error, it must return nothing`).toBe(false);
        expect(read.rowCount, `an unprovisioned user must see no row of ${table}`).toBe(0);

        const insert = await attempt(tx, async (sp) => {
          await insertInto(sp, table, household);
          return [];
        });
        expect(insert.refused, `an unprovisioned user must not be able to insert into ${table}`).toBe(
          true,
        );
        expect(insert.code).toBe("42501");

        const update = await attempt(
          tx,
          (sp) => sp`
            update public.${sp(table)}
            set ${sp(seeded.column)} = ${seeded.value}
            where id = ${seeded.id}
          `,
        );
        expect(update.rowCount, `an unprovisioned user must change no row of ${table}`).toBe(0);

        const remove = await attempt(
          tx,
          (sp) => sp`delete from public.${sp(table)} where id = ${seeded.id}`,
        );
        expect(remove.rowCount, `an unprovisioned user must delete no row of ${table}`).toBe(0);

        // And the row is still exactly as it was.
        await becomeOwner(tx);
        const survivors = await tx`select id from public.${tx(table)} where id = ${seeded.id}`;
        expect(survivors.length, `the row in ${table} must survive untouched`).toBe(1);
      });
    });
  }
});

describe("AC27 — anon gets nothing anywhere", () => {
  for (const table of HOUSEHOLD_TABLES) {
    it(`refuses anon every statement against ${table}`, async () => {
      await inRolledBackTransaction(sql, async (tx) => {
        const household = await seedHousehold(tx);
        const seeded = seededRow(table, household);

        await become(tx, "anon", null);

        const read = await attempt(tx, (sp) => sp`select * from public.${sp(table)}`);
        expect(read.refused, `anon must be refused a read of ${table}`).toBe(true);
        expect(read.code).toBe("42501");

        const insert = await attempt(tx, async (sp) => {
          await insertInto(sp, table, household);
          return [];
        });
        expect(insert.refused, `anon must be refused an insert into ${table}`).toBe(true);

        const update = await attempt(
          tx,
          (sp) => sp`
            update public.${sp(table)}
            set ${sp(seeded.column)} = ${seeded.value}
            where id = ${seeded.id}
          `,
        );
        expect(update.refused, `anon must be refused an update of ${table}`).toBe(true);

        const remove = await attempt(
          tx,
          (sp) => sp`delete from public.${sp(table)} where id = ${seeded.id}`,
        );
        expect(remove.refused, `anon must be refused a delete from ${table}`).toBe(true);
      });
    });
  }
});

describe("AC27 — provisioning is not self-service", () => {
  it("lets no application role add itself to household_members", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const outsiderId = await createUser(tx, "outsider");

      for (const role of APP_ROLES) {
        await become(tx, role, role === "anon" ? null : outsiderId);

        const insert = await attempt(
          tx,
          (sp) => sp`insert into public.household_members (user_id) values (${outsiderId})`,
        );
        expect(insert.refused, `${role} must not be able to provision itself`).toBe(true);

        await becomeOwner(tx);
        const members = await tx`select user_id from public.household_members where user_id = ${outsiderId}`;
        expect(members.length, `${role} must not have become a member`).toBe(0);
      }
    });
  });

  it("lets no application role remove or repoint an existing membership", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const memberId = await createUser(tx, "provisioned");
      const outsiderId = await createUser(tx, "outsider");
      await provision(tx, memberId);

      for (const role of APP_ROLES) {
        await become(tx, role, role === "anon" ? null : outsiderId);

        const update = await attempt(
          tx,
          (sp) => sp`update public.household_members set user_id = ${outsiderId}`,
        );
        expect(update.refused, `${role} must not be able to repoint a membership`).toBe(true);

        const remove = await attempt(tx, (sp) => sp`delete from public.household_members`);
        expect(remove.refused, `${role} must not be able to remove a membership`).toBe(true);

        await becomeOwner(tx);
        const members = await tx`select user_id from public.household_members`;
        expect(members.map((m) => m["user_id"])).toEqual([memberId]);
      }
    });
  });

  it("shows a provisioned user only their own membership row", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const memberId = await createUser(tx, "provisioned");
      const otherMemberId = await createUser(tx, "provisioned");
      await provision(tx, memberId);
      await provision(tx, otherMemberId);

      await become(tx, "authenticated", memberId);
      const visible = await tx`select user_id from public.household_members`;
      expect(visible.map((m) => m["user_id"])).toEqual([memberId]);
    });
  });

  it("takes access away the moment the membership row goes", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const household = await seedHousehold(tx);

      await become(tx, "authenticated", household.memberId);
      const before = await tx`select id from public.transactions`;
      expect(before.length, "a provisioned user starts with access").toBe(1);

      await becomeOwner(tx);
      await tx`delete from public.household_members where user_id = ${household.memberId}`;

      await become(tx, "authenticated", household.memberId);
      const after = await tx`select id from public.transactions`;
      expect(after.length, "access must go with the membership row").toBe(0);

      const stillMember = await tx`select public.is_household_member() as is_member`;
      expect(stillMember[0]?.["is_member"]).toBe(false);
    });
  });
});

describe("AC27 — the membership predicate itself", () => {
  it("is security definer with a locked search_path and is executable by authenticated only", async () => {
    const [fn] = await sql<
      { prosecdef: boolean; proconfig: string[] | null; anon_exec: boolean; auth_exec: boolean; service_exec: boolean }[]
    >`
      select
        p.prosecdef,
        p.proconfig,
        has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
        has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
        has_function_privilege('service_role', p.oid, 'EXECUTE') as service_exec
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'is_household_member'
    `;

    expect(fn, "public.is_household_member() must exist").toBeDefined();
    expect(fn?.prosecdef, "a definer function is needed to read an RLS-protected table").toBe(true);
    expect(fn?.proconfig, "search_path must be locked on a definer function").toEqual(
      expect.arrayContaining(['search_path=""']),
    );
    expect(fn?.auth_exec, "the policies call it as authenticated").toBe(true);
    expect(fn?.anon_exec, "anon must not be able to call it").toBe(false);
  });

  it("returns false for an authenticated caller with no membership row and true for one with", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const memberId = await createUser(tx, "provisioned");
      const outsiderId = await createUser(tx, "outsider");
      await provision(tx, memberId);

      await become(tx, "authenticated", outsiderId);
      const outsider = await tx`select public.is_household_member() as is_member`;
      expect(outsider[0]?.["is_member"]).toBe(false);

      await becomeOwner(tx);
      await become(tx, "authenticated", memberId);
      const member = await tx`select public.is_household_member() as is_member`;
      expect(member[0]?.["is_member"]).toBe(true);
    });
  });

  it("refuses anon the predicate outright", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      await become(tx, "anon", null);
      const outcome = await attempt(tx, (sp) => sp`select public.is_household_member() as is_member`);
      expect(outcome.refused, "anon must not be able to call the predicate").toBe(true);
      expect(outcome.code).toBe("42501");
    });
  });

  it("gives no application role a route into another role's privileges", async () => {
    const [membership] = await sql<
      { auth_in_service: boolean; auth_in_postgres: boolean; anon_in_auth: boolean; service_in_postgres: boolean }[]
    >`
      select
        pg_has_role('authenticated', 'service_role', 'USAGE') as auth_in_service,
        pg_has_role('authenticated', 'postgres', 'USAGE') as auth_in_postgres,
        pg_has_role('anon', 'authenticated', 'USAGE') as anon_in_auth,
        pg_has_role('service_role', 'postgres', 'USAGE') as service_in_postgres
    `;

    expect(membership).toEqual({
      auth_in_service: false,
      auth_in_postgres: false,
      anon_in_auth: false,
      service_in_postgres: false,
    });
  });

  it("leaves no public function executable by anon and only explicitly guarded authenticated definers", async () => {
    const views = await sql<{ viewname: string }[]>`
      select viewname from pg_views where schemaname = 'public'
    `;
    expect(views.map((v) => v.viewname)).toEqual([]);

    const functions = await sql<
      { signature: string; prosecdef: boolean; anon_exec: boolean; auth_exec: boolean }[]
    >`
      select
        p.oid::regprocedure::text as signature,
        p.prosecdef,
        has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
        has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'
      order by signature
    `;

    expect(
      functions.filter((fn) => fn.anon_exec).map((fn) => fn.signature),
      "anon must not be able to execute any function exposed through public",
    ).toEqual([]);

    expect(
      functions.filter((fn) => fn.prosecdef && fn.auth_exec).map((fn) => fn.signature),
      "only the membership predicate and the explicitly guarded comment/editor saves are allowed",
    ).toEqual(["is_household_member()", "save_czesci(uuid,jsonb)", "save_part_comment(uuid,uuid,text,timestamp with time zone)"]);

    // The predicate itself implements membership and cannot recursively call itself.
    // Every allowlisted writer must check membership as its FIRST executable statement.
    for (const signature of ['public.save_czesci(uuid,jsonb)', 'public.save_part_comment(uuid,uuid,text,timestamptz)']) {
      const [writer] = await sql<{ body: string }[]>`
        select prosrc as body from pg_proc where oid=${signature}::regprocedure
      `;
      const executable = writer!.body.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
      expect(executable.slice(executable.search(/\bbegin\b/i))).toMatch(/^begin\s+if\s+not\s+public\.is_household_member\(\)\s+then/i);
    }
    await inRolledBackTransaction(sql, async tx => {
      const outsider = await createUser(tx, 'definer-outsider');
      const member = await createUser(tx, 'definer-aal1');
      await provision(tx, member);
      for (const [id, aal] of [[outsider, 'aal2'], [member, 'aal1']] as const) {
        await become(tx, 'authenticated', id, aal);
        // Both must refuse membership before inspecting this nonexistent transaction.
        expect((await attempt(tx, sp => sp`select public.save_czesci(${crypto.randomUUID()}, '{}'::jsonb)`)).code).toBe('42501');
        expect((await attempt(tx, sp => sp`select public.save_part_comment(${crypto.randomUUID()}, null, 'Refused')`)).code).toBe('42501');
      }
    });
  });

  it("has row level security on every household table and on household_members", async () => {
    const tables = await sql<{ relname: string; relrowsecurity: boolean }[]>`
      select c.relname, c.relrowsecurity
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r'
      order by c.relname
    `;

    const without = tables.filter((t) => !t.relrowsecurity).map((t) => t.relname);
    expect(without, "every table in public must have RLS enabled").toEqual([]);
  });
});

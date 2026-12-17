/**
 * Step 1.3 — AC15 and D1.3-A through D1.3-H, derived from the verification
 * brief rather than from the migration body.
 *
 * All ordinary fixtures and every DDL privilege probe run in transactions
 * that are deliberately rolled back. The concurrency test necessarily uses
 * two committed transactions; it creates uniquely named invented data and
 * removes it in a finally block.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

import postgres from "postgres";
import type { Row, Sql, TransactionSql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  attempt,
  become,
  becomeOwner,
  connect,
  inRolledBackTransaction,
  seedHousehold,
} from "../rls/support.ts";

let sql: Sql;

const T = "2032-06-15T12:00:00.000Z";

interface ClaimRow extends Row {
  allowed: boolean;
  used: number;
  next_allowed_at: Date | string | null;
}

beforeAll(async () => {
  sql = await connect();
}, 30_000);

afterAll(async () => {
  if (sql) await sql.end({ timeout: 5 });
});

function iso(value: Date | string | null): string | null {
  return value === null ? null : new Date(value).toISOString();
}

async function insertConnection(
  db: Sql | TransactionSql,
  status: "active" | "expired" | "rejected" = "active",
): Promise<string> {
  const session = `budget-verifier-${crypto.randomUUID()}`;
  const [row] = await db<{ id: string }[]>`
    insert into public.bank_connections
      (institution_name, eb_session_id, consent_valid_until, status)
    values ('Bank Testowy Budzetu', ${session}, '2035-01-01T00:00:00Z', ${status})
    returning id
  `;
  if (!row) throw new Error("connection fixture was not inserted");
  return row.id;
}

async function insertAccesses(
  db: Sql | TransactionSql,
  connectionId: string,
  instants: readonly string[],
): Promise<void> {
  for (const instant of instants) {
    await db`
      insert into public.connection_accesses (connection_id, accessed_at)
      values (${connectionId}, ${instant})
    `;
  }
}

async function claim(
  db: Sql | TransactionSql,
  connectionId: string,
  instant?: string,
): Promise<ClaimRow> {
  const rows = instant
    ? await db<ClaimRow[]>`select * from public.claim_connection_access(${connectionId}, ${instant})`
    : await db<ClaimRow[]>`select * from public.claim_connection_access(${connectionId})`;
  const row = rows[0];
  if (!row) throw new Error("claim returned no result row");
  return row;
}

async function accessCount(db: Sql | TransactionSql, connectionId: string): Promise<number> {
  const [row] = await db<{ count: number }[]>`
    select count(*)::int as count from public.connection_accesses
    where connection_id = ${connectionId}
  `;
  if (!row) throw new Error("access count returned no row");
  return row.count;
}

function filesBelow(root: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(root)) {
    const path = `${root}/${entry}`;
    if (statSync(path).isDirectory()) files.push(...filesBelow(path));
    else files.push(path);
  }
  return files;
}

describe("D1.3-A — connection_accesses is a per-connection timestamp ledger", () => {
  it("has the required columns and a foreign key to bank_connections", async () => {
    const columns = await sql<
      { column_name: string; data_type: string; is_nullable: string }[]
    >`
      select column_name, data_type, is_nullable
      from information_schema.columns
      where table_schema = 'public' and table_name = 'connection_accesses'
      order by ordinal_position
    `;

    expect(columns).toEqual([
      { column_name: "id", data_type: "uuid", is_nullable: "NO" },
      { column_name: "connection_id", data_type: "uuid", is_nullable: "NO" },
      { column_name: "accessed_at", data_type: "timestamp with time zone", is_nullable: "NO" },
    ]);

    const foreignKeys = await sql<{ target: string }[]>`
      select confrelid::regclass::text as target
      from pg_constraint
      where conrelid = 'public.connection_accesses'::regclass and contype = 'f'
    `;
    expect(foreignKeys.map((key) => key.target)).toEqual(["bank_connections"]);
  });
});

describe("AC15 clause 2 and D1.3-B — a claim records its timestamp immediately", () => {
  it("leaves exactly one timestamped row without a confirmation call", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const connectionId = await insertConnection(tx);
      const beforeRuns = await tx`select id from public.sync_runs`;

      const result = await claim(tx, connectionId, T);
      const rows = await tx<{ connection_id: string; accessed_at: Date | string }[]>`
        select connection_id, accessed_at
        from public.connection_accesses
        where connection_id = ${connectionId}
      `;
      const afterRuns = await tx`select id from public.sync_runs`;

      expect(result.allowed).toBe(true);
      expect(result.used).toBe(1);
      expect(result.next_allowed_at).toBeNull();
      expect(rows).toHaveLength(1);
      expect(rows[0]?.connection_id).toBe(connectionId);
      expect(iso(rows[0]?.accessed_at ?? null)).toBe(T);
      expect(afterRuns).toEqual(beforeRuns);
    });
  });
});

describe("AC15 clause 3, D1.3-C and D1.3-E — rolling-window refusal", () => {
  it("refuses the fifth access, reports the budget release time, and inserts nothing", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const connectionId = await insertConnection(tx);
      await insertAccesses(tx, connectionId, [
        "2032-06-14T13:00:00.000Z",
        "2032-06-14T18:00:00.000Z",
        "2032-06-15T02:00:00.000Z",
        "2032-06-15T11:00:00.000Z",
      ]);

      const result = await claim(tx, connectionId, T);
      const count = await accessCount(tx, connectionId);

      expect(result.allowed).toBe(false);
      expect(result.used).toBe(4);
      expect(iso(result.next_allowed_at)).toBe("2032-06-15T13:00:00.000Z");
      expect(count).toBe(4);
    });
  });

  it("allows four accesses exactly 24 hours old but refuses four one millisecond inside", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const atEdge = await insertConnection(tx);
      const inside = await insertConnection(tx);
      await insertAccesses(tx, atEdge, Array(4).fill("2032-06-14T12:00:00.000Z"));
      await insertAccesses(tx, inside, Array(4).fill("2032-06-14T12:00:00.001Z"));

      const edgeResult = await claim(tx, atEdge, T);
      const insideResult = await claim(tx, inside, T);

      expect(edgeResult).toMatchObject({ allowed: true, used: 1, next_allowed_at: null });
      expect(insideResult.allowed).toBe(false);
      expect(insideResult.used).toBe(4);
      expect(iso(insideResult.next_allowed_at)).toBe("2032-06-15T12:00:00.001Z");
    });
  });

  it("counts per connection rather than globally", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const exhausted = await insertConnection(tx);
      const fresh = await insertConnection(tx);
      await insertAccesses(tx, exhausted, Array(4).fill("2032-06-15T11:00:00.000Z"));

      const result = await claim(tx, fresh, T);

      expect(result).toMatchObject({ allowed: true, used: 1, next_allowed_at: null });
    });
  });

  it("ignores old rows rather than resurrecting them", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const connectionId = await insertConnection(tx);
      await insertAccesses(tx, connectionId, [
        ...Array(4).fill("2032-06-14T06:00:00.000Z"),
        "2032-06-15T11:00:00.000Z",
      ]);

      const result = await claim(tx, connectionId, T);

      expect(result).toMatchObject({ allowed: true, used: 2, next_allowed_at: null });
    });
  });

  it("keeps refusing the fifth, sixth and twentieth attempts without growing the ledger", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const connectionId = await insertConnection(tx);
      await insertAccesses(tx, connectionId, Array(4).fill("2032-06-15T11:00:00.000Z"));

      const attempts: ClaimRow[] = [];
      for (let attemptNumber = 5; attemptNumber <= 20; attemptNumber += 1) {
        attempts.push(await claim(tx, connectionId, T));
      }
      const count = await accessCount(tx, connectionId);

      expect(attempts.every((result) => !result.allowed && result.used === 4)).toBe(true);
      expect(count).toBe(4);
    });
  });

  it("reports the actual count if owner-written ledger data already exceeds four", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const connectionId = await insertConnection(tx);
      await insertAccesses(tx, connectionId, Array(6).fill("2032-06-15T11:00:00.000Z"));

      const result = await claim(tx, connectionId, T);

      expect(result.allowed).toBe(false);
      expect(result.used).toBe(6);
    });
  });
});

describe("D1.3-D — one atomic SQL gate", () => {
  it("allows exactly one of two concurrent claims when three accesses are already used", async () => {
    const admin = postgres("postgresql://postgres:postgres@127.0.0.1:54322/postgres", {
      max: 1,
      prepare: false,
    });
    const callerA = postgres("postgresql://postgres:postgres@127.0.0.1:54322/postgres", {
      max: 1,
      prepare: false,
    });
    const callerB = postgres("postgresql://postgres:postgres@127.0.0.1:54322/postgres", {
      max: 1,
      prepare: false,
    });
    let connectionId: string | undefined;
    let aOpen = false;

    try {
      connectionId = await insertConnection(admin);
      await insertAccesses(admin, connectionId, Array(3).fill("2032-06-15T11:00:00.000Z"));

      await callerA.unsafe("begin");
      aOpen = true;
      const resultA = await claim(callerA, connectionId, T);

      let bSettled = false;
      const resultBPromise = claim(callerB, connectionId, T).then((result) => {
        bSettled = true;
        return result;
      });
      await new Promise((resolve) => setTimeout(resolve, 200));
      const settledBeforeACommitted = bSettled;

      await callerA.unsafe("commit");
      aOpen = false;
      const resultB = await resultBPromise;
      const count = await accessCount(admin, connectionId);

      expect(settledBeforeACommitted, "the second claim must wait for the first transaction").toBe(
        false,
      );
      expect([resultA.allowed, resultB.allowed]).toEqual([true, false]);
      expect(count).toBe(4);
    } finally {
      if (aOpen) await callerA.unsafe("rollback").catch(() => {});
      if (connectionId) {
        await admin`delete from public.connection_accesses where connection_id = ${connectionId}`;
        await admin`delete from public.bank_connections where id = ${connectionId}`;
      }
      await Promise.all([
        admin.end({ timeout: 5 }),
        callerA.end({ timeout: 5 }),
        callerB.end({ timeout: 5 }),
      ]);
    }
  }, 10_000);

  it("raises for an unknown connection rather than returning a budget answer", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const outcome = await attempt(tx, (sp) =>
        sp`select * from public.claim_connection_access(${crypto.randomUUID()}, ${T})`,
      );

      expect(outcome.refused).toBe(true);
      expect(outcome.code).toBe("P0001");
      expect(outcome.message).toContain("unknown connection_id");
    });
  });

  it("is a definer function with a locked search path, a default clock, and schema-qualified tables", async () => {
    const [fn] = await sql<
      {
        owner: string;
        prosecdef: boolean;
        proconfig: string[] | null;
        arguments: string;
        definition: string;
      }[]
    >`
      select
        pg_get_userbyid(p.proowner) as owner,
        p.prosecdef,
        p.proconfig,
        pg_get_function_arguments(p.oid) as arguments,
        pg_get_functiondef(p.oid) as definition
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'claim_connection_access'
    `;

    expect(fn).toBeDefined();
    expect(fn?.owner).toBe("postgres");
    expect(fn?.prosecdef).toBe(true);
    expect(fn?.proconfig).toEqual(expect.arrayContaining(['search_path=""']));
    expect(fn?.arguments).toContain("p_now timestamp with time zone DEFAULT now()");
    const definition = fn?.definition.toLowerCase() ?? "";
    expect(definition).toContain("from public.bank_connections");
    expect(definition).toContain("from public.connection_accesses");
    expect(definition).toContain("insert into public.connection_accesses");
  });

  it("does not copy the numeric/window rule into TypeScript or pass the test clock", () => {
    const repository = fileURLToPath(new URL("../../", import.meta.url));
    const roots = ["src", "scripts", "supabase/functions"]
      .map((path) => `${repository}${path}`)
      .filter((path) => statSync(path).isDirectory());
    const productionTypeScript = roots
      .flatMap(filesBelow)
      .filter((path) => path.endsWith(".ts"))
      .map((path) => ({ path, source: readFileSync(path, "utf8") }));

    const duplicatedRules = productionTypeScript.filter(({ source }) => {
      const executable = source
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\/\/.*$/gm, "");
      const comparesAccessCount =
        /(?:access(?:es|Count|_count)|used)\s*(?:>=|>)\s*4/.test(executable) ||
        /(?:access(?:es|Count|_count)|used)\s*(?:<|<=)\s*4/.test(executable);
      const computesDayWindow = /86_?400_?000|24\s*\*\s*60\s*\*\s*60/.test(executable);
      const mentionsAccessBudget =
        /claim_connection_access|connection_accesses|accessCount|access_count/.test(executable);
      return comparesAccessCount || (mentionsAccessBudget && computesDayWindow) || /\bp_now\b/.test(executable);
    });

    expect(duplicatedRules).toEqual([]);
  });
});

describe("D1.3-F — bootstrap is outside the unattended-access budget", () => {
  it("neither calls the gate nor writes the ledger", () => {
    const bootstrapRoot = fileURLToPath(
      new URL("../../scripts/bootstrap-connection/", import.meta.url),
    );
    const source = filesBelow(bootstrapRoot)
      .filter((path) => path.endsWith(".ts"))
      .map((path) => readFileSync(path, "utf8"))
      .join("\n");

    expect(source).not.toContain("claim_connection_access");
    expect(source).not.toContain("connection_accesses");
  });
});

describe("D1.3-G — append-only privileges and membership-gated reads", () => {
  it("lets a member and service role select, hides rows from an outsider, and gives anon nothing", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const household = await seedHousehold(tx);
      await tx`
        insert into public.connection_accesses (connection_id, accessed_at)
        values (${household.connectionId}, ${T})
      `;

      await become(tx, "authenticated", household.memberId);
      const memberRead = await attempt(
        tx,
        (sp) => sp`
          select * from public.connection_accesses
          where connection_id = ${household.connectionId}
        `,
      );
      expect(memberRead.refused).toBe(false);
      expect(memberRead.rowCount).toBe(1);

      await becomeOwner(tx);
      await become(tx, "authenticated", household.outsiderId);
      const outsiderRead = await attempt(
        tx,
        (sp) => sp`
          select * from public.connection_accesses
          where connection_id = ${household.connectionId}
        `,
      );
      expect(outsiderRead.refused).toBe(false);
      expect(outsiderRead.rowCount).toBe(0);

      await becomeOwner(tx);
      await become(tx, "service_role", household.memberId);
      const serviceRead = await attempt(
        tx,
        (sp) => sp`
          select * from public.connection_accesses
          where connection_id = ${household.connectionId}
        `,
      );
      expect(serviceRead.refused).toBe(false);
      expect(serviceRead.rowCount).toBe(1);

      await becomeOwner(tx);
      await become(tx, "anon", null);
      const anonRead = await attempt(
        tx,
        (sp) => sp`
          select * from public.connection_accesses
          where connection_id = ${household.connectionId}
        `,
      );
      expect(anonRead.refused).toBe(true);
      expect(anonRead.code).toBe("42501");
    });
  });

  for (const role of ["authenticated", "service_role", "anon"] as const) {
    it(`refuses direct insert, update and delete by ${role}`, async () => {
      await inRolledBackTransaction(sql, async (tx) => {
        const household = await seedHousehold(tx);
        const [access] = await tx<{ id: string }[]>`
          insert into public.connection_accesses (connection_id, accessed_at)
          values (${household.connectionId}, ${T})
          returning id
        `;
        if (!access) throw new Error("access fixture was not inserted");

        await become(
          tx,
          role,
          role === "anon" ? null : role === "authenticated" ? household.memberId : null,
        );
        const insert = await attempt(
          tx,
          (sp) => sp`
            insert into public.connection_accesses (connection_id, accessed_at)
            values (${household.connectionId}, ${T})
          `,
        );
        const update = await attempt(
          tx,
          (sp) => sp`
            update public.connection_accesses
            set accessed_at = '2032-06-15T12:00:01Z'
            where id = ${access.id}
          `,
        );
        const remove = await attempt(
          tx,
          (sp) => sp`delete from public.connection_accesses where id = ${access.id}`,
        );

        expect(insert.refused).toBe(true);
        expect(update.refused).toBe(true);
        expect(remove.refused).toBe(true);

        await becomeOwner(tx);
        const survivors = await tx`
          select id, accessed_at from public.connection_accesses where id = ${access.id}
        `;
        expect(survivors).toHaveLength(1);
        expect(iso((survivors[0]?.["accessed_at"] as Date | string | null) ?? null)).toBe(T);
      });
    });
  }

  it("allows service_role to execute the gate but refuses authenticated and anon", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const household = await seedHousehold(tx);

      await become(tx, "authenticated", household.memberId);
      const authenticated = await attempt(
        tx,
        (sp) => sp`select * from public.claim_connection_access(${household.connectionId}, ${T})`,
      );
      expect(authenticated.refused).toBe(true);
      expect(authenticated.code).toBe("42501");

      await becomeOwner(tx);
      await become(tx, "anon", null);
      const anon = await attempt(
        tx,
        (sp) => sp`select * from public.claim_connection_access(${household.connectionId}, ${T})`,
      );
      expect(anon.refused).toBe(true);
      expect(anon.code).toBe("42501");

      await becomeOwner(tx);
      await become(tx, "service_role", null);
      const service = await claim(tx, household.connectionId, T);
      expect(service).toMatchObject({ allowed: true, used: 1, next_allowed_at: null });

      await becomeOwner(tx);
      const rows = await tx`
        select id from public.connection_accesses where connection_id = ${household.connectionId}
      `;
      expect(rows).toHaveLength(1);
    });
  });

  it("has RLS and exactly one membership-gated SELECT policy", async () => {
    const [table] = await sql<{ relrowsecurity: boolean }[]>`
      select relrowsecurity
      from pg_class
      where oid = 'public.connection_accesses'::regclass
    `;
    const policies = await sql<{ cmd: string; roles: string[]; qual: string | null }[]>`
      select cmd, roles, qual
      from pg_policies
      where schemaname = 'public' and tablename = 'connection_accesses'
    `;

    expect(table?.relrowsecurity).toBe(true);
    expect(policies).toHaveLength(1);
    expect(policies[0]?.cmd).toBe("SELECT");
    expect(policies[0]?.roles).toEqual(["authenticated"]);
    expect(policies[0]?.qual).toContain("is_household_member()");
  });
});

describe("D1.3-H — future public tables are closed to anon by default", () => {
  it("creates a positive no-anon probe and proves it detects the former default", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const safeTable = `budget_safe_${crypto.randomUUID().replaceAll("-", "")}`;
      const exposedTable = `budget_exposed_${crypto.randomUUID().replaceAll("-", "")}`;

      await tx.unsafe(`create table public.${safeTable} (id integer)`);
      const safeGrants = await tx<{ grantee: string; privilege_type: string }[]>`
        select grantee, privilege_type
        from information_schema.role_table_grants
        where table_schema = 'public' and table_name = ${safeTable}
        order by grantee, privilege_type
      `;
      expect(safeGrants.filter((grant) => grant.grantee === "anon")).toEqual([]);
      // authenticated and service_role are not asserted here: LI-2
      // (20260922132000_future_public_table_defaults.sql) deliberately
      // revoked their table defaults too, so they now get none. Owner
      // postgres is untouched by either revoke and keeps all 7.
      expect(safeGrants.filter((grant) => grant.grantee === "postgres")).toHaveLength(7);

      // Reconstruct Supabase's former default inside this rollback-only probe.
      // The same no-anon assertion would now fail: the predicate is sensitive,
      // rather than merely returning the expected answer for the fixed schema.
      await tx.unsafe(
        "alter default privileges for role postgres in schema public grant all on tables to anon",
      );
      await tx.unsafe(`create table public.${exposedTable} (id integer)`);
      const exposedAnonGrants = await tx<{ privilege_type: string }[]>`
        select privilege_type
        from information_schema.role_table_grants
        where table_schema = 'public' and table_name = ${exposedTable} and grantee = 'anon'
      `;
      expect(exposedAnonGrants).toHaveLength(7);
      expect(exposedAnonGrants, "the safe-table assertion must reject the old default").not.toEqual(
        [],
      );
    });
  });

  it("confirms migrations and all public tables are owned by postgres", async () => {
    const owners = await sql<{ owner: string }[]>`
      select distinct pg_get_userbyid(c.relowner) as owner
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r'
    `;
    expect(owners.map((row) => row.owner)).toEqual(["postgres"]);
  });
});

describe("deliberate non-scope", () => {
  it("does not turn connection status into an access-budget rule", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const expired = await insertConnection(tx, "expired");
      const rejected = await insertConnection(tx, "rejected");

      expect(await claim(tx, expired, T)).toMatchObject({ allowed: true, used: 1 });
      expect(await claim(tx, rejected, T)).toMatchObject({ allowed: true, used: 1 });
    });
  });
});

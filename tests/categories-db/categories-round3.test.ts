/**
 * Job 4 step 1.1, verification round 3 (.ai/review/job4-1.1-categories-db.md, "Round 3").
 *
 * Written from the round-3 brief's own words for the three rules /cto added after round 2:
 *   G1  "revoke delete on public.categories from service_role"
 *   G2  "a stored name equals itself with every edge whitespace removed … Every route; the btrim
 *        index and the RPC trim can no longer disagree"
 *   G3  "a member (current_user = 'authenticated') cannot create a category with
 *        is_own_transfer = true; postgres (the import) can"
 * and from AC2 ("equal … after trimming and ignoring case", "by any route") and AC8/S3.
 *
 * Every test runs in a transaction that is always rolled back (tests/rls/support.ts). Every
 * fixture is invented.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";

import {
  attempt,
  become,
  becomeOwner,
  connect,
  inRolledBackTransaction,
  seedHousehold,
} from "../rls/support.ts";

let sql: Sql;
beforeAll(async () => { sql = await connect(); }, 30_000);
afterAll(async () => { if (sql) await sql.end({ timeout: 5 }); });

type Cat = { id: string; name: string; active: boolean; is_own_transfer: boolean; color_group: string };

const u = () => crypto.randomUUID().slice(0, 8);
const NBSP = " ";

async function cat(
  tx: TransactionSql, name: string, opts: { active?: boolean; own?: boolean } = {},
): Promise<string> {
  const [row] = await tx<{ id: string }[]>`
    insert into public.categories (name, active, is_own_transfer)
    values (${name}, ${opts.active ?? true}, ${opts.own ?? false}) returning id`;
  return row!.id;
}

async function category(tx: TransactionSql, id: string): Promise<Cat | undefined> {
  const [row] = await tx<Cat[]>`select id, name, active, is_own_transfer, color_group from public.categories where id = ${id}`;
  return row;
}

async function world(tx: TransactionSql) {
  const [row] = await tx<{ c: unknown; p: unknown; t: unknown; l: unknown }[]>`
    select
      (select coalesce(jsonb_agg(to_jsonb(c) order by c.id), '[]') from public.categories c) as c,
      (select coalesce(jsonb_agg(to_jsonb(p) order by p.id), '[]') from public.merchant_categories p) as p,
      (select coalesce(jsonb_agg(to_jsonb(t) order by t.id), '[]') from public.transactions t) as t,
      (select count(*)::int from public.activity_log) as l`;
  return row!;
}

const add = (tx: TransactionSql, name: string | null, group = "neutral") =>
  attempt(tx, (sp) => sp`select public.add_category(${name}, ${group}) as id`);
const rename = (tx: TransactionSql, id: string, name: string | null) =>
  attempt(tx, (sp) => sp`select public.rename_category(${id}, ${name})`);

type Who = "member" | "service_role" | "postgres";
async function as(tx: TransactionSql, who: Who, memberId: string): Promise<void> {
  if (who === "member") await become(tx, "authenticated", memberId);
  else if (who === "service_role") await become(tx, "service_role", null);
  else await becomeOwner(tx);
}
const WHO: Who[] = ["member", "service_role", "postgres"];

// ---------------------------------------------------------------------------
// G1 — service_role cannot delete a category
// ---------------------------------------------------------------------------

describe("G1 — nothing but postgres deletes a category", () => {
  it("catalogue: service_role, authenticated and anon hold neither DELETE nor TRUNCATE on categories; postgres keeps DELETE", async () => {
    const rows = await sql<{ role: string; del: boolean; trunc: boolean }[]>`
      select r as role,
             has_table_privilege(r, 'public.categories', 'DELETE') as del,
             has_table_privilege(r, 'public.categories', 'TRUNCATE') as trunc
        from unnest(array['service_role', 'authenticated', 'anon', 'postgres']) as r`;
    const by = Object.fromEntries(rows.map((row) => [row.role, row]));
    for (const role of ["service_role", "authenticated", "anon"]) {
      expect(by[role]!.del, `${role} DELETE`).toBe(false);
      expect(by[role]!.trunc, `${role} TRUNCATE`).toBe(false);
    }
    expect(by.postgres!.del, "postgres keeps delete (the brief)").toBe(true);
  });

  for (const [label, own] of [["an unreferenced ordinary category", false], ["an unreferenced own-transfer category", true]] as const) {
    it(`service_role DELETE of ${label} is refused loudly (42501) and changes nothing`, async () => {
      await inRolledBackTransaction(sql, async (tx) => {
        await seedHousehold(tx);
        const id = await cat(tx, `Usuwana R3 ${u()}`, { own });
        const before = await world(tx);
        await become(tx, "service_role", null);
        const r = await attempt(tx, (sp) => sp`delete from public.categories where id = ${id} returning id`);
        await becomeOwner(tx);
        expect(r.refused, `service_role deleted ${label}`).toBe(true);
        expect(r.code).toBe("42501");
        expect(await category(tx, id)).toBeDefined();
        expect(await world(tx)).toEqual(before);
      });
    });
  }

  it("service_role TRUNCATE and a whole-table DELETE are refused", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      await seedHousehold(tx);
      await cat(tx, `Usuwana R3 ${u()}`);
      const before = await world(tx);
      await become(tx, "service_role", null);
      const del = await attempt(tx, (sp) => sp`delete from public.categories returning id`);
      const trunc = await attempt(tx, (sp) => sp`truncate public.categories cascade`);
      await becomeOwner(tx);
      expect(del.refused).toBe(true);
      expect(del.code).toBe("42501");
      expect(trunc.refused).toBe(true);
      expect(trunc.code).toBe("42501");
      expect(await world(tx)).toEqual(before);
    });
  });

  it("service_role still reads, inserts and updates categories (only DELETE was taken away)", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      await seedHousehold(tx);
      const id = await cat(tx, `Zwykła R3 ${u()}`);
      await become(tx, "service_role", null);
      const sel = await attempt(tx, (sp) => sp`select id from public.categories where id = ${id}`);
      const ins = await attempt(tx, (sp) => sp`insert into public.categories (name) values (${`Nowa SR R3 ${u()}`}) returning id`);
      const upd = await attempt(tx, (sp) => sp`update public.categories set color_group = 'auto' where id = ${id} returning id`);
      await becomeOwner(tx);
      expect(sel.rowCount).toBe(1);
      expect(ins.refused, ins.message ?? "").toBe(false);
      expect(upd.refused, upd.message ?? "").toBe(false);
      expect(upd.rowCount).toBe(1);
    });
  });
});

// ---------------------------------------------------------------------------
// G2 — no stored name carries edge whitespace, by any route
// ---------------------------------------------------------------------------

const PADS: [string, (s: string) => string][] = [
  ["leading space", (s) => ` ${s}`],
  ["trailing space", (s) => `${s} `],
  ["leading tab", (s) => `\t${s}`],
  ["trailing tab", (s) => `${s}\t`],
  ["leading NBSP", (s) => `${NBSP}${s}`],
  ["trailing NBSP", (s) => `${s}${NBSP}`],
  ["trailing newline", (s) => `${s}\n`],
  ["trailing CRLF", (s) => `${s}\r\n`],
  ["mixed both edges", (s) => ` \t${NBSP}${s}${NBSP}\t `],
  ["trailing em space U+2003", (s) => `${s} `],
  ["trailing ideographic space U+3000", (s) => `${s}　`],
];

describe("G2 — a stored name never carries edge whitespace, whatever the route", () => {
  for (const who of WHO) {
    it(`as ${who}: an INSERT of a padded name is refused by categories_name_trimmed_check, every padding; nothing changes`, async () => {
      await inRolledBackTransaction(sql, async (tx) => {
        const h = await seedHousehold(tx);
        const before = await world(tx);
        await as(tx, who, h.memberId);
        for (const [label, pad] of PADS) {
          // A fresh base name, so no index twin exists: only the padding can refuse it.
          const name = pad(`Wyściełana R3 ${u()}`);
          const r = await attempt(tx, (sp) => sp`insert into public.categories (name) values (${name}) returning id`);
          expect(r.refused, `${who}: ${label} ${JSON.stringify(name)} was stored`).toBe(true);
          expect(r.code, `${who}: ${label}`).toBe("23514");
          expect(r.message, `${who}: ${label}`).toContain("categories_name_trimmed_check");
        }
        await becomeOwner(tx);
        expect(await world(tx)).toEqual(before);
      });
    });

    it(`as ${who}: an UPDATE that pads an existing name is refused, every padding; the name is unchanged`, async () => {
      await inRolledBackTransaction(sql, async (tx) => {
        const h = await seedHousehold(tx);
        const id = await cat(tx, `Czysta R3 ${u()}`);
        const name = (await category(tx, id))!.name;
        const before = await world(tx);
        await as(tx, who, h.memberId);
        for (const [label, pad] of PADS) {
          const r = await attempt(tx, (sp) => sp`update public.categories set name = ${pad(name)} where id = ${id} returning id`);
          expect(r.refused, `${who}: ${label} update was accepted`).toBe(true);
          expect(r.code, `${who}: ${label}`).toBe("23514");
        }
        const concat = await attempt(tx, (sp) => sp`update public.categories set name = name || ' ' where id = ${id} returning id`);
        expect(concat.refused, "name = name || ' '").toBe(true);
        await becomeOwner(tx);
        expect(await world(tx)).toEqual(before);
      });
    });

    it(`as ${who}: a whitespace-only name is refused at the table`, async () => {
      await inRolledBackTransaction(sql, async (tx) => {
        const h = await seedHousehold(tx);
        const before = await world(tx);
        await as(tx, who, h.memberId);
        for (const name of [" ", "   ", "\t", NBSP, `${NBSP}${NBSP}`, "\n", ` \t${NBSP}\n `]) {
          const r = await attempt(tx, (sp) => sp`insert into public.categories (name) values (${name}) returning id`);
          expect(r.refused, `${who}: ${JSON.stringify(name)} was stored`).toBe(true);
          expect(r.code).toBe("23514");
        }
        await becomeOwner(tx);
        expect(await world(tx)).toEqual(before);
      });
    });
  }

  it("a member upsert (on conflict do update) cannot pad a name either", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const id = await cat(tx, `Upsert R3 ${u()}`);
      const name = (await category(tx, id))!.name;
      const before = await world(tx);
      await become(tx, "authenticated", h.memberId);
      const r = await attempt(tx, (sp) => sp`
        insert into public.categories (id, name) values (${id}, ${name})
        on conflict (id) do update set name = ${`${name}${NBSP}`} returning id`);
      await becomeOwner(tx);
      expect(r.refused).toBe(true);
      expect(r.code).toBe("23514");
      expect(await world(tx)).toEqual(before);
    });
  });

  it("whitespace inside a name is still allowed — the rule is about the edges only", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      await become(tx, "authenticated", h.memberId);
      for (const name of [`Dom  i ogród R3 ${u()}`, `Dom\ti ogród R3 ${u()}`, `Dom${NBSP}i ogród R3 ${u()}`]) {
        const direct = await attempt(tx, (sp) => sp`insert into public.categories (name) values (${name}) returning id`);
        expect(direct.refused, `${JSON.stringify(name)}: ${direct.message}`).toBe(false);
      }
      const viaRpc = await add(tx, `${NBSP} Sklep${NBSP}${NBSP}osiedlowy R3 ${u()}\t`);
      expect(viaRpc.refused, viaRpc.message ?? "").toBe(false);
      await becomeOwner(tx);
      const [row] = await tx<{ name: string }[]>`select name from public.categories where id = ${(viaRpc.rows[0] as { id: string }).id}`;
      expect(row!.name.startsWith(`Sklep${NBSP}${NBSP}osiedlowy R3 `)).toBe(true);
    });
  });

  it("the RPCs still work under the check: a padded name is stored trimmed on add and on rename", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const tag = u();
      await become(tx, "authenticated", h.memberId);
      const a = await add(tx, `\t${NBSP} Dodana R3 ${tag}${NBSP}\r\n`);
      expect(a.refused, a.message ?? "").toBe(false);
      const id = (a.rows[0] as { id: string }).id;
      const r = await rename(tx, id, `${NBSP}Przemianowana R3 ${tag}　`);
      expect(r.refused, r.message ?? "").toBe(false);
      await becomeOwner(tx);
      expect((await category(tx, id))!.name).toBe(`Przemianowana R3 ${tag}`);
    });
  });

  it("round 2's two visually identical categories cannot be made any more: 'X<NBSP>' beside 'X' is refused in both orders, by POST-equivalent insert and by the RPC", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const base = `Samotna R3 ${u()}`;
      await become(tx, "authenticated", h.memberId);
      // Order 1: the padded twin first, as a hand-made insert — refused, so it never exists.
      const padFirst = await attempt(tx, (sp) => sp`insert into public.categories (name) values (${`${base}${NBSP}`}) returning id`);
      expect(padFirst.refused).toBe(true);
      // Then the plain name through the RPC: accepted, alone.
      const plain = await add(tx, base);
      expect(plain.refused, plain.message ?? "").toBe(false);
      // Order 2: the padded twin after the plain one — refused, by insert and by the RPC.
      const padAfter = await attempt(tx, (sp) => sp`insert into public.categories (name) values (${`${base}${NBSP}`}) returning id`);
      expect(padAfter.refused).toBe(true);
      const rpcAfter = await add(tx, `${base}${NBSP}`);
      expect(rpcAfter.code).toBe("FH003");
      // The case-folded twin is still the index's (23505).
      const caseTwin = await attempt(tx, (sp) => sp`insert into public.categories (name) values (${base.toUpperCase()}) returning id`);
      expect(caseTwin.code).toBe("23505");
      await becomeOwner(tx);
      const [n] = await tx<{ n: number }[]>`select count(*)::int as n from public.categories where lower(btrim(name)) = lower(${base})`;
      expect(n!.n).toBe(1);
    });
  });

  it("after every route above was tried, every stored name is a fixed point of btrim and of the RPC's trim (the two can no longer disagree)", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      for (const who of WHO) {
        await as(tx, who, h.memberId);
        for (const [, pad] of PADS) {
          await attempt(tx, (sp) => sp`insert into public.categories (name) values (${pad(`Punkt stały ${who} ${u()}`)})`);
        }
        await becomeOwner(tx);
      }
      await become(tx, "authenticated", h.memberId);
      await add(tx, `${NBSP}\tRPC punkt ${u()} `);
      await becomeOwner(tx);
      // The RPC's trim is written here from the brief's words ("every edge whitespace including the
      // no-break space and tabs"), as the Unicode White_Space edges a JS String.trim would remove,
      // checked in TypeScript on the stored rows rather than with the migration's regex.
      const rows = await tx<{ name: string; bt: string }[]>`select name, btrim(name) as bt from public.categories`;
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        expect(row.bt, JSON.stringify(row.name)).toBe(row.name);
        expect(row.name.replace(/^[\s\u0085]+|[\s\u0085]+$/gu, ""), JSON.stringify(row.name)).toBe(row.name);
      }
    });
  });

  it("the check is validated, not NOT VALID — rows that existed before it are covered too", async () => {
    const [row] = await sql<{ convalidated: boolean }[]>`
      select convalidated from pg_constraint
       where conrelid = 'public.categories'::regclass and conname = 'categories_name_trimmed_check'`;
    expect(row, "the constraint the brief names must exist").toBeDefined();
    expect(row!.convalidated).toBe(true);
  });

  it("reported, not asserted: the check's meaning of [[:space:]] depends on the database collation", async () => {
    // Measured, for /cto: the check uses the column's collation. This database is ICU (en-US);
    // under a libc collation glibc does not count U+00A0 as a space.
    const [db] = await sql<{ provider: string; ctype: string }[]>`
      select datlocprovider as provider, datctype as ctype from pg_database where datname = current_database()`;
    const verdict = async (collation: string) => {
      const [r] = await sql.unsafe<{ passes: boolean }[]>(
        `select (('X' || U&'\\00A0') collate "${collation}") = regexp_replace((('X' || U&'\\00A0') collate "${collation}"), '^[[:space:]]+|[[:space:]]+$', '', 'g') as passes`,
      );
      return r!.passes ? "NBSP-padded name would PASS the check" : "refused";
    };
    console.log(
      `collation probe: database provider=${db!.provider} ctype=${db!.ctype}; ` +
      `default: ${await verdict("default")}; "C": ${await verdict("C")}; "en_US.utf8" (libc): ${await verdict("en_US.utf8")}`,
    );
  });
});

// ---------------------------------------------------------------------------
// G3 — a member cannot create an own-transfer category; postgres can
// ---------------------------------------------------------------------------

describe("G3 — a member cannot create an own-transfer category; the import (postgres) can", () => {
  it("a member's INSERT with is_own_transfer = true is refused and nothing changes", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const before = await world(tx);
      await become(tx, "authenticated", h.memberId);
      const r = await attempt(tx, (sp) => sp`insert into public.categories (name, is_own_transfer) values (${`Piąty przelew R3 ${u()}`}, true) returning id`);
      await becomeOwner(tx);
      expect(r.refused, "a member created an own-transfer category").toBe(true);
      expect(r.code).toBe("23514");
      expect(await world(tx)).toEqual(before);
    });
  });

  it("a member's multi-row INSERT carrying one own-transfer row is refused whole", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const before = await world(tx);
      await become(tx, "authenticated", h.memberId);
      const r = await attempt(tx, (sp) => sp`insert into public.categories (name, is_own_transfer)
        values (${`Zwykła R3 ${u()}`}, false), (${`Własna R3 ${u()}`}, true) returning id`);
      await becomeOwner(tx);
      expect(r.refused).toBe(true);
      expect(await world(tx)).toEqual(before);
    });
  });

  it("a member's upsert that inserts a new own-transfer row is refused", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const before = await world(tx);
      await become(tx, "authenticated", h.memberId);
      const r = await attempt(tx, (sp) => sp`insert into public.categories (id, name, is_own_transfer)
        values (${crypto.randomUUID()}, ${`Upsert własny R3 ${u()}`}, true)
        on conflict (id) do update set name = excluded.name returning id`);
      await becomeOwner(tx);
      expect(r.refused).toBe(true);
      expect(await world(tx)).toEqual(before);
    });
  });

  it("a member's own-transfer insert inside an otherwise good transaction rolls back only its statement; ordinary inserts still work", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      await become(tx, "authenticated", h.memberId);
      const plain = await attempt(tx, (sp) => sp`insert into public.categories (name) values (${`Domyślna R3 ${u()}`}) returning id, is_own_transfer`);
      const explicitFalse = await attempt(tx, (sp) => sp`insert into public.categories (name, is_own_transfer) values (${`Jawnie zwykła R3 ${u()}`}, false) returning id`);
      const viaRpc = await add(tx, `Przez RPC R3 ${u()}`);
      await becomeOwner(tx);
      expect(plain.refused, plain.message ?? "").toBe(false);
      expect((plain.rows[0] as { is_own_transfer: boolean }).is_own_transfer).toBe(false);
      expect(explicitFalse.refused, explicitFalse.message ?? "").toBe(false);
      expect(viaRpc.refused, viaRpc.message ?? "").toBe(false);
    });
  });

  // (A first draft tried `set local role postgres` after `set local role authenticated` in this SQL
  // harness; that succeeds because SET ROLE is checked against the session user, which here is
  // postgres — a harness artefact, not a member's route. A member reaches the database only through
  // PostgREST, which cannot issue SET ROLE; what matters is whether `authenticated` holds a role the
  // guard does not treat as a member.)
  it("'authenticated' is not a member of any role that would make current_user something else (postgres, service_role)", async () => {
    const rows = await sql<{ role: string; member: boolean }[]>`
      select r as role, pg_has_role('authenticated', r, 'MEMBER') as member
        from unnest(array['postgres', 'service_role', 'supabase_admin', 'authenticator']) as r
       where exists (select 1 from pg_roles where rolname = r)`;
    for (const row of rows) expect(row.member, `authenticated is a member of ${row.role}`).toBe(false);
  });

  for (const [label, kind, aal] of [["a member at aal1", "member", "aal1"], ["a non-member at aal2", "outsider", "aal2"]] as const) {
    it(`${label} cannot create an own-transfer category either`, async () => {
      await inRolledBackTransaction(sql, async (tx) => {
        const h = await seedHousehold(tx);
        const before = await world(tx);
        await become(tx, "authenticated", kind === "member" ? h.memberId : h.outsiderId, aal);
        const r = await attempt(tx, (sp) => sp`insert into public.categories (name, is_own_transfer) values (${`Obca R3 ${u()}`}, true) returning id`);
        await becomeOwner(tx);
        expect(r.refused).toBe(true);
        expect(await world(tx)).toEqual(before);
      });
    });
  }

  it("postgres (the import) creates an own-transfer category, logged as an import insert", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      await seedHousehold(tx);
      await becomeOwner(tx);
      const r = await attempt(tx, (sp) => sp`insert into public.categories (name, is_own_transfer) values (${`Lokata importowana R3 ${u()}`}, true) returning id`);
      expect(r.refused, r.message ?? "").toBe(false);
      const id = (r.rows[0] as { id: string }).id;
      expect(await category(tx, id)).toMatchObject({ is_own_transfer: true, active: true });
      const [log] = await tx<{ action: string; source: string; actor: string | null }[]>`
        select action, source, actor from public.activity_log where entity = 'category' and entity_id = ${id}`;
      expect(log).toMatchObject({ action: "insert", source: "import", actor: null });
    });
  });

  it("reported, not asserted: service_role (not named by G3) creating an own-transfer category", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      await seedHousehold(tx);
      await become(tx, "service_role", null);
      const r = await attempt(tx, (sp) => sp`insert into public.categories (name, is_own_transfer) values (${`SR własna R3 ${u()}`}, true) returning id`);
      await becomeOwner(tx);
      console.log(`service_role insert with is_own_transfer = true: ${r.refused ? `refused (${r.code})` : "ACCEPTED"}`);
    });
  });

  it("an own-transfer category made by postgres is still never deactivated or unflagged by a member (G3 did not loosen AC8)", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const own = await cat(tx, `Lokata R3 ${u()}`, { own: true });
      const before = await world(tx);
      await become(tx, "authenticated", h.memberId);
      const a = await attempt(tx, (sp) => sp`update public.categories set active = false where id = ${own} returning id`);
      const b = await attempt(tx, (sp) => sp`update public.categories set is_own_transfer = false, active = false where id = ${own} returning id`);
      // #180 S1 re-expression: with the shown count (0), so the refusal is the own-transfer check, not FH012.
      const c = await attempt(tx, (sp) => sp`select public.deactivate_category(${own}, null, true, 0)`);
      await becomeOwner(tx);
      expect([a.refused, b.refused, c.refused]).toEqual([true, true, true]);
      expect(c.code).toBe("23514");
      expect(await world(tx)).toEqual(before);
    });
  });
});

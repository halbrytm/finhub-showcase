/**
 * Job 4 step 1.1, verification round 2 (.ai/review/job4-1.1-categories-db.md, "Round 2").
 *
 * Written from AC8 ("The database shall reject deactivating any category flagged
 * `is_own_transfer`, whatever the route"), S3, D13 ("add, rename, deactivate"), AC2 ("equal to an
 * existing category's name after trimming and ignoring case … shall say which") and the rules /cto
 * states in the round-2 brief: `is_own_transfer` never changes after insert; an own-transfer
 * category is never deactivated; members cannot delete a category; the RPCs trim every edge
 * whitespace, tab and no-break space (U+00A0) included.
 *
 * Every test runs in a transaction that is always rolled back (tests/rls/support.ts). Every fixture
 * is invented.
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

async function pair(tx: TransactionSql, categoryId: string): Promise<void> {
  await tx`insert into public.merchant_categories (merchant_key, category_id, origin)
    values (${`WYMYSLONY R2 ${u()}`}, ${categoryId}, 'import')`;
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
// #180 S1 re-expression: a forget carries the pair count the sheet showed (as of this statement).
const deactivate = (tx: TransactionSql, id: string, moveTo: string | null) =>
  attempt(tx, (sp) => sp`select public.deactivate_category(${id}, ${moveTo}, ${moveTo === null},
    (select count(*)::int from public.merchant_categories where category_id = ${id}))`);
const restore = (tx: TransactionSql, id: string) =>
  attempt(tx, (sp) => sp`select public.restore_category(${id})`);

type Who = "member" | "service_role" | "postgres";
async function as(tx: TransactionSql, who: Who, memberId: string): Promise<void> {
  if (who === "member") await become(tx, "authenticated", memberId);
  else if (who === "service_role") await become(tx, "service_role", null);
  else await becomeOwner(tx);
}
const WHO: Who[] = ["member", "service_role", "postgres"];

// ---------------------------------------------------------------------------
// AC8 — every route that could leave a flagged category inactive, or unflag it
// ---------------------------------------------------------------------------

describe("AC8 round 2 — an own-transfer category is never deactivated, by any role or statement shape", () => {
  for (const who of WHO) {
    for (const [label, statement] of [
      ["active = false, is_own_transfer = false in one statement", "both"],
      ["is_own_transfer = false, active = false (columns in the other order)", "both-reversed"],
      ["is_own_transfer = false alone (the first half of a two-step route)", "flag"],
      ["active = false alone", "active"],
    ] as const) {
      it(`refuses ${label}, as ${who}; nothing changes`, async () => {
        await inRolledBackTransaction(sql, async (tx) => {
          const h = await seedHousehold(tx);
          const own = await cat(tx, `Lokata R2 ${u()}`, { own: true });
          await pair(tx, own);
          const before = await world(tx);
          await as(tx, who, h.memberId);
          const r = await attempt(tx, (sp) =>
            statement === "both" ? sp`update public.categories set active = false, is_own_transfer = false where id = ${own} returning id`
            : statement === "both-reversed" ? sp`update public.categories set is_own_transfer = false, active = false where id = ${own} returning id`
            : statement === "flag" ? sp`update public.categories set is_own_transfer = false where id = ${own} returning id`
            : sp`update public.categories set active = false where id = ${own} returning id`);
          await becomeOwner(tx);
          const now = await category(tx, own);
          expect(r.refused, `${who}: ${label} was accepted; row now ${JSON.stringify(now)}`).toBe(true);
          expect(now).toMatchObject({ active: true, is_own_transfer: true });
          expect(await world(tx), "nothing at all may change, the log included").toEqual(before);
        });
      });
    }
  }

  it("two statements in one transaction (unflag, then deactivate) cannot get there either: the first is refused", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const own = await cat(tx, `Spłata R2 ${u()}`, { own: true });
      await become(tx, "authenticated", h.memberId);
      const unflag = await attempt(tx, (sp) => sp`update public.categories set is_own_transfer = false where id = ${own} returning id`);
      const deact = await attempt(tx, (sp) => sp`update public.categories set active = false where id = ${own} returning id`);
      expect(unflag.refused).toBe(true);
      expect(deact.refused).toBe(true);
      await becomeOwner(tx);
      expect(await category(tx, own)).toMatchObject({ active: true, is_own_transfer: true });
    });
  });

  it("an upsert (insert … on conflict do update) that unflags and deactivates is refused, as a member", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const name = `Przelew R2 ${u()}`;
      const own = await cat(tx, name, { own: true });
      const before = await world(tx);
      await become(tx, "authenticated", h.memberId);
      const r = await attempt(tx, (sp) => sp`
        insert into public.categories (id, name, active, is_own_transfer)
        values (${own}, ${name}, false, false)
        on conflict (id) do update set active = excluded.active, is_own_transfer = excluded.is_own_transfer
        returning id`);
      expect(r.refused, JSON.stringify(r)).toBe(true);
      await becomeOwner(tx);
      expect(await world(tx)).toEqual(before);
    });
  });

  it("a multi-row deactivation that includes one flagged category is refused whole: the ordinary row stays active too", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const own = await cat(tx, `Oszczędności R2 ${u()}`, { own: true });
      const plain = await cat(tx, `Zwykła R2 ${u()}`);
      const before = await world(tx);
      await become(tx, "authenticated", h.memberId);
      const r = await attempt(tx, (sp) => sp`update public.categories set active = false where id in (${own}, ${plain}) returning id`);
      expect(r.refused).toBe(true);
      await becomeOwner(tx);
      expect(await world(tx)).toEqual(before);
    });
  });

  it("the RPC routes (Zapomnij, Przenieś do) are still refused and leave the pairs where they were", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const own = await cat(tx, `Lokaty R2 ${u()}`, { own: true });
      const x = await cat(tx, `Cel R2 ${u()}`);
      await pair(tx, own); await pair(tx, own);
      const before = await world(tx);
      await become(tx, "authenticated", h.memberId);
      expect((await deactivate(tx, own, null)).refused).toBe(true);
      expect((await deactivate(tx, own, x)).refused).toBe(true);
      await becomeOwner(tx);
      expect(await world(tx)).toEqual(before);
    });
  });

  it("an inactive own-transfer row still cannot be inserted, by a member or by postgres (the check stays)", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      await become(tx, "authenticated", h.memberId);
      const m = await attempt(tx, (sp) => sp`insert into public.categories (name, active, is_own_transfer) values (${`Wstaw R2 ${u()}`}, false, true)`);
      expect(m.refused).toBe(true);
      expect(m.code).toBe("23514");
      await becomeOwner(tx);
      const p = await attempt(tx, (sp) => sp`insert into public.categories (name, active, is_own_transfer) values (${`Wstaw R2 ${u()}`}, false, true)`);
      expect(p.refused).toBe(true);
      expect(p.code).toBe("23514");
    });
  });
});

describe("Round-2 rule: is_own_transfer never changes after insert", () => {
  for (const who of WHO) {
    it(`refuses flagging an ordinary active category, as ${who}`, async () => {
      await inRolledBackTransaction(sql, async (tx) => {
        const h = await seedHousehold(tx);
        const plain = await cat(tx, `Zwykła flaga R2 ${u()}`);
        const before = await world(tx);
        await as(tx, who, h.memberId);
        const r = await attempt(tx, (sp) => sp`update public.categories set is_own_transfer = true where id = ${plain} returning id`);
        expect(r.refused, `${who} flagged an ordinary category`).toBe(true);
        expect(r.code).toBe("23514");
        await becomeOwner(tx);
        expect(await world(tx)).toEqual(before);
      });
    });
  }

  it("a no-op write of the same flag value is not a change and is allowed (set is_own_transfer = is_own_transfer)", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const own = await cat(tx, `Bez zmiany flagi R2 ${u()}`, { own: true });
      await become(tx, "authenticated", h.memberId);
      const r = await attempt(tx, (sp) => sp`update public.categories set is_own_transfer = true, color_group = 'auto' where id = ${own} returning id`);
      expect(r.refused, r.message ?? "").toBe(false);
      expect(r.rowCount).toBe(1);
    });
  });
});

describe("Regression — what an own-transfer category may still do (§4.1: own-transfer categories offer Zmień nazwę)", () => {
  it("a member renames an own-transfer category through the RPC; it stays active and flagged, and the rename is logged", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const own = await cat(tx, `Przelew stary R2 ${u()}`, { own: true });
      const newName = `Przelew nowy R2 ${u()}`;
      await become(tx, "authenticated", h.memberId);
      const r = await rename(tx, own, newName);
      expect(r.refused, r.message ?? "").toBe(false);
      await becomeOwner(tx);
      expect(await category(tx, own)).toMatchObject({ name: newName, active: true, is_own_transfer: true });
      const logs = await tx`select field, new_value, source, actor from public.activity_log
        where entity = 'category' and entity_id = ${own} and action = 'update'`;
      expect(logs).toEqual([{ field: "name", new_value: newName, source: "manual", actor: h.memberId }]);
    });
  });

  it("a member changes an own-transfer category's colour group directly; restore on it is harmless", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const own = await cat(tx, `Kolor R2 ${u()}`, { own: true });
      await become(tx, "authenticated", h.memberId);
      const r = await attempt(tx, (sp) => sp`update public.categories set color_group = 'oszczednosci' where id = ${own} returning id`);
      expect(r.refused, r.message ?? "").toBe(false);
      expect(r.rowCount).toBe(1);
      expect((await restore(tx, own)).refused).toBe(false);
      await becomeOwner(tx);
      expect(await category(tx, own)).toMatchObject({ active: true, is_own_transfer: true, color_group: "oszczednosci" });
    });
  });

  it("ordinary categories are unaffected: deactivate, restore, rename all still work for a member", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const plain = await cat(tx, `Zwykła R2b ${u()}`);
      await become(tx, "authenticated", h.memberId);
      expect((await deactivate(tx, plain, null)).refused).toBe(false);
      expect((await restore(tx, plain)).refused).toBe(false);
      expect((await rename(tx, plain, `Zwykła po R2b ${u()}`)).refused).toBe(false);
      const direct = await attempt(tx, (sp) => sp`update public.categories set active = false where id = ${plain} returning id`);
      expect(direct.refused).toBe(false);
      expect(direct.rowCount).toBe(1);
    });
  });
});

// ---------------------------------------------------------------------------
// D13 — a member never deletes a category
// ---------------------------------------------------------------------------

describe("D13 round 2 — members cannot delete a category", () => {
  for (const [label, own] of [["an own-transfer category", true], ["an ordinary unreferenced category", false]] as const) {
    for (const who of [
      ["a member at aal2", "member", "aal2"],
      ["a member at aal1", "member", "aal1"],
      ["a non-member", "outsider", "aal2"],
      ["anon", "anon", "aal2"],
    ] as const) {
      it(`refuses ${who[0]} deleting ${label}; the row survives and nothing is logged`, async () => {
        await inRolledBackTransaction(sql, async (tx) => {
          const h = await seedHousehold(tx);
          const id = await cat(tx, `Do usunięcia R2 ${u()}`, { own });
          const before = await world(tx);
          if (who[1] === "anon") await become(tx, "anon", null);
          else await become(tx, "authenticated", who[1] === "member" ? h.memberId : h.outsiderId, who[2]);
          const r = await attempt(tx, (sp) => sp`delete from public.categories where id = ${id} returning id`);
          expect(r.refused, `${who[0]} deleted ${label}`).toBe(true);
          expect(r.code).toBe("42501");
          await becomeOwner(tx);
          expect(await world(tx)).toEqual(before);
        });
      });
    }
  }

  it("postgres keeps delete (test cleanup and out-of-band repair, per the brief)", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const id = await cat(tx, `Postgres usuwa R2 ${u()}`, { own: true });
      const r = await attempt(tx, (sp) => sp`delete from public.categories where id = ${id} returning id`);
      expect(r.refused, r.message ?? "").toBe(false);
      expect(r.rowCount).toBe(1);
    });
  });

  it("no DELETE policy remains on categories and authenticated holds no DELETE or TRUNCATE privilege", async () => {
    const policies = await sql<{ cmd: string }[]>`select cmd from pg_policies where schemaname = 'public' and tablename = 'categories'`;
    expect(policies.map((p) => p.cmd).filter((c) => c === "DELETE" || c === "ALL")).toEqual([]);
    const [priv] = await sql<{ del: boolean; trunc: boolean }[]>`
      select has_table_privilege('authenticated', 'public.categories', 'DELETE') as del,
             has_table_privilege('authenticated', 'public.categories', 'TRUNCATE') as trunc`;
    expect(priv).toEqual({ del: false, trunc: false });
  });
});

// ---------------------------------------------------------------------------
// AC2 round 2 — whitespace forms fold to one name; the screen-facing errors still fire
// ---------------------------------------------------------------------------

describe("AC2 round 2 — tab, no-break space and mixed edge whitespace are trimmed by the RPCs", () => {
  it("a name of only whitespace (tab, NBSP, newline, mixed) is empty: FH001, nothing saved", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const before = await world(tx);
      await become(tx, "authenticated", h.memberId);
      for (const name of ["\t", NBSP, `${NBSP}${NBSP}`, "\n", "\r\n", ` \t${NBSP}\n `]) {
        expect((await add(tx, name)).code, `add ${JSON.stringify(name)}`).toBe("FH001");
        expect((await rename(tx, h.categoryId, name)).code, `rename to ${JSON.stringify(name)}`).toBe("FH001");
      }
      await becomeOwner(tx);
      expect(await world(tx)).toEqual(before);
    });
  });

  it("a whitespace-padded twin of an ACTIVE category is FH003, of an INACTIVE one FH004 — add and rename", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      await cat(tx, "Jedzenie wymyślone R2");
      await cat(tx, "Stara wymyślona R2", { active: false });
      const before = await world(tx);
      await become(tx, "authenticated", h.memberId);
      for (const pad of [["\t", ""], ["", "\t"], [NBSP, NBSP], [`\t${NBSP} `, ` ${NBSP}\t`], ["\n", "\r\n"]]) {
        const active = `${pad[0]}JEDZENIE wymyślone r2${pad[1]}`;
        const inactive = `${pad[0]}stara WYMYŚLONA r2${pad[1]}`;
        expect((await add(tx, active)).code, `add ${JSON.stringify(active)}`).toBe("FH003");
        expect((await add(tx, inactive)).code, `add ${JSON.stringify(inactive)}`).toBe("FH004");
        expect((await rename(tx, h.categoryId, active)).code, `rename ${JSON.stringify(active)}`).toBe("FH003");
        expect((await rename(tx, h.categoryId, inactive)).code, `rename ${JSON.stringify(inactive)}`).toBe("FH004");
      }
      await becomeOwner(tx);
      expect(await world(tx)).toEqual(before);
    });
  });

  it("stores the trimmed name: no edge tab or NBSP survives an add or a rename; inner spaces are kept", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      await become(tx, "authenticated", h.memberId);
      const added = await add(tx, `${NBSP}\tNowa${NBSP}wymyślona R2 \t${NBSP}`);
      expect(added.refused, added.message ?? "").toBe(false);
      const id = added.rows[0]!["id"] as string;
      expect((await rename(tx, h.categoryId, `\t Po zmianie R2${NBSP}`)).refused).toBe(false);
      await becomeOwner(tx);
      expect((await category(tx, id))!.name).toBe(`Nowa${NBSP}wymyślona R2`);
      expect((await category(tx, h.categoryId))!.name).toBe("Po zmianie R2");
    });
  });

  it("40 characters after trimming whitespace of any kind are accepted; 41 are FH002", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      await become(tx, "authenticated", h.memberId);
      const forty = "Ż".repeat(40);
      const ok = await add(tx, `${NBSP}\t${forty}\t${NBSP}`);
      expect(ok.refused, ok.message ?? "").toBe(false);
      expect((await add(tx, `${NBSP}${"ź".repeat(41)}\t`)).code).toBe("FH002");
      expect((await rename(tx, h.categoryId, `\t${"ł".repeat(41)}${NBSP}`)).code).toBe("FH002");
      await becomeOwner(tx);
      expect((await category(tx, ok.rows[0]!["id"] as string))!.name).toBe(forty);
    });
  });

  it("renaming a category to its own name padded with tab/NBSP is a no-op: stored unchanged, nothing logged", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const id = await cat(tx, "Bez zmian R2");
      const [{ n }] = (await tx<{ n: number }[]>`select count(*)::int as n from public.activity_log where entity_id = ${id}`) as unknown as [{ n: number }];
      await become(tx, "authenticated", h.memberId);
      expect((await rename(tx, id, `${NBSP}Bez zmian R2\t`)).refused).toBe(false);
      await becomeOwner(tx);
      expect((await category(tx, id))!.name).toBe("Bez zmian R2");
      const [{ m }] = (await tx<{ m: number }[]>`select count(*)::int as m from public.activity_log where entity_id = ${id}`) as unknown as [{ m: number }];
      expect(m).toBe(n);
    });
  });

  it("the four refusals remain four different codes with whitespace forms", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      await cat(tx, "Aktywna R2");
      await cat(tx, "Nieaktywna R2", { active: false });
      await become(tx, "authenticated", h.memberId);
      const codes = [
        (await add(tx, `\t${NBSP}`)).code,
        (await add(tx, `${NBSP}${"x".repeat(41)}`)).code,
        (await add(tx, `aktywna r2${NBSP}`)).code,
        (await add(tx, `\tnieaktywna r2`)).code,
      ];
      expect(codes).toEqual(["FH001", "FH002", "FH003", "FH004"]);
    });
  });
});

// ---------------------------------------------------------------------------
// Reported, not asserted: what the spec does not decide
// ---------------------------------------------------------------------------

describe("round 2 — reported edges", () => {
  it("reports which other Unicode spaces the RPC trims", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      await cat(tx, "Raport R2");
      await become(tx, "authenticated", h.memberId);
      const out: string[] = [];
      for (const [label, ch] of [
        ["U+000B VT", "\u000b"], ["U+000C FF", "\u000c"], ["U+2003 EM SPACE", " "],
        ["U+2007 FIGURE SPACE", " "], ["U+202F NARROW NBSP", " "], ["U+3000 IDEOGRAPHIC", "　"],
        ["U+200B ZERO WIDTH SPACE", "​"], ["U+FEFF BOM", "﻿"],
      ] as const) {
        const r = await add(tx, `raport r2${ch}`);
        out.push(`${label}: ${r.code ?? "accepted"}`);
      }
      console.info(`trailing-character fold (FH003 = trimmed): ${out.join("; ")}`);
    });
  });

  it("reports whether a direct table write can still create a NBSP- or tab-padded twin", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      await cat(tx, "Bliźniak R2");
      await become(tx, "authenticated", h.memberId);
      const nbsp = await attempt(tx, (sp) => sp`insert into public.categories (name) values (${`Bliźniak R2${NBSP}`}) returning id`);
      const tab = await attempt(tx, (sp) => sp`insert into public.categories (name) values (${"\tbliźniak r2"}) returning id`);
      // With such a twin stored, does the RPC still see the folded name as taken?
      const viaRpc = await add(tx, "BLIŹNIAK R2");
      // And when only the padded row exists: does the RPC let the plain name in beside it?
      const lone = await attempt(tx, (sp) => sp`insert into public.categories (name) values (${`Samotna R2${NBSP}`}) returning id`);
      const loneRpc = await add(tx, "Samotna R2");
      console.info(`direct member insert, NBSP-padded twin: ${nbsp.refused ? `refused ${nbsp.code}` : "ACCEPTED"}; ` +
        `tab-padded twin: ${tab.refused ? `refused ${tab.code}` : "ACCEPTED"}; RPC add of the plain name afterwards: ${viaRpc.code ?? "accepted"}; ` +
        `only "Samotna R2<NBSP>" stored (${lone.refused ? lone.code : "inserted"}), RPC add_category('Samotna R2'): ${loneRpc.code ?? "ACCEPTED — two visually identical names"}`);
    });
  });

  it("reports whether a member may insert a new own-transfer category directly", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      await become(tx, "authenticated", h.memberId);
      const r = await attempt(tx, (sp) => sp`insert into public.categories (name, is_own_transfer) values (${`Własna członka R2 ${u()}`}, true) returning id`);
      console.info(`member direct insert with is_own_transfer = true: ${r.refused ? `refused ${r.code}` : "ACCEPTED (and it can then never be deactivated or deleted by a member)"}`);
    });
  });

  it("reports whether service_role can delete an own-transfer category", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const id = await cat(tx, `Service usuwa R2 ${u()}`, { own: true });
      await become(tx, "service_role", null);
      const r = await attempt(tx, (sp) => sp`delete from public.categories where id = ${id} returning id`);
      console.info(`service_role delete of an unreferenced own-transfer category: ${r.refused ? `refused ${r.code}` : `ACCEPTED (${r.rowCount} row)`}`);
    });
  });

  it("reports whether postgres can switch the guard off with session_replication_role", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const id = await cat(tx, `Replika R2 ${u()}`, { own: true });
      const set = await attempt(tx, (sp) => sp`select set_config('session_replication_role', 'replica', true)`);
      let outcome = `set refused (${set.code})`;
      if (!set.refused) {
        const r = await attempt(tx, (sp) => sp`update public.categories set active = false, is_own_transfer = false where id = ${id} returning id`);
        outcome = r.refused ? `set allowed, update still refused (${r.code})` : "set allowed and the update PASSED";
      }
      console.info(`postgres + session_replication_role=replica: ${outcome}`);
    });
  });
});

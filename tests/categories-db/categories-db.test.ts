/**
 * Independent verification of job 4 step 1.1 (.ai/specs/2026-09-29-job4-teach-the-app.md,
 * §5 AC2–AC5, AC8; §6; §7; §8; §13 S1–S3) at the database, as SQL roles.
 *
 * Every test runs inside a transaction that is always rolled back (tests/rls/support.ts), so the
 * database is left as found. Every fixture value is invented.
 *
 * Expectations come from the spec's words. The migration was read for names only (function
 * names, argument order, the FH00x codes its header promises the screen).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";

import {
  attempt,
  become,
  becomeOwner,
  connect,
  inRolledBackTransaction,
  insertAccount,
  insertConnection,
  insertRawPayload,
  insertTransaction,
  seedHousehold,
  type Household,
} from "../rls/support.ts";

let sql: Sql;
beforeAll(async () => { sql = await connect(); }, 30_000);
afterAll(async () => { if (sql) await sql.end({ timeout: 5 }); });

type Cat = { id: string; name: string; active: boolean; is_own_transfer: boolean; color_group: string };
type Pair = { id: string; merchant_key: string; title_key: string | null; category_id: string; origin: string };
type Log = {
  actor: string | null; entity: string; entity_id: string; action: string; field: string | null;
  old_value: unknown; new_value: unknown; source: string;
};

const u = () => crypto.randomUUID().slice(0, 8);

async function cat(
  tx: TransactionSql, name: string, opts: { active?: boolean; own?: boolean; group?: string } = {},
): Promise<string> {
  const [row] = await tx<{ id: string }[]>`
    insert into public.categories (name, active, is_own_transfer, color_group)
    values (${name}, ${opts.active ?? true}, ${opts.own ?? false}, ${opts.group ?? "neutral"})
    returning id`;
  return row!.id;
}

async function pair(tx: TransactionSql, categoryId: string, titleKey: string | null = null): Promise<string> {
  const [row] = await tx<{ id: string }[]>`
    insert into public.merchant_categories (merchant_key, title_key, category_id, origin)
    values (${`WYMYSLONY SKLEP ${u()}`}, ${titleKey}, ${categoryId}, 'import') returning id`;
  return row!.id;
}

async function category(tx: TransactionSql, id: string): Promise<Cat | undefined> {
  const [row] = await tx<Cat[]>`select id, name, active, is_own_transfer, color_group from public.categories where id = ${id}`;
  return row;
}

async function pairs(tx: TransactionSql): Promise<Pair[]> {
  return tx<Pair[]>`select id, merchant_key, title_key, category_id, origin from public.merchant_categories order by id`;
}

async function logs(tx: TransactionSql, entityId: string): Promise<Log[]> {
  return tx<Log[]>`select actor, entity, entity_id, action, field, old_value, new_value, source
    from public.activity_log where entity = 'category' and entity_id = ${entityId} order by id`;
}

/** Whole-table images, read as the owner, to prove that a refused call changed nothing. */
async function world(tx: TransactionSql) {
  const [row] = await tx<{ c: unknown; p: unknown; t: unknown; l: unknown }[]>`
    select
      (select coalesce(jsonb_agg(to_jsonb(c) order by c.id), '[]') from public.categories c) as c,
      (select coalesce(jsonb_agg(to_jsonb(p) order by p.id), '[]') from public.merchant_categories p) as p,
      (select coalesce(jsonb_agg(to_jsonb(t) order by t.id), '[]') from public.transactions t) as t,
      (select count(*)::int from public.activity_log) as l`;
  return row!;
}

async function transactionsImage(tx: TransactionSql): Promise<unknown> {
  const [row] = await tx<{ t: unknown }[]>`
    select coalesce(jsonb_agg(to_jsonb(t) order by t.id), '[]') as t from public.transactions t`;
  return row!.t;
}

const add = (tx: TransactionSql, name: string | null, group: string | null = "neutral") =>
  attempt(tx, (sp) => sp`select public.add_category(${name}, ${group}) as id`);
const rename = (tx: TransactionSql, id: string, name: string | null) =>
  attempt(tx, (sp) => sp`select public.rename_category(${id}, ${name})`);
// #180 S1 re-expression: a forget carries the pair count the sheet showed — here, the count as of
// this statement's start, i.e. a sheet that is current.
const deactivate = (tx: TransactionSql, id: string, moveTo: string | null) =>
  attempt(tx, (sp) => sp`select public.deactivate_category(${id}, ${moveTo}, ${moveTo === null},
    (select count(*)::int from public.merchant_categories where category_id = ${id}))`);
const restore = (tx: TransactionSql, id: string) =>
  attempt(tx, (sp) => sp`select public.restore_category(${id})`);

async function member(tx: TransactionSql): Promise<Household> {
  const h = await seedHousehold(tx);
  return h;
}

// ---------------------------------------------------------------------------
// AC2
// ---------------------------------------------------------------------------

describe("AC2 — empty, too long, duplicate: not saved, and the database says which", () => {
  it("refuses an empty, null or space-only name (FH001) and saves nothing", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await member(tx);
      const before = await world(tx);
      await become(tx, "authenticated", h.memberId);
      for (const name of ["", "   ", null]) {
        const r = await add(tx, name);
        expect(r.refused, `add ${JSON.stringify(name)}`).toBe(true);
        expect(r.code, `add ${JSON.stringify(name)}`).toBe("FH001");
      }
      for (const name of ["", "    ", null]) {
        const r = await rename(tx, h.categoryId, name);
        expect(r.refused, `rename to ${JSON.stringify(name)}`).toBe(true);
        expect(r.code, `rename to ${JSON.stringify(name)}`).toBe("FH001");
      }
      await becomeOwner(tx);
      expect(await world(tx)).toEqual(before);
    });
  });

  it("accepts exactly 40 characters after trimming, refuses 41 (FH002); a Polish letter counts as one", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await member(tx);
      await become(tx, "authenticated", h.memberId);
      const forty = "Ż".repeat(40);
      const ok = await add(tx, forty);
      expect(ok.refused, ok.message ?? "").toBe(false);
      const padded = await add(tx, `   ${"ą".repeat(40)}   `);
      expect(padded.refused, `40 after trimming must pass: ${padded.message}`).toBe(false);
      const fortyOne = await add(tx, "Ś".repeat(41));
      expect(fortyOne.refused).toBe(true);
      expect(fortyOne.code).toBe("FH002");
      const ascii41 = await add(tx, "a".repeat(41));
      expect(ascii41.code).toBe("FH002");
      const renamed41 = await rename(tx, h.categoryId, "ł".repeat(41));
      expect(renamed41.code).toBe("FH002");
      const renamed40 = await rename(tx, h.categoryId, " " + "ł".repeat(40) + " ");
      expect(renamed40.refused, renamed40.message ?? "").toBe(false);
      await becomeOwner(tx);
      const names = (await tx<{ name: string }[]>`select name from public.categories`).map((r) => r.name);
      expect(names).toContain(forty);
      expect(names).toContain("ą".repeat(40));
      expect(names).toContain("ł".repeat(40));
      expect(names).not.toContain("Ś".repeat(41));
    });
  });

  it("refuses a duplicate of an ACTIVE category after trimming and ignoring case (FH003)", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await member(tx);
      await cat(tx, "jedzenie wymyślone");
      const other = await cat(tx, "Inna wymyślona");
      const before = await world(tx);
      await become(tx, "authenticated", h.memberId);
      for (const name of ["  Jedzenie wymyślone ", "JEDZENIE WYMYŚLONE", "jedzenie wymyślone"]) {
        const r = await add(tx, name);
        expect(r.code, `add ${JSON.stringify(name)}`).toBe("FH003");
      }
      const r = await rename(tx, other, " JEDZENIE wymyślone  ");
      expect(r.code).toBe("FH003");
      await becomeOwner(tx);
      expect(await world(tx)).toEqual(before);
    });
  });

  it("refuses a duplicate of an INACTIVE category distinguishably (FH004, §8 'nieaktywna')", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await member(tx);
      await cat(tx, "Stara wymyślona", { active: false });
      const other = await cat(tx, "Inna wymyślona");
      const before = await world(tx);
      await become(tx, "authenticated", h.memberId);
      const a = await add(tx, " stara WYMYŚLONA ");
      expect(a.code).toBe("FH004");
      const r = await rename(tx, other, "STARA wymyślona");
      expect(r.code, "§8: renaming to an inactive category's name is refused").toBe("FH004");
      await becomeOwner(tx);
      expect(await world(tx)).toEqual(before);
    });
  });

  it("the four refusals are four different codes", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await member(tx);
      await cat(tx, "Aktywna wymyślona");
      await cat(tx, "Nieaktywna wymyślona", { active: false });
      await become(tx, "authenticated", h.memberId);
      const codes = [
        (await add(tx, " ")).code,
        (await add(tx, "x".repeat(41))).code,
        (await add(tx, "aktywna wymyślona")).code,
        (await add(tx, "nieaktywna wymyślona")).code,
      ];
      expect(new Set(codes).size, JSON.stringify(codes)).toBe(4);
      expect(codes.every((c) => c !== null && c !== "P0001")).toBe(true);
    });
  });

  it("stores names trimmed when added or renamed through the RPCs", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await member(tx);
      await become(tx, "authenticated", h.memberId);
      const added = await add(tx, "   Wymyślona nowa  ", "dom");
      expect(added.refused, added.message ?? "").toBe(false);
      const id = added.rows[0]!["id"] as string;
      expect(await rename(tx, h.categoryId, "  Wymyślona po zmianie   ")).toMatchObject({ refused: false });
      await becomeOwner(tx);
      expect((await category(tx, id))!).toMatchObject({ name: "Wymyślona nowa", color_group: "dom", active: true });
      expect((await category(tx, h.categoryId))!.name).toBe("Wymyślona po zmianie");
    });
  });

  it("Polish upper and lower case fold together (Ż/ż, Ó/ó, Ł/ł) at the RPC and at the index", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await member(tx);
      await cat(tx, "Żółw wymyślony");
      await become(tx, "authenticated", h.memberId);
      expect((await add(tx, "żÓŁW WYMYŚLONY")).code).toBe("FH003");
      const direct = await attempt(tx, (sp) => sp`insert into public.categories (name) values ('ŻÓŁW wymyślony')`);
      expect(direct.refused).toBe(true);
      expect(direct.code).toBe("23505");
    });
  });

  it("by any route: SQL as a member, as postgres, as service_role — insert or update — cannot create a folded duplicate, active or inactive", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await member(tx);
      await cat(tx, "Paliwo wymyślone");
      await cat(tx, "Kino wymyślone", { active: false });
      const victim = await cat(tx, "Ofiara wymyślona");
      const before = await world(tx);
      for (const who of ["member", "service_role", "postgres"] as const) {
        if (who === "member") await become(tx, "authenticated", h.memberId);
        else if (who === "service_role") await become(tx, "service_role", null);
        else await becomeOwner(tx);
        // Case-only twins: still reachable as a stored form, so the folded unique index answers.
        for (const name of ["PALIWO wymyślone", "paliwo WYMYŚLONE", "KINO wymyślone", "kino WYMYŚLONE"]) {
          const ins = await attempt(tx, (sp) => sp`insert into public.categories (name, active) values (${name}, ${false})`);
          expect(ins.refused, `${who} insert ${JSON.stringify(name)}`).toBe(true);
          expect(ins.code, `${who} insert ${JSON.stringify(name)}`).toBe("23505");
          const upd = await attempt(tx, (sp) => sp`update public.categories set name = ${name} where id = ${victim} returning id`);
          expect(upd.refused, `${who} update to ${JSON.stringify(name)}`).toBe(true);
          expect(upd.code).toBe("23505");
        }
        // Round 3 (G2): a padded twin can no longer be stored by any route at all — no stored name
        // carries edge whitespace — so the refusal comes from the trimmed-name check before the index.
        // Round 1 asserted 23505 here; the premise "a padded name reaches the index" is now impossible.
        for (const name of ["  paliwo WYMYŚLONE ", " kino wymyślone"]) {
          const ins = await attempt(tx, (sp) => sp`insert into public.categories (name, active) values (${name}, ${false})`);
          expect(ins.refused, `${who} insert ${JSON.stringify(name)}`).toBe(true);
          expect(ins.code, `${who} insert ${JSON.stringify(name)}`).toBe("23514");
          expect(ins.message).toContain("categories_name_trimmed_check");
          const upd = await attempt(tx, (sp) => sp`update public.categories set name = ${name} where id = ${victim} returning id`);
          expect(upd.refused, `${who} update to ${JSON.stringify(name)}`).toBe(true);
          expect(upd.code).toBe("23514");
          expect(upd.message).toContain("categories_name_trimmed_check");
        }
      }
      await becomeOwner(tx);
      expect(await world(tx)).toEqual(before);
    });
  });

  it("allows renaming a category to its own name in another case (reported: the spec is silent)", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await member(tx);
      const id = await cat(tx, "Apteka wymyślona");
      await become(tx, "authenticated", h.memberId);
      const r = await rename(tx, id, " APTEKA wymyślona ");
      expect(r.refused, r.message ?? "").toBe(false);
      await becomeOwner(tx);
      expect((await category(tx, id))!.name).toBe("APTEKA wymyślona");
    });
  });
});

// ---------------------------------------------------------------------------
// AC3
// ---------------------------------------------------------------------------

describe("AC3 and §6 — the category log", () => {
  it("a rename records the old and the new name, the member as actor, source manual", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await member(tx);
      const id = await cat(tx, "Przed zmianą wymyślona");
      const beforeLogs = await logs(tx, id);
      await become(tx, "authenticated", h.memberId);
      expect(await rename(tx, id, "Po zmianie wymyślona")).toMatchObject({ refused: false });
      await becomeOwner(tx);
      const after = (await logs(tx, id)).slice(beforeLogs.length);
      expect(after).toHaveLength(1);
      expect(after[0]).toMatchObject({
        actor: h.memberId, entity: "category", entity_id: id, action: "update", field: "name",
        old_value: "Przed zmianą wymyślona", new_value: "Po zmianie wymyślona", source: "manual",
      });
    });
  });

  it("every transaction and pair pointing at a renamed category reads the new name", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await member(tx);
      await tx`update public.transactions set category_id = ${h.categoryId} where id = ${h.transactionId}`;
      await become(tx, "authenticated", h.memberId);
      expect(await rename(tx, h.categoryId, "Nowa nazwa wymyślona")).toMatchObject({ refused: false });
      await becomeOwner(tx);
      const [t] = await tx<{ name: string }[]>`select c.name from public.transactions t join public.categories c on c.id = t.category_id where t.id = ${h.transactionId}`;
      const [p] = await tx<{ name: string }[]>`select c.name from public.merchant_categories p join public.categories c on c.id = p.category_id where p.id = ${h.merchantCategoryId}`;
      expect(t!.name).toBe("Nowa nazwa wymyślona");
      expect(p!.name).toBe("Nowa nazwa wymyślona");
    });
  });

  it("an add is logged as an insert, by the member, source manual", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await member(tx);
      await become(tx, "authenticated", h.memberId);
      const r = await add(tx, "Dodana wymyślona", "rozrywka");
      const id = r.rows[0]!["id"] as string;
      await becomeOwner(tx);
      const entries = await logs(tx, id);
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ actor: h.memberId, action: "insert", source: "manual", entity_id: id });
    });
  });

  it("a postgres insert (the import script) is logged with source import and no actor (§6)", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const id = await cat(tx, "Z importu wymyślona");
      const entries = await logs(tx, id);
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ actor: null, action: "insert", source: "import" });
    });
  });

  it("changes of active (deactivate, restore) and color_group are logged with the member as actor, source manual", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await member(tx);
      const id = await cat(tx, "Zmienna wymyślona");
      const n0 = (await logs(tx, id)).length;
      await become(tx, "authenticated", h.memberId);
      expect(await deactivate(tx, id, null)).toMatchObject({ refused: false });
      expect(await restore(tx, id)).toMatchObject({ refused: false });
      expect(await attempt(tx, (sp) => sp`update public.categories set color_group = 'auto' where id = ${id} returning id`)).toMatchObject({ refused: false, rowCount: 1 });
      await becomeOwner(tx);
      const after = (await logs(tx, id)).slice(n0);
      expect(after.map((l) => [l.field, l.old_value, l.new_value])).toEqual([
        ["active", true, false],
        ["active", false, true],
        ["color_group", "neutral", "auto"],
      ]);
      for (const l of after) expect(l).toMatchObject({ actor: h.memberId, source: "manual", action: "update" });
    });
  });

  it("a no-op update logs nothing: rename to the identical name, restore of an active category, update set name = name", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await member(tx);
      const id = await cat(tx, "Bez zmian wymyślona");
      const n0 = (await logs(tx, id)).length;
      await become(tx, "authenticated", h.memberId);
      expect(await rename(tx, id, "Bez zmian wymyślona")).toMatchObject({ refused: false });
      expect(await rename(tx, id, "  Bez zmian wymyślona  ")).toMatchObject({ refused: false });
      await restore(tx, id); // refusing or accepting are both fine; it must not log
      await attempt(tx, (sp) => sp`update public.categories set name = name, active = active, color_group = color_group where id = ${id}`);
      await becomeOwner(tx);
      expect((await logs(tx, id)).slice(n0)).toEqual([]);
      expect((await category(tx, id))!.name).toBe("Bez zmian wymyślona");
    });
  });

  it("the log is still unwritable by a member directly", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await member(tx);
      await become(tx, "authenticated", h.memberId);
      const r = await attempt(tx, (sp) => sp`insert into public.activity_log (entity, entity_id, action, source) values ('category', 'x', 'insert', 'manual')`);
      expect(r.refused).toBe(true);
      expect(r.code).toBe("42501");
    });
  });
});

// ---------------------------------------------------------------------------
// AC4 and AC5
// ---------------------------------------------------------------------------

describe("AC4 — Przenieś do: X", () => {
  it("every pair (plain and title) pointing at the category points at X; the category is inactive; other pairs untouched", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await member(tx);
      const a = await cat(tx, "Do przeniesienia wymyślona");
      const x = await cat(tx, "Cel wymyślony");
      const p1 = await pair(tx, a), p2 = await pair(tx, a, "WYMYSLONY TYTUL"), p3 = await pair(tx, a);
      const before = await pairs(tx);
      await become(tx, "authenticated", h.memberId);
      const r = await deactivate(tx, a, x);
      expect(r.refused, r.message ?? "").toBe(false);
      await becomeOwner(tx);
      expect((await category(tx, a))!.active).toBe(false);
      expect((await category(tx, x))!.active).toBe(true);
      const after = await pairs(tx);
      expect(after.filter((p) => p.category_id === a)).toEqual([]);
      expect(after.filter((p) => [p1, p2, p3].includes(p.id)).map((p) => p.category_id)).toEqual([x, x, x]);
      // Pairs that pointed elsewhere are exactly as before.
      const untouched = (rows: Pair[]) => rows.filter((p) => ![p1, p2, p3].includes(p.id));
      expect(untouched(after)).toEqual(untouched(before));
      // Keys are unchanged; only the category moved.
      for (const p of after.filter((q) => [p1, p2, p3].includes(q.id))) {
        const b = before.find((q) => q.id === p.id)!;
        expect([p.merchant_key, p.title_key]).toEqual([b.merchant_key, b.title_key]);
      }
      // §7: pair writes are forced to origin 'user'.
      expect(after.filter((p) => [p1, p2, p3].includes(p.id)).every((p) => p.origin === "user")).toBe(true);
    });
  });

  for (const [label, target] of [
    ["an inactive category", "inactive"],
    ["the category itself", "self"],
    ["a nonexistent id", "missing"],
  ] as const) {
    it(`refuses a move to ${label}, and nothing changes`, async () => {
      await inRolledBackTransaction(sql, async (tx) => {
        const h = await member(tx);
        const a = await cat(tx, "Źródło wymyślone");
        const inactive = await cat(tx, "Nieaktywny cel wymyślony", { active: false });
        await pair(tx, a); await pair(tx, a, "TYTUL WYMYSLONY");
        const before = await world(tx);
        const to = target === "inactive" ? inactive : target === "self" ? a : crypto.randomUUID();
        await become(tx, "authenticated", h.memberId);
        const r = await deactivate(tx, a, to);
        expect(r.refused, `move to ${label} must be refused`).toBe(true);
        await becomeOwner(tx);
        expect(await world(tx)).toEqual(before);
      });
    });
  }

  it("together or not at all: when the deactivation fails, the pairs did not move (own-transfer category)", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await member(tx);
      const own = await cat(tx, "Przelew własny wymyślony", { own: true });
      const x = await cat(tx, "Cel wymyślony 2");
      await pair(tx, own); await pair(tx, own, "TYTUL");
      const before = await world(tx);
      await become(tx, "authenticated", h.memberId);
      const r = await deactivate(tx, own, x);
      expect(r.refused).toBe(true);
      await becomeOwner(tx);
      expect(await world(tx)).toEqual(before);
    });
  });

  it("together or not at all: an unrelated failure of the category update leaves the pairs where they were", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await member(tx);
      const a = await cat(tx, "Zablokowana wymyślona");
      const x = await cat(tx, "Cel wymyślony 3");
      await pair(tx, a); await pair(tx, a);
      // An invented, transaction-scoped constraint that makes only this deactivation fail.
      await tx`alter table public.categories add constraint verifier_block_deactivation
        check (active or name <> 'Zablokowana wymyślona')`;
      const before = await world(tx);
      await become(tx, "authenticated", h.memberId);
      expect((await deactivate(tx, a, x)).refused).toBe(true);
      expect((await deactivate(tx, a, null)).refused).toBe(true);
      await becomeOwner(tx);
      expect(await world(tx)).toEqual(before);
    });
  });

  it("with N = 0 pairs, deactivation simply sets the category inactive", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await member(tx);
      const a = await cat(tx, "Bez par wymyślona");
      const x = await cat(tx, "Cel wymyślony 4");
      const b = await cat(tx, "Bez par wymyślona 2");
      await become(tx, "authenticated", h.memberId);
      expect(await deactivate(tx, a, null)).toMatchObject({ refused: false });
      expect(await deactivate(tx, b, x)).toMatchObject({ refused: false });
      await becomeOwner(tx);
      expect((await category(tx, a))!.active).toBe(false);
      expect((await category(tx, b))!.active).toBe(false);
    });
  });
});

describe("AC5 — Zapomnij", () => {
  it("deletes exactly the pairs pointing at the category, and deactivates it", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await member(tx);
      const a = await cat(tx, "Do zapomnienia wymyślona");
      const p1 = await pair(tx, a), p2 = await pair(tx, a, "TYTUL Z");
      const before = await pairs(tx);
      await become(tx, "authenticated", h.memberId);
      expect(await deactivate(tx, a, null)).toMatchObject({ refused: false });
      await becomeOwner(tx);
      expect((await category(tx, a))!.active).toBe(false);
      const after = await pairs(tx);
      expect(after.filter((p) => p.category_id === a)).toEqual([]);
      expect(after).toEqual(before.filter((p) => p.id !== p1 && p.id !== p2));
    });
  });

  it("together: a refused deactivation (own-transfer) keeps every pair", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await member(tx);
      const own = await cat(tx, "Oszczędzanie wymyślone", { own: true });
      await pair(tx, own); await pair(tx, own, "TYTUL O");
      const before = await world(tx);
      await become(tx, "authenticated", h.memberId);
      expect((await deactivate(tx, own, null)).refused).toBe(true);
      await becomeOwner(tx);
      expect(await world(tx)).toEqual(before);
    });
  });
});

// ---------------------------------------------------------------------------
// AC8
// ---------------------------------------------------------------------------

describe("AC8 — an own-transfer category cannot be deactivated, whatever the route", () => {
  const routes = ["rpc (Zapomnij)", "rpc (Przenieś)", "SQL as a member", "SQL as service_role", "SQL as postgres"] as const;
  for (const route of routes) {
    it(`refuses: ${route}`, async () => {
      await inRolledBackTransaction(sql, async (tx) => {
        const h = await member(tx);
        const own = await cat(tx, `Lokata wymyślona ${u()}`, { own: true });
        const x = await cat(tx, `Cel wymyślony ${u()}`);
        await pair(tx, own);
        const before = await world(tx);
        let r;
        if (route === "rpc (Zapomnij)" || route === "rpc (Przenieś)") {
          await become(tx, "authenticated", h.memberId);
          r = await deactivate(tx, own, route === "rpc (Przenieś)" ? x : null);
        } else {
          if (route === "SQL as a member") await become(tx, "authenticated", h.memberId);
          else if (route === "SQL as service_role") await become(tx, "service_role", null);
          r = await attempt(tx, (sp) => sp`update public.categories set active = false where id = ${own} returning id`);
        }
        expect(r.refused, `${route} must be refused`).toBe(true);
        await becomeOwner(tx);
        expect((await category(tx, own))!.active).toBe(true);
        expect(await world(tx)).toEqual(before);
      });
    });
  }

  it("refuses deactivating a flagged category in one statement that also clears the flag (SQL as a member)", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await member(tx);
      const own = await cat(tx, "Spłata karty wymyślona", { own: true });
      await become(tx, "authenticated", h.memberId);
      const r = await attempt(tx, (sp) => sp`update public.categories
        set active = false, is_own_transfer = false where id = ${own} returning id`);
      await becomeOwner(tx);
      const after = await category(tx, own);
      expect(r.refused, `a category flagged is_own_transfer was deactivated: now ${JSON.stringify(after)}`).toBe(true);
      expect(after).toMatchObject({ active: true, is_own_transfer: true });
    });
  });

  it("refuses the same single statement as postgres", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const own = await cat(tx, "Regularne wymyślone", { own: true });
      const r = await attempt(tx, (sp) => sp`update public.categories
        set active = false, is_own_transfer = false where id = ${own} returning id`);
      const after = await category(tx, own);
      expect(r.refused, `a category flagged is_own_transfer was deactivated: now ${JSON.stringify(after)}`).toBe(true);
    });
  });
});

// ---------------------------------------------------------------------------
// §7 — privileges, non-members, aal1, anon
// ---------------------------------------------------------------------------

const RPCS = [
  "add_category(text, text)",
  "rename_category(uuid, text)",
  // #180 S1: the shown pair count is the fourth argument.
  "deactivate_category(uuid, uuid, boolean, integer)",
  "restore_category(uuid)",
] as const;

describe("§7 — RPC privileges", () => {
  it("each RPC is security invoker, not executable by PUBLIC or anon, executable by authenticated", async () => {
    for (const signature of RPCS) {
      const [row] = await sql<{ prosecdef: boolean; anon: boolean; auth: boolean; acl: string | null }[]>`
        select p.prosecdef,
               has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
               has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth,
               p.proacl::text as acl
          from pg_proc p where p.oid = ${`public.${signature}`}::regprocedure`;
      expect(row, signature).toBeDefined();
      expect(row!.prosecdef, `${signature} must be security invoker`).toBe(false);
      expect(row!.anon, `${signature} anon`).toBe(false);
      expect(row!.auth, `${signature} authenticated`).toBe(true);
      // A PUBLIC grant appears in the ACL as an entry with an empty grantee: "=X/...".
      expect(row!.acl ?? "", `${signature} PUBLIC`).not.toMatch(/(^|[{,])=X/);
    }
  });

  it("anon is refused every RPC (42501) and nothing changes", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await member(tx);
      const x = await cat(tx, "Cel anon wymyślony");
      const before = await world(tx);
      await become(tx, "anon", null);
      for (const r of [
        await add(tx, "Od anona wymyślona"),
        await rename(tx, h.categoryId, "Od anona"),
        await deactivate(tx, h.categoryId, null),
        await deactivate(tx, h.categoryId, x),
        await restore(tx, h.categoryId),
      ]) {
        expect(r.refused).toBe(true);
        expect(r.code).toBe("42501");
      }
      await becomeOwner(tx);
      expect(await world(tx)).toEqual(before);
    });
  });

  for (const who of ["a non-member at aal2", "a member at aal1"] as const) {
    it(`${who} can do nothing with any RPC`, async () => {
      await inRolledBackTransaction(sql, async (tx) => {
        const h = await member(tx);
        const x = await cat(tx, "Cel obcy wymyślony");
        const inactive = await cat(tx, "Nieaktywna obca wymyślona", { active: false });
        await pair(tx, h.categoryId);
        const before = await world(tx);
        if (who === "a non-member at aal2") await become(tx, "authenticated", h.outsiderId, "aal2");
        else await become(tx, "authenticated", h.memberId, "aal1");
        const outcomes = [
          await add(tx, "Od obcego wymyślona"),
          await rename(tx, h.categoryId, "Od obcego"),
          await deactivate(tx, h.categoryId, null),
          await deactivate(tx, h.categoryId, x),
          await restore(tx, inactive),
        ];
        await becomeOwner(tx);
        expect(await world(tx), `${who}: ${JSON.stringify(outcomes.map((o) => o.code))}`).toEqual(before);
        // Refused loudly, not silently accepted as success.
        for (const o of outcomes) expect(o.refused, `${who}: ${JSON.stringify(o)}`).toBe(true);
      });
    });
  }
});

// ---------------------------------------------------------------------------
// S2 — no transaction changes
// ---------------------------------------------------------------------------

describe("S2 — memory changes touch no transaction", () => {
  it("add, rename, move, forget, restore leave every transaction row byte-identical", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await member(tx);
      const a = await cat(tx, "Kategoria transakcji wymyślona");
      const b = await cat(tx, "Kategoria druga wymyślona");
      const x = await cat(tx, "Cel S2 wymyślony");
      await tx`update public.transactions set category_id = ${a}, category_source = 'merchant' where id = ${h.transactionId}`;
      const t2 = await insertTransaction(tx, h.accountId, h.rawPayloadId);
      await tx`update public.transactions set category_id = ${b}, category_source = 'manual' where id = ${t2}`;
      const conn = await insertConnection(tx);
      await insertTransaction(tx, await insertAccount(tx, conn), await insertRawPayload(tx, conn));
      await pair(tx, a); await pair(tx, a, "TYTUL S2"); await pair(tx, b);
      const before = await transactionsImage(tx);
      await become(tx, "authenticated", h.memberId);
      expect(await add(tx, "Nowa S2 wymyślona")).toMatchObject({ refused: false });
      expect(await rename(tx, a, "Przemianowana S2 wymyślona")).toMatchObject({ refused: false });
      expect(await deactivate(tx, a, x)).toMatchObject({ refused: false });
      expect(await deactivate(tx, b, null)).toMatchObject({ refused: false });
      expect(await restore(tx, a)).toMatchObject({ refused: false });
      await becomeOwner(tx);
      expect(await transactionsImage(tx)).toEqual(before);
      const [t] = await tx<{ category_id: string }[]>`select category_id from public.transactions where id = ${h.transactionId}`;
      expect(t!.category_id, "a transaction keeps its (now inactive/moved-from) category").toBe(a);
    });
  });
});

// ---------------------------------------------------------------------------
// Behaviour the spec leaves open — reported, asserted only where the spec speaks
// ---------------------------------------------------------------------------

describe("unspecified edges (reported)", () => {
  it("FH006 for an unknown id on rename, deactivate, restore", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await member(tx);
      await become(tx, "authenticated", h.memberId);
      const missing = crypto.randomUUID();
      expect((await rename(tx, missing, "Cokolwiek")).code).toBe("FH006");
      expect((await deactivate(tx, missing, null)).code).toBe("FH006");
      expect((await restore(tx, missing)).code).toBe("FH006");
    });
  });

  it("an invalid colour group is refused on add", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await member(tx);
      await become(tx, "authenticated", h.memberId);
      const r = await add(tx, "Zły kolor wymyślony", "fioletowy");
      expect(r.refused).toBe(true);
    });
  });
});

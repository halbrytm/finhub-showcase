/**
 * #180 S1 (T6), verifier: "Zapomnij" deletes a category's merchant pairs only when their count equals the
 * count the sheet showed; on a mismatch nothing changes and the database refuses with FH012.
 *
 * Single-session cases run in transactions that are always rolled back. The two-session races need
 * committed rows: each builds an invented fixture, commits it, and deletes it afterwards (then checks
 * nothing of it is left). The "exactly as today" check runs the previous function body
 * (20261003160000) as a session-local pg_temp copy on the same fixture — never a schema change.
 * Every value is invented.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";
import {
  attempt, become, becomeOwner, connect, createUser, inRolledBackTransaction, provision, seedHousehold,
} from "../rls/support.ts";

let sql: Sql;
beforeAll(async () => { sql = await connect(); }, 30_000);
afterAll(async () => { if (sql) await sql.end({ timeout: 5 }); });

const tag = () => crypto.randomUUID();
async function category(tx: TransactionSql | Sql, own = false): Promise<string> {
  const [row] = await tx<{ id: string }[]>`insert into public.categories (name, is_own_transfer)
    values (${`Invented 180 ${tag()}`}, ${own}) returning id`;
  return row!.id;
}
async function pairs(tx: TransactionSql | Sql, categoryId: string, n: number, prefix = "INVENTED 180"): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const [row] = await tx<{ id: string }[]>`insert into public.merchant_categories (merchant_key, category_id, origin)
      values (${`${prefix} ${tag()}`}, ${categoryId}, 'import') returning id`;
    ids.push(row!.id);
  }
  return ids;
}
async function image(tx: TransactionSql | Sql, categoryId: string) {
  const [row] = await tx<{ active: boolean; pairs: string[] }[]>`
    select c.active,
      (select coalesce(array_agg(m.id::text order by m.id), '{}') from public.merchant_categories m where m.category_id = c.id) as pairs
    from public.categories c where c.id = ${categoryId}`;
  return row!;
}
const forget = (tx: TransactionSql, id: string, shown: number | null) =>
  attempt(tx, (sp) => sp`select public.deactivate_category(${id}::uuid, null::uuid, true, ${shown}::integer)`);

describe("S1 in one session", () => {
  it("shown 3, now 5 → FH012: zero pairs deleted, category still active", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const x = await category(tx);
      await pairs(tx, x, 3);
      // Two more taught after the sheet opened.
      await pairs(tx, x, 2);
      const before = await image(tx, x);
      expect(before.pairs).toHaveLength(5);
      await become(tx, "authenticated", h.memberId);
      const outcome = await forget(tx, x, 3);
      expect(outcome.code).toBe("FH012");
      await becomeOwner(tx);
      expect(await image(tx, x)).toEqual(before);
    });
  });

  it("shown 5, now 3 (two moved away meanwhile) → FH012 too: the list the member agreed to is not the list", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const x = await category(tx);
      const y = await category(tx);
      const ids = await pairs(tx, x, 5);
      await become(tx, "authenticated", h.memberId);
      // The other member moves two pairs out on Sprzedawcy.
      await tx`select public.set_pair_category(${ids[0]!}::uuid, ${y}::uuid)`;
      await tx`select public.set_pair_category(${ids[1]!}::uuid, ${y}::uuid)`;
      expect((await forget(tx, x, 5)).code).toBe("FH012");
      await becomeOwner(tx);
      expect(await image(tx, x)).toEqual({ active: true, pairs: ids.slice(2).sort() });
    });
  });

  it("count matches → deactivated and exactly its pairs deleted; other categories' pairs untouched", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const x = await category(tx);
      const other = await category(tx);
      await pairs(tx, x, 3);
      const kept = await pairs(tx, other, 2);
      await become(tx, "authenticated", h.memberId);
      expect((await forget(tx, x, 3)).refused).toBe(false);
      await becomeOwner(tx);
      expect(await image(tx, x)).toEqual({ active: false, pairs: [] });
      expect(await image(tx, other)).toEqual({ active: true, pairs: kept.sort() });
    });
  });

  it("matching count deletes exactly as the previous function did: same rows, same activity log", async () => {
    const previous = (() => {
      const file = fileURLToPath(new URL("../../supabase/migrations/20261003160000_deactivate_category_explicit_forget.sql", import.meta.url));
      const text = readFileSync(file, "utf8");
      const open = text.indexOf("as $$") + "as $$".length;
      return text.slice(open, text.indexOf("$$;", open));
    })();
    const run = async (useOld: boolean) => inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const x = await category(tx);
      await pairs(tx, x, 4, "INVENTED 180 SAME");
      if (useOld) {
        await tx.unsafe(`create function pg_temp.deactivate_old(p_id uuid, p_move_to_id uuid, p_forget boolean)
          returns void language plpgsql security invoker set search_path = '' as $old$${previous}$old$`);
      }
      const max = (await tx<{ max: string }[]>`select coalesce(max(id), 0)::text as max from public.activity_log`)[0]!.max;
      await become(tx, "authenticated", h.memberId);
      if (useOld) await tx`select pg_temp.deactivate_old(${x}::uuid, null::uuid, true)`;
      else await tx`select public.deactivate_category(${x}::uuid, null::uuid, true, 4)`;
      await becomeOwner(tx);
      const log = await tx<{ actor: string; entity: string; action: string; field: string | null; old_key: string | null; new_value: unknown; source: string }[]>`
        select actor::text, entity, action, field, old_value->>'merchant_key' as old_key, new_value, source
          from public.activity_log where id > ${max}::bigint order by entity, action, field nulls first, old_value->>'merchant_key'`;
      return {
        image: await image(tx, x),
        // Ids differ between runs; the merchant keys are random too, so compare shape and count.
        log: log.map((l) => ({ ...l, actor: l.actor === h.memberId ? "member" : l.actor, old_key: l.old_key === null ? null : "key" })),
      };
    });
    const now = await run(false);
    const before = await run(true);
    expect(now.image).toEqual({ active: false, pairs: [] });
    expect(now).toEqual(before);
  });

  it("an old client's call (no count) and a negative count refuse with FH012 and delete nothing", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const x = await category(tx);
      await pairs(tx, x, 2);
      const before = await image(tx, x);
      await become(tx, "authenticated", h.memberId);
      expect((await attempt(tx, (sp) => sp`select public.deactivate_category(${x}::uuid, null::uuid, true)`)).code).toBe("FH012");
      expect((await forget(tx, x, null)).code).toBe("FH012");
      expect((await forget(tx, x, -1)).code).toBe("FH012");
      expect((await forget(tx, x, -2)).code).toBe("FH012");
      await becomeOwner(tx);
      expect(await image(tx, x)).toEqual(before);
    });
  });

  it("no pairs, shown 0 → deactivates; no pairs, count absent → FH012 (nothing is forgotten unchecked)", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const x = await category(tx);
      const y = await category(tx);
      await become(tx, "authenticated", h.memberId);
      expect((await forget(tx, x, 0)).refused).toBe(false);
      expect((await forget(tx, y, null)).code).toBe("FH012");
      await becomeOwner(tx);
      expect((await image(tx, x)).active).toBe(false);
      expect((await image(tx, y)).active).toBe(true);
    });
  });

  it("forget = false is unchanged: FH011 with pairs whatever count is sent; without pairs it deactivates whatever count", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const paired = await category(tx);
      await pairs(tx, paired, 2);
      const before = await image(tx, paired);
      const empty = await category(tx);
      const empty2 = await category(tx);
      await become(tx, "authenticated", h.memberId);
      for (const shown of [2, 0, null, 7]) {
        expect((await attempt(tx, (sp) => sp`select public.deactivate_category(${paired}::uuid, null::uuid, false, ${shown}::integer)`)).code, String(shown)).toBe("FH011");
        expect((await attempt(tx, (sp) => sp`select public.deactivate_category(${paired}::uuid, null::uuid, null::boolean, ${shown}::integer)`)).code, String(shown)).toBe("FH011");
      }
      expect((await attempt(tx, (sp) => sp`select public.deactivate_category(${empty}::uuid, null::uuid, false, 5)`)).refused).toBe(false);
      expect((await attempt(tx, (sp) => sp`select public.deactivate_category(${empty2}::uuid, null::uuid, false)`)).refused).toBe(false);
      await becomeOwner(tx);
      expect(await image(tx, paired)).toEqual(before);
      expect((await image(tx, empty)).active).toBe(false);
      expect((await image(tx, empty2)).active).toBe(false);
    });
  });

  it("Przenieś is unchanged by the count: pairs move to the target; FH005 still guards the target", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const x = await category(tx);
      const target = await category(tx);
      const ids = await pairs(tx, x, 3);
      await become(tx, "authenticated", h.memberId);
      expect((await attempt(tx, (sp) => sp`select public.deactivate_category(${x}::uuid, ${x}::uuid, false, 3)`)).code).toBe("FH005");
      expect((await attempt(tx, (sp) => sp`select public.deactivate_category(${x}::uuid, ${target}::uuid, false, 99)`)).refused).toBe(false);
      await becomeOwner(tx);
      expect(await image(tx, x)).toEqual({ active: false, pairs: [] });
      expect(await image(tx, target)).toEqual({ active: true, pairs: ids.sort() });
    });
  });

  it("the other member merging another category into this one (Przenieś do X) between open and Zapomnij → FH012", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const x = await category(tx);
      const y = await category(tx);
      await pairs(tx, x, 3);
      await pairs(tx, y, 2);
      await become(tx, "authenticated", h.memberId);
      expect((await attempt(tx, (sp) => sp`select public.deactivate_category(${y}::uuid, ${x}::uuid, false, 2)`)).refused).toBe(false);
      expect((await forget(tx, x, 3)).code).toBe("FH012");
      await becomeOwner(tx);
      expect(await image(tx, x)).toMatchObject({ active: true });
      expect((await image(tx, x)).pairs).toHaveLength(5);
    });
  });

  it("the other member already forgot the category (count now 0) → the second Zapomnij with 3 refuses FH012", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const x = await category(tx);
      await pairs(tx, x, 3);
      await become(tx, "authenticated", h.memberId);
      expect((await forget(tx, x, 3)).refused).toBe(false);
      expect((await forget(tx, x, 3)).code).toBe("FH012");
      await becomeOwner(tx);
      expect(await image(tx, x)).toEqual({ active: false, pairs: [] });
    });
  });

  it("access is unchanged: anon 42501, a non-member and an aal1 member delete nothing", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const x = await category(tx);
      await pairs(tx, x, 2);
      const before = await image(tx, x);
      await become(tx, "anon", null);
      expect((await forget(tx, x, 2)).code).toBe("42501");
      await becomeOwner(tx);
      await become(tx, "authenticated", h.outsiderId);
      await forget(tx, x, 2);
      await becomeOwner(tx);
      await become(tx, "authenticated", h.memberId, "aal1");
      await forget(tx, x, 2);
      await becomeOwner(tx);
      expect(await image(tx, x)).toEqual(before);
    });
  });

  it("signatures: only deactivate_category(uuid,uuid,boolean,integer) exists; invoker, member-only", async () => {
    const rows = await sql<{ sig: string; secdef: boolean; anon: boolean; member: boolean; config: string[] | null }[]>`
      select p.oid::regprocedure::text as sig, p.prosecdef as secdef, p.proconfig as config,
        has_function_privilege('anon', p.oid, 'EXECUTE') as anon, has_function_privilege('authenticated', p.oid, 'EXECUTE') as member
        from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'deactivate_category'`;
    expect(rows).toEqual([{ sig: "deactivate_category(uuid,uuid,boolean,integer)", secdef: false, anon: false, member: true, config: ['search_path=""'] }]);
  });
});

// ---- two sessions, committed fixtures ------------------------------------------------------------

type F = { a: string; b: string; x: string; y: string; xPairs: string[]; keyPrefix: string };
async function fixture(): Promise<F> {
  return sql.begin(async (tx) => {
    const a = await createUser(tx, "s180-a");
    const b = await createUser(tx, "s180-b");
    await provision(tx, a); await provision(tx, b);
    const x = await category(tx);
    const y = await category(tx);
    const keyPrefix = `INVENTED 180 RACE ${tag()}`;
    const xPairs = await pairs(tx, x, 3, keyPrefix);
    await pairs(tx, y, 2, keyPrefix);
    return { a, b, x, y, xPairs, keyPrefix };
  });
}
async function cleanup(f: F) {
  await sql.begin(async (tx) => {
    await tx`delete from public.merchant_categories where merchant_key like ${`${f.keyPrefix}%`}`;
    await tx`delete from public.categories where id in (${f.x}, ${f.y})`;
    await tx`delete from public.activity_log where actor in (${f.a}, ${f.b}) or entity_id in (${f.x}, ${f.y})
      or old_value ->> 'merchant_key' like ${`${f.keyPrefix}%`} or new_value ->> 'merchant_key' like ${`${f.keyPrefix}%`}`;
    await tx`delete from public.member_seen where user_id in (${f.a}, ${f.b})`;
    await tx`delete from public.household_members where user_id in (${f.a}, ${f.b})`;
    await tx`delete from auth.users where id in (${f.a}, ${f.b})`;
  });
  const [left] = await sql<{ n: number }[]>`select (
      (select count(*) from public.categories where id in (${f.x}, ${f.y}))
    + (select count(*) from public.merchant_categories where merchant_key like ${`${f.keyPrefix}%`})
    + (select count(*) from auth.users where id in (${f.a}, ${f.b})))::int as n`;
  if (left!.n !== 0) throw new Error(`fixture cleanup left ${left!.n} rows`);
}
async function withFixture(body: (f: F, s1: Sql, s2: Sql) => Promise<void>) {
  const f = await fixture();
  const s1 = await connect(), s2 = await connect();
  try { await body(f, s1, s2); }
  finally { await s1.end({ timeout: 5 }); await s2.end({ timeout: 5 }); await cleanup(f); }
}
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
const codeOr = <T>(p: Promise<T>) => p.then(() => null, (e: { code?: string }) => e.code ?? "no code");

describe("S1 across two sessions (the other member acts while the sheet is open)", () => {
  it("B's merge into X is open when A's Zapomnij (shown 3) runs: A waits, then FH012; all 5 pairs kept on active X", async () => {
    await withFixture(async (f, s1, s2) => {
      let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
      let moved!: () => void; const didMove = new Promise<void>((r) => { moved = r; });
      const merge = s1.begin(async (tx) => {
        await become(tx, "authenticated", f.b);
        await tx`select public.deactivate_category(${f.y}::uuid, ${f.x}::uuid, false, 2)`;
        moved(); await gate;
      });
      await didMove;
      const zapomnij = codeOr(s2.begin(async (tx) => {
        await become(tx, "authenticated", f.a);
        await tx`select public.deactivate_category(${f.x}::uuid, null::uuid, true, 3)`;
      }));
      try {
        expect(await Promise.race([zapomnij.then(() => "settled"), delay(150).then(() => "waiting")])).toBe("waiting");
      } finally { release(); }
      await merge;
      expect(await zapomnij).toBe("FH012");
      expect(await image(sql, f.x)).toMatchObject({ active: true });
      expect((await image(sql, f.x)).pairs).toHaveLength(5);
    });
  }, 20_000);

  it("A's Zapomnij (shown 3) holds the lock; B's merge into X waits and is then refused (X inactive): only X's own 3 go", async () => {
    await withFixture(async (f, s1, s2) => {
      let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
      let done!: () => void; const didForget = new Promise<void>((r) => { done = r; });
      const zapomnij = s1.begin(async (tx) => {
        await become(tx, "authenticated", f.a);
        await tx`select public.deactivate_category(${f.x}::uuid, null::uuid, true, 3)`;
        done(); await gate;
      });
      await didForget;
      const merge = codeOr(s2.begin(async (tx) => {
        await become(tx, "authenticated", f.b);
        await tx`select public.deactivate_category(${f.y}::uuid, ${f.x}::uuid, false, 2)`;
      }));
      try {
        expect(await Promise.race([merge.then(() => "settled"), delay(150).then(() => "waiting")])).toBe("waiting");
      } finally { release(); }
      await zapomnij;
      expect(await merge).toBe("FH005");
      expect(await image(sql, f.x)).toEqual({ active: false, pairs: [] });
      expect((await image(sql, f.y)).pairs).toHaveLength(2);
    });
  }, 20_000);

  it("B moves a merchant into X on Sprzedawcy (set_pair_category) while A's Zapomnij (shown 3) waits → FH012, it is kept", async () => {
    await withFixture(async (f, s1, s2) => {
      let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
      let taught!: () => void; const didTeach = new Promise<void>((r) => { taught = r; });
      const [moving] = await sql<{ id: string; merchant_key: string }[]>`select id, merchant_key from public.merchant_categories where category_id = ${f.y} limit 1`;
      const key = moving!.merchant_key;
      const teach = s1.begin(async (tx) => {
        await become(tx, "authenticated", f.b);
        await tx`select public.set_pair_category(${moving!.id}::uuid, ${f.x}::uuid)`;
        taught(); await gate;
      });
      // A failed write must not leave this test waiting forever (and its fixture behind).
      teach.catch(() => taught());
      await didTeach;
      const zapomnij = codeOr(s2.begin(async (tx) => {
        await become(tx, "authenticated", f.a);
        await tx`select public.deactivate_category(${f.x}::uuid, null::uuid, true, 3)`;
      }));
      try {
        expect(await Promise.race([zapomnij.then(() => "settled"), delay(150).then(() => "waiting")])).toBe("waiting");
      } finally { release(); }
      await teach;
      expect(await zapomnij).toBe("FH012");
      const [row] = await sql<{ category_id: string }[]>`select category_id from public.merchant_categories where merchant_key = ${key}`;
      expect(row?.category_id).toBe(f.x);
      expect((await image(sql, f.x))).toMatchObject({ active: true });
      expect((await image(sql, f.x)).pairs).toHaveLength(4);
    });
  }, 20_000);
});

/** Fix #49: an unchosen forget must never erase remembered merchants. Invented fixtures only. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";
import { attempt, become, becomeOwner, connect, inRolledBackTransaction, seedHousehold } from "../rls/support.ts";

let sql: Sql;
beforeAll(async () => { sql = await connect(); });
afterAll(async () => { if (sql) await sql.end({ timeout: 5 }); });

const name = () => `Invented Fix49 ${crypto.randomUUID()}`;
async function category(tx: TransactionSql, own = false) {
  const [row] = await tx<{ id: string }[]>`insert into public.categories (name, is_own_transfer)
    values (${name()}, ${own}) returning id`;
  return row!.id;
}
async function pair(tx: TransactionSql, id: string) {
  const [row] = await tx<{ id: string }[]>`insert into public.merchant_categories
    (merchant_key, category_id, origin) values (${name()}, ${id}, 'import') returning id`;
  return row!.id;
}
async function image(tx: TransactionSql, id: string) {
  const [row] = await tx<{ active: boolean; pairs: { id: string; category_id: string }[] }[]>`
    select c.active,
      (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'category_id', m.category_id) order by m.id), '[]')
       from public.merchant_categories m where m.category_id = c.id) as pairs
    from public.categories c where c.id = ${id}`;
  return row!;
}
// #180 S1 re-expression: the fourth argument is the pair count the sheet showed (null: not sent).
const deactivate = (tx: TransactionSql, id: string, target: string | null, forget: boolean | null, shown: number | null = null) =>
  attempt(tx, (sp) => sp`select public.deactivate_category(${id}, ${target}, ${forget}, ${shown}::integer)`);

describe("fix #49 explicit forget at the database", () => {
  for (const forget of [false, null] as const) {
    it(`FH011 preserves a paired category when forget is ${String(forget)}`, async () => {
      await inRolledBackTransaction(sql, async (tx) => {
        const h = await seedHousehold(tx);
        const id = await category(tx);
        await pair(tx, id);
        const before = await image(tx, id);
        await become(tx, "authenticated", h.memberId);
        const outcome = await deactivate(tx, id, null, forget);
        expect(outcome.code).toBe("FH011");
        await becomeOwner(tx);
        expect(await image(tx, id)).toEqual(before);
      });
    });
  }

  it("deactivates with null target and forget=false only if there are no pairs", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const id = await category(tx);
      await become(tx, "authenticated", h.memberId);
      expect((await deactivate(tx, id, null, false)).refused).toBe(false);
      await becomeOwner(tx);
      expect(await image(tx, id)).toEqual({ active: false, pairs: [] });
    });
  });

  it("forget=true deletes all pairs and deactivates", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const id = await category(tx);
      await pair(tx, id); await pair(tx, id);
      await become(tx, "authenticated", h.memberId);
      expect((await deactivate(tx, id, null, true, 2)).refused).toBe(false);
      await becomeOwner(tx);
      expect(await image(tx, id)).toEqual({ active: false, pairs: [] });
    });
  });

  it("a valid move preserves pairs and FH005 refuses self or inactive targets without changes", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const source = await category(tx);
      const target = await category(tx);
      const inactive = await category(tx);
      await tx`update public.categories set active = false where id = ${inactive}`;
      const pairId = await pair(tx, source);
      const before = await image(tx, source);
      await become(tx, "authenticated", h.memberId);
      for (const bad of [source, inactive, crypto.randomUUID()]) {
        expect((await deactivate(tx, source, bad, false)).code).toBe("FH005");
      }
      await becomeOwner(tx);
      expect(await image(tx, source)).toEqual(before);
      await become(tx, "authenticated", h.memberId);
      expect((await deactivate(tx, source, target, false)).refused).toBe(false);
      await becomeOwner(tx);
      expect((await image(tx, source)).active).toBe(false);
      expect((await image(tx, target)).pairs.map((p) => p.id)).toContain(pairId);
    });
  });

  it("own-transfer refusal 23514 rolls back pair writes, both forget and move", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const own = await category(tx, true);
      const target = await category(tx);
      await pair(tx, own);
      const before = await image(tx, own);
      await become(tx, "authenticated", h.memberId);
      expect((await deactivate(tx, own, null, true, 1)).code).toBe("23514");
      expect((await deactivate(tx, own, target, false)).code).toBe("23514");
      await becomeOwner(tx);
      expect(await image(tx, own)).toEqual(before);
      expect((await image(tx, target)).pairs).toEqual([]);
    });
  });

  it("old two-argument function is absent and anon cannot execute the new one", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = await seedHousehold(tx);
      const id = await category(tx);
      const [privileges] = await tx<{ old: string | null; anon: boolean; member: boolean }[]>`
        select to_regprocedure('public.deactivate_category(uuid,uuid)')::text as old,
          has_function_privilege('anon', 'public.deactivate_category(uuid,uuid,boolean,integer)', 'EXECUTE') as anon,
          has_function_privilege('authenticated', 'public.deactivate_category(uuid,uuid,boolean,integer)', 'EXECUTE') as member`;
      expect(privileges).toEqual({ old: null, anon: false, member: true });
      await become(tx, "anon", null);
      expect((await deactivate(tx, id, null, true, 0)).code).toBe("42501");
      await becomeOwner(tx);
      expect((await image(tx, id)).active).toBe(true);
      // The fixture household member is deliberately not used for this privilege assertion.
      expect(h.memberId).toBeTruthy();
    });
  });
});

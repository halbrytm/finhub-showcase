/**
 * #129 B4b part 1 — `budget_create_plan` called straight, as each application role, inside a transaction
 * that is always rolled back (nothing stays). Brief decision 5: security invoker, membership + aal2 checked
 * first (42501), revoked from public/anon, granted to authenticated; codes from BU040; one transaction.
 * Decision 4: only the current Warsaw year or the next. AC9: a caller who is not a TOTP-passed member
 * neither reads nor changes any budget data.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";
import { attempt, become, becomeOwner, connect, createUser, inRolledBackTransaction, provision } from "../rls/support.ts";
import { CUR } from "./support.ts";

let sql: Sql;
beforeAll(async () => { sql = await connect(); });
afterAll(async () => { await sql.end({ timeout: 5 }); });

const empty = { sides: [], lines: [], drobneMembers: [], items: [], nextYearRefunds: [] };
const call = (t: TransactionSql, year: number | null, plan: unknown = empty) =>
  t`select public.budget_create_plan(${year}::smallint, ${t.json(plan as never)}) as id`;
const months = (amount: number) => Array.from({ length: 12 }, () => ({ amountMinor: amount, refundMinor: 0 }));

async function people(t: TransactionSql) {
  const member = await createUser(t, "b4b1-member");
  const outsider = await createUser(t, "b4b1-outsider");
  await provision(t, member);
  const [c] = await t<{ id: string }[]>`insert into public.categories (name) values (${`Invented RPC ${crypto.randomUUID()}`}) returning id`;
  return { member, outsider, category: c!.id };
}
const plans = async (t: TransactionSql) => (await t`select count(*)::int as n from public.budget_plans`)[0]!.n as number;

describe("privileges and definer status", () => {
  it("security invoker; EXECUTE for authenticated only (not public, anon, service_role)", async () => {
    const [row] = await sql`select p.prosecdef,
        has_function_privilege('anon', p.oid, 'execute') as anon,
        has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
        has_function_privilege('service_role', p.oid, 'execute') as service_role,
        exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0) as public_exec
      from pg_proc p where p.oid = 'public.budget_create_plan(smallint, jsonb)'::regprocedure`;
    expect(row).toEqual({ prosecdef: false, anon: false, authenticated: true, service_role: false, public_exec: false });
  });
});

describe("who may call it", () => {
  for (const [label, role, who, aal] of [
    ["anon", "anon", null, "aal2"],
    ["service_role", "service_role", null, "aal2"],
    ["an authenticated non-member at aal2", "authenticated", "outsider", "aal2"],
    ["a member at aal1", "authenticated", "member", "aal1"],
  ] as const) {
    it(`${label} is refused with 42501 and no plan exists afterwards`, async () => {
      await inRolledBackTransaction(sql, async (t) => {
        const p = await people(t);
        const before = await plans(t);
        await become(t, role, who === null ? null : p[who], aal);
        const out = await attempt(t, (sp) => call(sp, CUR));
        expect(out.refused).toBe(true);
        expect(out.code).toBe("42501");
        await becomeOwner(t);
        expect(await plans(t)).toBe(before);
      });
    });
  }

  it("a member at aal2 creates a draft for the current year (control), returning its id", async () => {
    await inRolledBackTransaction(sql, async (t) => {
      const p = await people(t);
      await become(t, "authenticated", p.member);
      const out = await attempt(t, (sp) => call(sp, CUR, {
        ...empty, sides: [{ categoryId: p.category, side: "wydatki" }],
        lines: [{ kind: "category", categoryId: p.category, mode: "average", refund: null, months: months(5000) }],
      }));
      expect(out.refused, out.message ?? "").toBe(false);
      await becomeOwner(t);
      const id = out.rows[0]!.id as string;
      expect(await t`select year, status from public.budget_plans where id = ${id}`).toEqual([{ year: CUR, status: "draft" }]);
      expect(await t`select actor::text as actor from public.activity_log where entity = 'budget_plan' and entity_id = ${id}`)
        .toEqual([{ actor: p.member }]);
    });
  });
});

describe("the year rule is enforced in the database too (decision 4)", () => {
  for (const year of [CUR - 1, CUR + 2, 2000, null]) {
    it(`year ${year} → BU040, nothing written`, async () => {
      await inRolledBackTransaction(sql, async (t) => {
        const p = await people(t);
        const before = await plans(t);
        await become(t, "authenticated", p.member);
        const out = await attempt(t, (sp) => call(sp, year));
        expect(out.code).toBe("BU040");
        await becomeOwner(t);
        expect(await plans(t)).toBe(before);
      });
    });
  }
});

describe("a malformed or stale payload writes nothing (one transaction)", () => {
  const cases: [string, (c: string) => unknown, string][] = [
    ["not an object", () => [], "BU042"],
    ["a missing array", () => ({ sides: [], lines: [], drobneMembers: [], items: [] }), "BU042"],
    ["a line with 11 months", (c) => ({ ...empty, sides: [{ categoryId: c, side: "wydatki" }],
      lines: [{ kind: "category", categoryId: c, mode: "average", refund: null, months: months(1).slice(1) }] }), "BU042"],
    ["a line with 13 months", (c) => ({ ...empty, sides: [{ categoryId: c, side: "wydatki" }],
      lines: [{ kind: "category", categoryId: c, mode: "average", refund: null, months: [...months(1), { amountMinor: 1, refundMinor: 0 }] }] }), "BU042"],
    ["a next-year target that does not exist", () => ({ ...empty,
      nextYearRefunds: [{ lineId: crypto.randomUUID(), months: [{ month: 1, refundMinor: 1 }] }] }), "BU043"],
  ];
  for (const [label, plan, code] of cases) {
    it(`${label} → ${code}`, async () => {
      await inRolledBackTransaction(sql, async (t) => {
        const p = await people(t);
        const before = await plans(t);
        await become(t, "authenticated", p.member);
        const out = await attempt(t, (sp) => call(sp, CUR, plan(p.category)));
        expect(out.code).toBe(code);
        await becomeOwner(t);
        expect(await plans(t)).toBe(before);
      });
    });
  }

  it("next-year refunds: a non-refunded target → BU043; a month beyond the line's n → BU042; a hand-edited month is kept", async () => {
    await inRolledBackTransaction(sql, async (t) => {
      const p = await people(t);
      const next = (await t<{ id: string }[]>`insert into public.budget_plans (year) values (${CUR + 1}) returning id`)[0]!.id;
      await t`insert into public.budget_category_sides values (${next}, ${p.category}, 'wydatki')`;
      const line = (await t<{ id: string }[]>`insert into public.budget_lines (plan_id, kind, category_id, refunded, refund_percent, refund_delay)
        values (${next}, 'category', ${p.category}, true, 50, 2) returning id`)[0]!.id;
      await t`insert into public.budget_line_months (line_id, month, refund_minor, refund_edited)
        select ${line}, m, 9, m = 2 from generate_series(1, 12) m`;
      const c2 = (await t<{ id: string }[]>`insert into public.categories (name) values (${`Invented RPC2 ${crypto.randomUUID()}`}) returning id`)[0]!.id;
      const plainLine = (await t<{ id: string }[]>`select id from public.budget_lines where plan_id = ${next} and category_id = ${c2}`)[0]!.id;
      await become(t, "authenticated", p.member);
      const stale = await attempt(t, (sp) => call(sp, CUR, { ...empty,
        nextYearRefunds: [{ lineId: plainLine, months: [{ month: 1, refundMinor: 1 }] }] }));
      expect(stale.code).toBe("BU043");
      const beyond = await attempt(t, (sp) => call(sp, CUR, { ...empty,
        nextYearRefunds: [{ lineId: line, months: [{ month: 3, refundMinor: 1 }] }] }));
      expect(beyond.code).toBe("BU042");
      const fine = await attempt(t, (sp) => call(sp, CUR, { ...empty,
        nextYearRefunds: [{ lineId: line, months: [{ month: 1, refundMinor: 111 }, { month: 2, refundMinor: 222 }] }] }));
      expect(fine.refused, fine.message ?? "").toBe(false);
      await becomeOwner(t);
      expect((await t`select month, refund_minor::int as r from public.budget_line_months where line_id = ${line} and month <= 3 order by month`))
        .toEqual([{ month: 1, r: 111 }, { month: 2, r: 9 }, { month: 3, r: 9 }]);
    });
  });
});

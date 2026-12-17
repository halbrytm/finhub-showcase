/** V2: execute the browser test's actual cleanup on invented rows, never by launching a browser.
 * All writes (including activity_log) are rolled back; the local database is left unchanged.
 */
import { readFileSync } from "node:fs";
import postgres, { type TransactionSql } from "postgres";
import { afterAll, describe, expect, it } from "vitest";

const source = readFileSync(process.env.FINHUB_TEST_USAGE_SOURCE ?? "tests/e2e/usage-events.spec.ts", "utf8");
const admin = source.slice(source.indexOf('test("#229 A Więcej admin:'));
const cleanupBody = admin.slice(admin.indexOf("} finally {") + "} finally {".length, admin.indexOf("\n  }\n});"));
if (!cleanupBody.includes("delete from public.categories")) throw new Error("Admin cleanup not found");
const cleanup = new Function("sql", "ADV", `return (async () => { ${cleanupBody} })();`) as
  (sql: TransactionSql, names: { newCategory: string; renamed: string }) => Promise<void>;
const sql = postgres("postgresql://postgres:postgres@127.0.0.1:54322/postgres", {
  prepare: false, max: 1, onnotice: () => {},
});
afterAll(async () => { await sql.end(); });
const rollback = new Error("V2 fixture rollback");

async function rows(tx: TransactionSql, categoryId: string) {
  return {
    category: await tx`select * from public.categories where id = ${categoryId}`,
    sides: await tx`select * from public.budget_category_sides where category_id = ${categoryId} order by plan_id`,
    lines: await tx`select * from public.budget_lines where category_id = ${categoryId} order by id`,
    months: await tx`select m.* from public.budget_line_months m join public.budget_lines l on l.id=m.line_id
      where l.category_id = ${categoryId} order by m.line_id, m.month`,
  };
}

describe("usage-events V2: admin cleanup is complete and scoped", () => {
  for (const plans of [0, 2]) for (const phase of ["before-add", "added", "renamed"]) {
    it(`${plans} preceding plans, assertion failure ${phase}: no own rows, peer rows untouched`, async () => {
      await expect(sql.begin(async tx => {
        expect((await tx`select id from public.budget_plans`)).toHaveLength(0);
        const year = new Date().getUTCFullYear();
        for (let k = 0; k < plans; k++) await tx`insert into public.budget_plans (year) values (${year + k})`;
        const token = crypto.randomUUID();
        const names = { newCategory: `Invented admin ${token}`, renamed: `Invented renamed ${token}` };
        const peer = crypto.randomUUID();
        await tx`insert into public.categories (id,name,color_group) values (${peer},${names.newCategory + " peer"},'dom')`;
        const before = await rows(tx, peer);
        let own: string | undefined;
        let lineIds: string[] = [];
        const midpoint = new Error("Invented failed UI assertion");
        let caught: unknown;
        try {
          try {
            if (phase === "before-add") throw midpoint;
            own = crypto.randomUUID();
            await tx`insert into public.categories (id,name,color_group) values (${own},${names.newCategory},'dom')`;
            const initial = await rows(tx, own);
            expect(initial.sides).toHaveLength(plans);
            expect(initial.lines).toHaveLength(plans);
            expect(initial.months).toHaveLength(12 * plans);
            lineIds = initial.lines.map(line => line.id as string);
            if (phase === "renamed") await tx`update public.categories set name=${names.renamed} where id=${own}`;
            throw midpoint;
          } finally {
            await cleanup(tx, names);
          }
        } catch (error) { caught = error; }
        expect(caught).toBe(midpoint); // Cleanup must not replace the original assertion with its own failure.
        expect(await tx`select id from public.categories where name in (${names.newCategory},${names.renamed})`).toHaveLength(0);
        if (own) {
          const after = await rows(tx, own);
          for (const value of Object.values(after)) expect(value).toHaveLength(0);
          for (const id of lineIds) expect(await tx`select * from public.budget_line_months where line_id=${id}`).toHaveLength(0);
        }
        expect(await rows(tx, peer)).toEqual(before);
        expect(await tx`select id from public.budget_plans`).toHaveLength(plans);
        throw rollback;
      })).rejects.toBe(rollback);
    });
  }
});

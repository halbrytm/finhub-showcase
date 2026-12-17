/** Package 6 D races on committed rows: two members marking at once; a mark racing the item's
 * deletion. Invented data; snapshotPublic restores every public table (activity_log included). */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import postgres from "postgres";
import { fixture } from "../budget-b1/support.ts";
import { DB_URL } from "../rls/support.ts";
import { snapshotPublic } from "../support/real-household.ts";

const sql = postgres(DB_URL, { max: 6, prepare: false, onnotice: () => {} });
let restore: () => Promise<void>;
const users: string[] = [];
beforeAll(async () => { restore = await snapshotPublic(sql); });
beforeEach(async () => { await restore(); });
afterAll(async () => {
  try { await restore?.(); } finally {
    if (users.length) {
      await sql`delete from public.household_members where user_id in ${sql(users)}`;
      await sql`delete from auth.users where id in ${sql(users)}`;
    }
    await sql.end();
  }
});

type F = Awaited<ReturnType<typeof fixture>>;
async function seed(): Promise<F> {
  const f = await sql.begin((tx) => fixture(tx));
  users.push(f.member, f.second, f.outsider);
  return f;
}
const claims = (user: string) => JSON.stringify({ sub: user, role: "authenticated", aal: "aal2" });
/** One member's transaction: runs `body`, holds its locks for `holdMs`, then commits. */
function asMember(user: string, body: (tx: postgres.TransactionSql) => Promise<unknown>, holdMs = 0) {
  return sql.begin(async (tx) => {
    await tx`select set_config('request.jwt.claims', ${claims(user)}, true)`;
    await tx.unsafe("set local role authenticated");
    await body(tx);
    if (holdMs) await tx`select pg_sleep(${holdMs / 1000})`;
  }).then(() => null, (e: { code?: string }) => e.code ?? "error");
}

describe("races", () => {
  it("two members mark the same item at once: both succeed, one row, one logged insert, stamped by the first", async () => {
    const f = await seed();
    const first = asMember(f.member, (tx) => tx`select public.budget_mark_item_realised(${f.item})`, 400);
    await new Promise((r) => setTimeout(r, 100));
    const second = asMember(f.second, (tx) => tx`select public.budget_mark_item_realised(${f.item})`);
    expect(await Promise.all([first, second])).toEqual([null, null]);
    expect(await sql`select item_id, marked_by from public.budget_item_realised`).toEqual([{ item_id: f.item, marked_by: f.member }]);
    expect(await sql`select action, actor from public.activity_log where entity='budget_item_realised'`)
      .toEqual([{ action: "insert", actor: f.member }]);
  });
  it("a mark racing the item's deletion never leaves a mark on a missing item", async () => {
    for (const order of ["delete-first", "mark-first"] as const) {
      await restore();
      const g = await seed();
      const del = (hold: number) => asMember(g.second, (tx) => tx`delete from public.budget_items where id=${g.item}`, hold);
      const mark = (hold: number) => asMember(g.member, (tx) => tx`select public.budget_mark_item_realised(${g.item})`, hold);
      const results = order === "delete-first"
        ? await Promise.all([del(400), new Promise((r) => setTimeout(r, 100)).then(() => mark(0))])
        : await Promise.all([mark(400), new Promise((r) => setTimeout(r, 100)).then(() => del(0))]);
      expect(await sql`select 1 from public.budget_items where id=${g.item}`).toHaveLength(0);
      expect(await sql`select * from public.budget_item_realised`).toHaveLength(0);
      const log = (await sql`select action from public.activity_log where entity='budget_item_realised' order by id`).map((r) => r.action);
      if (order === "delete-first") {
        expect(results[0]).toBeNull();
        expect(["BU063", "23503"]).toContain(results[1]);
        expect(log).toEqual([]);
      } else {
        expect(results).toEqual([null, null]);
        expect(log).toEqual(["insert", "delete"]);
      }
    }
  });
});

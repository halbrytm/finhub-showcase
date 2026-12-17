/**
 * #129 B4b part 1 — adversarial cases beyond the criteria's happy paths: two members creating at once,
 * a created draft read back through the app's own reader (AC2), split pieces with a pinned remainder, a
 * piece pinned to another year's item, a non-PLN row in a month not yet complete, and creating next
 * year in January from a plan that lacks a line. Invented values only; snapshotPublic restores all.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { connect, dropUsers, realUser, snapshotPublic, type RealUser } from "../support/real-household.ts";
import { at, bank, budgetCounts, cat, CUR, readBack, twelve, tx, wipe, ymd } from "./support.ts";

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => { throw new Error("not used"); } }));
import { performCreatePlan } from "../../src/lib/budget/create.ts";
import { readPlanLines } from "../../src/lib/budget/data.ts";

const sql = connect();
let restore: () => Promise<void>;
let member: RealUser;
let second: RealUser;
beforeAll(async () => {
  restore = await snapshotPublic(sql);
  member = await realUser(sql, { member: true, totp: true });
  second = await realUser(sql, { member: true, totp: true });
}, 120_000);
afterAll(async () => {
  try { if (restore) await restore(); }
  finally { await dropUsers(sql, [member, second].filter(Boolean).map((u) => u.id)); await sql.end({ timeout: 5 }); }
}, 120_000);
beforeEach(async () => { await wipe(sql); }, 60_000);

const ok = (outcome: unknown) => {
  expect(outcome).toMatchObject({ ok: true });
  return (outcome as { planId: string }).planId;
};

/** A plan for `year` written as the owner, with the given sides and (category → 12 amounts) lines. */
async function ownerPlan(year: number, sides: [string, string][], lines: [string, number[]][]) {
  const [p] = await sql<{ id: string }[]>`insert into public.budget_plans (year) values (${year}) returning id`;
  for (const [c, s] of sides) await sql`insert into public.budget_category_sides values (${p!.id}, ${c}, ${s})`;
  for (const [c, amounts] of lines) {
    const [l] = await sql<{ id: string }[]>`insert into public.budget_lines (plan_id, kind, category_id) values (${p!.id}, 'category', ${c}) returning id`;
    for (let m = 1; m <= 12; m++) await sql`insert into public.budget_line_months (line_id, month, amount_minor) values (${l!.id}, ${m}, ${amounts[m - 1]!})`;
  }
  return p!.id;
}

describe("two members create the same year at once", () => {
  it("exactly one plan is made; the other gets plan-exists (or retry), never a second plan or a half-written one", async () => {
    const b = await bank(sql);
    const food = await cat(sql, "Invented Food Race");
    for (let m = 1; m <= 12; m++) await tx(sql, b, ymd(CUR - 1, m, 2), 100000, food);
    const [a, c] = await Promise.all([
      performCreatePlan(member.client, { year: CUR }, at(10)),
      performCreatePlan(second.client, { year: CUR }, at(10)),
    ]);
    const outcomes = [a, c];
    expect(outcomes.filter((o) => o.ok)).toHaveLength(1);
    const loser = outcomes.find((o) => !o.ok) as { reason: string };
    expect(["plan-exists", "retry"]).toContain(loser.reason);
    const counts = await budgetCounts(sql);
    expect({ plans: counts.plans, lines: counts.lines, months: counts.months }).toEqual({ plans: 1, lines: 1, months: 12 });
  }, 60_000);
});

describe("AC2 — a created draft read back has the amounts written", () => {
  it("readPlanLines (the app's reader) returns each line's 12 months in order with the stored amounts", async () => {
    const b = await bank(sql);
    const rent = await cat(sql, "Invented Rent Read");
    const salary = await cat(sql, "Invented Salary Read", { group: "przychody" });
    // P's plan with a last_year line so the months differ from each other.
    const prev = await ownerPlan(CUR, [[rent, "wydatki"], [salary, "przychody"]],
      [[rent, [0, 0, 0, 0, 0, 0, 0, 0, 0, 310000, 320000, 330000]], [salary, twelve(0)]]);
    await sql`update public.budget_lines set mode = 'last_year' where plan_id = ${prev} and category_id = ${rent}`;
    for (let m = 1; m <= 9; m++) await tx(sql, b, ymd(CUR, m, 1), 100000 + m * 1000, rent);
    const planId = ok(await performCreatePlan(member.client, { year: CUR + 1 }, at(10)));
    const lines = await readPlanLines(member.client as never, planId);
    const r = lines.find((l) => l.categoryId === rent)!;
    expect(r.months.map((m) => m.amountMinor)).toEqual([101000, 102000, 103000, 104000, 105000, 106000, 107000, 108000, 109000,
      310000, 320000, 330000]);
    expect(r.months.every((m) => !m.edited && !m.refundEdited && m.refundMinor === 0)).toBe(true);
    const stored = await readBack(sql, planId);
    expect(stored.lineOf(rent)?.amounts).toEqual(r.months.map((m) => m.amountMinor));
    expect(lines.find((l) => l.categoryId === salary)?.months.map((m) => m.amountMinor)).toEqual(twelve(0));
  }, 60_000);
});

describe("pieces: split remainder pinned, a part flagged, a pin to another year's item", () => {
  it("a pinned remainder and a flagged part leave the base net; the unmarked part counts in its own category", async () => {
    const Y = CUR, P = CUR - 1;
    const b = await bank(sql);
    const rent = await cat(sql, "Invented Rent Split");
    const food = await cat(sql, "Invented Food Split");
    const fun = await cat(sql, "Invented Fun Split");
    const prev = await ownerPlan(P, [[rent, "wydatki"], [food, "wydatki"], [fun, "wydatki"]],
      [[rent, twelve(0)], [food, twelve(0)], [fun, twelve(0)]]);
    const older = await ownerPlan(P - 1, [[rent, "wydatki"], [food, "wydatki"], [fun, "wydatki"]], []);
    const mkItem = async (plan: string, name: string) => sql.begin(async (t) => {
      const [i] = await t<{ id: string }[]>`insert into public.budget_items (plan_id, name, kind, category_id) values (${plan}, ${name}, 'wydatek', ${rent}) returning id`;
      await t`insert into public.budget_item_payments (item_id, month, amount_minor) values (${i!.id}, 1, 100)`;
      return i!.id;
    });
    const item = await mkItem(prev, "Invented item P");
    const olderItem = await mkItem(older, "Invented item P-1");
    // 1200 zł Rent with a 240 zł Food part and a 120 zł Fun part; the 840 zł remainder pinned, Fun flagged.
    const split = await tx(sql, b, ymd(P, 6, 15), 120000, rent);
    await sql`insert into public.transaction_split_parts (transaction_id, category_id, amount_minor, currency)
      values (${split}, ${food}, 24000, 'PLN'), (${split}, ${fun}, 12000, 'PLN')`;
    await sql`insert into public.budget_pins (transaction_id, part, item_id) values (${split}, null, ${item})`;
    await sql`insert into public.budget_one_offs (transaction_id, part) values (${split}, ${fun})`;
    // A Fun row pinned to an item of an older year's plan (§4.5: a piece may be pinned to another year's item).
    const otherYear = await tx(sql, b, ymd(P, 2, 2), 600000, fun);
    await sql`insert into public.budget_pins (transaction_id, part, item_id) values (${otherYear}, null, ${olderItem})`;
    await tx(sql, b, ymd(P, 3, 3), 120000, fun);
    const r = await readBack(sql, ok(await performCreatePlan(member.client, { year: Y }, at(10))));
    expect(r.lineOf(rent)?.amounts).toEqual(twelve(0));
    expect(r.lineOf(food)?.amounts).toEqual(twelve(2000)); // 240 zł / 12 = 20 zł
    expect(r.lineOf(fun)?.amounts).toEqual(twelve(10000)); // only the unmarked 1200 zł row: 100 zł
  }, 60_000);
});

describe("currencies", () => {
  it("a non-PLN row in a month of Y−1 not yet complete does not block creation", async () => {
    const b = await bank(sql);
    const food = await cat(sql, "Invented Food Cur");
    for (let m = 1; m <= 9; m++) await tx(sql, b, ymd(CUR, m, 2), 90000, food);
    await tx(sql, b, ymd(CUR, 10, 2), 5000, food, { currency: "EUR" }); // October: not complete on 23 Oct
    const r = await readBack(sql, ok(await performCreatePlan(member.client, { year: CUR + 1 }, at(10))));
    expect(r.lineOf(food)?.amounts).toEqual(twelve(90000));
  }, 60_000);
});

describe("next year in January from a plan with no complete month behind it", () => {
  it("with Y−1's plan present, every month comes from that plan's amounts (AC43)", async () => {
    const food = await cat(sql, "Invented Food Jan");
    await ownerPlan(CUR, [[food, "wydatki"]], [[food, [10000, 20000, 30000, 40000, 50000, 60000, 70000, 80000, 90000, 100000, 110000, 120000]]]);
    const r = await readBack(sql, ok(await performCreatePlan(member.client, { year: CUR + 1 }, at(1, 15))));
    expect(r.lineOf(food)?.amounts).toEqual(twelve(65000)); // 780 000 / 12
  }, 60_000);

  it("Y−1's plan lacks a line for an active Wydatki category: the outcome is a refusal and nothing is written", async () => {
    const food = await cat(sql, "Invented Food Jan2");
    const lone = await cat(sql, "Invented Lone Jan2"); // sided in P, but no line and not in Drobne
    await ownerPlan(CUR, [[food, "wydatki"], [lone, "wydatki"]], [[food, twelve(10000)]]);
    const before = await budgetCounts(sql);
    const outcome = await performCreatePlan(member.client, { year: CUR + 1 }, at(1, 15));
    expect(outcome.ok).toBe(false);
    // Recorded for the report: which typed reason this case gets.
    console.info("B4b1 verifier: January, Y−1 plan lacking a line →", JSON.stringify(outcome));
    expect(await budgetCounts(sql)).toEqual(before);
  }, 60_000);
});

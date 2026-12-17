/**
 * #129 Budżet B4b part 1 — creating a plan, through `performCreatePlan` under a real member session
 * (local GoTrue, password + TOTP) and the `createPlan` server action. Expected figures are worked out
 * by hand from the spec's words (§4.7: base net of Y−1's complete months, a month not yet complete from
 * Y−1's plan where it has the line, else the average of the complete months; amounts round to 10 zł),
 * never read back from the implementation.
 *
 * AC2  WHEN a member edits a draft and reloads, the system shall show the edited amounts (creation half).
 * AC10 WHEN the first plan is created, the system shall seed category sides as listed in 4.3.
 * AC42 ... the system shall record who did it and when in the activity log.
 * AC43 prefill from the base net of Y−1's complete months, Y−1's plan amount for a month not yet complete.
 * AC44 *jak w zeszłym roku*: each month from the same month of Y−1.
 * AC45 a refunded line: amount from Y−1 DBIT only, refund row from Y−1 CRDT only, p and n inherited.
 * AC46 WHEN the plan for Y is created and Y−1 has a plan, copy its sides and Drobne membership.
 * AC47 Y−1 with no plan: Drobne gathers every Wydatki category whose prefill totals under 300 zł.
 * AC48 Y−1's items copied one year on as suggestions.
 *
 * Every row is invented. The file wipes the household tables per scenario and restores the whole public
 * schema from `snapshotPublic` at the end.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { connect, dropUsers, realUser, snapshotPublic, type RealUser } from "../support/real-household.ts";
import { at, bank, budgetCounts, bulk, cat, CUR, readBack, twelve, tx, wipe, ymd } from "./support.ts";

const state = vi.hoisted(() => ({ client: null as unknown, revalidated: [] as unknown[][] }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
vi.mock("next/cache", () => ({ revalidatePath: (...args: unknown[]) => { state.revalidated.push(args); }, refresh: () => {} }));
vi.mock("next/navigation", () => ({ redirect: (path: string) => { throw new Error(`redirect:${path}`); } }));

import { performCreatePlan } from "../../src/lib/budget/create.ts";
import { readPrefillContext } from "../../src/lib/budget/data.ts";
import { createPlan } from "../../src/app/(app)/budzet/actions.ts";

const sql = connect();
let restore: () => Promise<void>;
let member: RealUser;
let aal1Member: RealUser;
let outsider: RealUser;

beforeAll(async () => {
  restore = await snapshotPublic(sql);
  member = await realUser(sql, { member: true, totp: true });
  aal1Member = await realUser(sql, { member: true, totp: false });
  outsider = await realUser(sql, { member: false, totp: true });
}, 120_000);
afterAll(async () => {
  try { if (restore) await restore(); }
  finally {
    await dropUsers(sql, [member, aal1Member, outsider].filter(Boolean).map((u) => u.id));
    await sql.end({ timeout: 5 });
  }
}, 120_000);
beforeEach(async () => { await wipe(sql); state.client = member.client; state.revalidated = []; }, 60_000);

const ok = (outcome: unknown) => {
  expect(outcome).toMatchObject({ ok: true });
  return (outcome as { planId: string }).planId;
};

// ---------------------------------------------------------------------------------------------
describe("first plan, no earlier plan (AC10, AC43, AC47, AC2, AC42)", () => {
  it("seeds sides by §4.3 (case-insensitive names), reports the missing name, prefills from Y−1, gathers Drobne", async () => {
    const Y = CUR, P = CUR - 1;
    const b = await bank(sql);
    const k = {
      salary: await cat(sql, "Invented Salary A", { group: "przychody" }),
      zus: await cat(sql, "WPŁYWY - zus"),
      odsetki: await cat(sql, "oszczędności - ODSETKI", { group: "oszczednosci" }),
      inw: await cat(sql, "OSZCZĘDNOŚCI I INW. - INNE", { group: "oszczednosci" }),
      karta: await cat(sql, "Spłata karty kredytowej", { group: "platnosci" }),
      gotowka: await cat(sql, "wypłata GOTÓWKI"),
      own: await cat(sql, "Invented Own A", { own: true }),
      groceries: await cat(sql, "Invented Groceries A", { group: "codzienne" }),
      tiny: await cat(sql, "Invented Tiny A", { group: "codzienne" }),
      empty: await cat(sql, "Invented Empty A", { group: "dom" }),
      retired: await cat(sql, "Invented Retired A", { group: "auto", active: false }),
      smallIncome: await cat(sql, "Invented Small Income A", { group: "przychody" }),
    };
    for (let m = 1; m <= 12; m++) {
      await tx(sql, b, ymd(P, m, 25), 800000, k.salary, { direction: "CRDT" });
      await tx(sql, b, ymd(P, m, 3), 123456, k.groceries);
      await tx(sql, b, ymd(P, m, 4), 300000, k.karta);
      await tx(sql, b, ymd(P, m, 6), 200000, k.own);
    }
    await tx(sql, b, ymd(P, 3, 3), 5600, k.groceries, { direction: "CRDT" });
    // Year boundaries: Jan 1 and Dec 31 of Y−1 count; the days either side do not.
    await tx(sql, b, ymd(P, 1, 1), 12000, k.groceries);
    await tx(sql, b, ymd(P, 12, 31), 12000, k.groceries);
    await tx(sql, b, ymd(Y, 1, 1), 999900, k.groceries);
    await tx(sql, b, ymd(P - 1, 12, 31), 999900, k.groceries);
    await tx(sql, b, ymd(P, 1, 10), 100000, k.zus, { direction: "CRDT" });
    await tx(sql, b, ymd(P, 2, 2), 10000, k.tiny);
    await tx(sql, b, ymd(P, 4, 4), 400000, k.retired);
    await tx(sql, b, ymd(P, 5, 5), 12000, k.smallIncome, { direction: "CRDT" });
    await tx(sql, b, ymd(P, 6, 6), 99900, null); // uncategorised
    await tx(sql, b, ymd(P, 7, 7), 777700, k.groceries, { excluded: true }); // outside totals

    const outcome = await performCreatePlan(member.client, { year: Y }, at(10));
    const planId = ok(outcome);
    expect((outcome as { missingSeedNames: string[] }).missingSeedNames).toEqual(["Nieistotne - inne"]);

    const r = await readBack(sql, planId);
    expect(r.plan).toEqual({ year: Y, status: "draft" });
    // AC10: every category has a side, retired included.
    expect(Object.fromEntries(Object.entries(k).map(([name, id]) => [name, r.sides.get(id)]))).toEqual({
      salary: "przychody", zus: "przychody", odsetki: "przychody", inw: "poza_planem", karta: "poza_planem",
      gotowka: "poza_planem", own: "poza_planem", groceries: "wydatki", tiny: "wydatki", empty: "wydatki",
      retired: "wydatki", smallIncome: "przychody",
    });
    expect(r.sides.size).toBe(Object.keys(k).length);

    // AC43 / AC2: all 12 months of Y−1 complete; average of the base net, rounded to 10 zł.
    expect(r.lineOf(k.salary)?.amounts).toEqual(twelve(800000));
    expect(r.lineOf(k.zus)?.amounts).toEqual(twelve(8000)); // 1000 zł / 12 = 83.33 zł → 80 zł
    expect(r.lineOf(k.odsetki)?.amounts).toEqual(twelve(0));
    expect(r.lineOf(k.smallIncome)?.amounts).toEqual(twelve(1000)); // a Przychody line never joins Drobne
    // (12 × 123456 − 5600 + 2 × 12000) / 12 = 124989.33 → 125000
    expect(r.lineOf(k.groceries)?.amounts).toEqual(twelve(125000));
    // AC47: Tiny (10 zł/month, 120 zł/year) and Empty (0) gather into Drobne; Drobne(m) = Σ members.
    expect(r.members).toEqual([k.tiny, k.empty].sort());
    expect(r.lineOf(null)?.amounts).toEqual(twelve(1000));
    expect(r.lineOf(k.tiny)).toBeUndefined();
    expect(r.lineOf(k.empty)).toBeUndefined();
    // AC12 / retired: no poza planem line; a retired category has no line in a new plan.
    for (const id of [k.inw, k.karta, k.gotowka, k.own, k.retired]) expect(r.lineOf(id)).toBeUndefined();
    expect(r.lines).toHaveLength(6);
    for (const l of r.lines) {
      const line = r.lineOf(l.category_id)!;
      expect(line.monthNumbers).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
      expect(line.anyEdited).toBe(false);
      expect(line.refunds).toEqual(twelve(0));
      expect(line.mode).toBe("average");
      expect(line.refunded).toBe(false);
      expect(line.currencies).toEqual(["PLN"]);
    }
    expect(r.items).toEqual([]);

    // AC42: the creation is in the activity log, by this member, now.
    const log = await sql<{ entity: string; n: number; actors: string[]; stamped: boolean }[]>`
      select entity, count(*)::int as n, array_agg(distinct actor::text) as actors,
             bool_and(at > now() - interval '5 minutes') as stamped
        from public.activity_log where entity like 'budget%' group by entity order by entity`;
    expect(log).toEqual([
      { entity: "budget_drobne", n: 2, actors: [member.id], stamped: true },
      { entity: "budget_line", n: 6, actors: [member.id], stamped: true },
      { entity: "budget_line_month", n: 72, actors: [member.id], stamped: true },
      { entity: "budget_plan", n: 1, actors: [member.id], stamped: true },
      { entity: "budget_side", n: 12, actors: [member.id], stamped: true },
    ]);
    expect(await sql`select action from public.activity_log where entity = 'budget_plan' and entity_id = ${planId}`)
      .toEqual([{ action: "insert" }]);
  }, 120_000);

  it("a pending hold counts as Miesiąc counts it; an expired hold does not", async () => {
    const Y = CUR, P = CUR - 1;
    const b = await bank(sql);
    const food = await cat(sql, "Invented Food H");
    for (let m = 1; m <= 12; m++) await tx(sql, b, ymd(P, m, 2), 100000, food);
    await tx(sql, b, ymd(P, 12, 20), 120000, food, { status: "HOLD", holdState: "pending" });
    await tx(sql, b, ymd(P, 12, 21), 600000, food, { status: "HOLD", holdState: "expired" });
    const r = await readBack(sql, ok(await performCreatePlan(member.client, { year: Y }, at(10))));
    // (1 200 000 + 120 000) / 12 = 110 000; the expired 6000 zł would make it 160 000.
    expect(r.lineOf(food)?.amounts).toEqual(twelve(110000));
  }, 60_000);
});

// ---------------------------------------------------------------------------------------------
describe("Y−1 has a plan (AC46, AC43 unfinished months, AC44, AC45, AC48, paging)", () => {
  it("copies sides, fills missing sides by the new-category rule, copies Drobne and items, prefills from both", async () => {
    const Y = CUR + 1, P = CUR; // now = P-10-23: Jan..Sep of P complete, Oct..Dec from P's plan
    const b = await bank(sql);
    const k = {
      salary: await cat(sql, "Invented Salary B", { group: "przychody" }),
      groceries: await cat(sql, "Invented Groceries B"),
      rent: await cat(sql, "Invented Rent B", { group: "dom" }),
      medical: await cat(sql, "Invented Medical B", { group: "osobiste" }),
      gift: await cat(sql, "Invented Gift B"),
      savings: await cat(sql, "Invented Savings B", { group: "oszczednosci" }),
      tiny: await cat(sql, "Invented Tiny B", { group: "codzienne" }),
      coffee: await cat(sql, "Invented Coffee B", { group: "codzienne" }),
      retiredTiny: await cat(sql, "Invented Retired Tiny B", { group: "codzienne", active: false }),
      oldRetired: await cat(sql, "Invented Old Retired B", { group: "auto", active: false }),
      bulk: await cat(sql, "Invented Bulk B", { group: "rozrywka" }),
      bulkPinned: await cat(sql, "Invented Bulk Pinned B", { group: "rozrywka" }),
      lackPlain: await cat(sql, "Invented Lacking Plain B"),
      lackIncome: await cat(sql, "Invented Lacking Income B", { group: "przychody" }),
      lackOwn: await cat(sql, "Invented Lacking Own B", { own: true }),
      own: await cat(sql, "Invented Own B", { own: true }),
    };
    // P's plan, written directly as the owner: the sides deliberately differ from the §4.3 rule
    // (Gift is Przychody, Savings poza planem) so a copy can be told from a recomputation.
    const prev = (await sql<{ id: string }[]>`insert into public.budget_plans (year) values (${P}) returning id`)[0]!.id;
    const sidesP: [string, string][] = [
      [k.salary, "przychody"], [k.groceries, "wydatki"], [k.rent, "wydatki"], [k.medical, "wydatki"],
      [k.gift, "przychody"], [k.savings, "poza_planem"], [k.tiny, "wydatki"], [k.coffee, "wydatki"],
      [k.retiredTiny, "wydatki"], [k.oldRetired, "wydatki"], [k.bulk, "wydatki"], [k.bulkPinned, "wydatki"],
      [k.own, "poza_planem"],
    ]; // lackPlain, lackIncome, lackOwn: no side in P's plan
    for (const [c, s] of sidesP) await sql`insert into public.budget_category_sides values (${prev}, ${c}, ${s})`;
    const line = async (c: string | null, amounts: number[], o: { mode?: string; refund?: [number, number]; refunds?: number[] } = {}) => {
      const id = (await sql<{ id: string }[]>`insert into public.budget_lines
        (plan_id, kind, category_id, mode, refunded, refund_percent, refund_delay)
        values (${prev}, ${c === null ? "drobne" : "category"}, ${c}, ${o.mode ?? "average"}, ${!!o.refund},
                ${o.refund?.[0] ?? null}, ${o.refund?.[1] ?? null}) returning id`)[0]!.id;
      for (let m = 1; m <= 12; m++) {
        await sql`insert into public.budget_line_months (line_id, month, amount_minor, refund_minor)
          values (${id}, ${m}, ${amounts[m - 1]!}, ${o.refunds?.[m - 1] ?? 0})`;
      }
    };
    const pad = (oct: number, nov: number, dec: number, rest = 0) => [...Array(9).fill(rest), oct, nov, dec];
    await line(k.salary, pad(900000, 900000, 900000, 1));
    await line(k.groceries, pad(150000, 150000, 300000, 1));
    await line(k.rent, pad(210000, 220000, 230000, 1), { mode: "last_year" });
    await line(k.medical, pad(50000, 50000, 50000, 1), { refund: [60, 2], refunds: pad(24000, 24000, 24000, 1) });
    await line(k.gift, twelve(0));
    await line(k.oldRetired, pad(70000, 70000, 70000));
    await line(k.bulk, twelve(0));
    await line(k.bulkPinned, twelve(0));
    await line(null, pad(5000, 5000, 5000, 1));
    for (const c of [k.tiny, k.coffee, k.retiredTiny]) await sql`insert into public.budget_drobne_members values (${prev}, ${c})`;
    const item = async (name: string, kind: string, c: string, suggestion: boolean, pays: [number, number][], refs: [number, number][]) =>
      sql.begin(async (t) => {
        const id = (await t<{ id: string }[]>`insert into public.budget_items (plan_id, name, kind, category_id, suggestion)
          values (${prev}, ${name}, ${kind}, ${c}, ${suggestion}) returning id`)[0]!.id;
        for (const [m, a] of pays) await t`insert into public.budget_item_payments (item_id, month, amount_minor) values (${id}, ${m}, ${a})`;
        for (const [m, a] of refs) await t`insert into public.budget_item_refunds (item_id, month, amount_minor) values (${id}, ${m}, ${a})`;
        return id as string;
      });
    const holiday = await item("Invented holiday", "wydatek", k.groceries, false, [[6, 200000], [7, 100000]], [[8, 50000]]);
    await item("Invented bonus", "wplyw", k.salary, true, [[12, 300000]], []);

    // P's transactions (Y−1). Complete months Jan..Sep.
    for (let m = 1; m <= 9; m++) {
      await tx(sql, b, ymd(P, m, 10), 900000, k.salary, { direction: "CRDT" });
      await tx(sql, b, ymd(P, m, 5), 100000, k.groceries);
      await tx(sql, b, ymd(P, m, 1), 200000, k.rent);
      await tx(sql, b, ymd(P, m, 7), 50000, k.medical);
    }
    const pinnedRow = await tx(sql, b, ymd(P, 7, 20), 300000, k.groceries);
    const flaggedRow = await tx(sql, b, ymd(P, 8, 20), 400000, k.groceries);
    await tx(sql, b, ymd(P, 9, 28), 10000, k.groceries, { status: "HOLD", holdState: "pending" });
    await tx(sql, b, ymd(P, 9, 27), 50000, k.groceries, { status: "HOLD", holdState: "expired" });
    await tx(sql, b, ymd(P, 6, 3), 70000, k.groceries, { excluded: true });
    // A split rent payment: 600 zł, a Groceries part of 240 zł pinned; the remainder (360 zł) stays Rent.
    const split = await tx(sql, b, ymd(P, 5, 15), 60000, k.rent);
    await sql`insert into public.transaction_split_parts (transaction_id, category_id, amount_minor, currency)
      values (${split}, ${k.groceries}, 24000, 'PLN')`;
    await tx(sql, b, ymd(P, 3, 20), 36000, k.medical, { direction: "CRDT" });
    await tx(sql, b, ymd(P, 6, 20), 36000, k.medical, { direction: "CRDT" });
    await tx(sql, b, ymd(P, 1, 15), 12000, k.gift, { direction: "CRDT" });
    await tx(sql, b, ymd(P, 2, 15), 100000, k.savings);
    await tx(sql, b, ymd(P, 1, 9), 3000, k.tiny);
    await tx(sql, b, ymd(P, 2, 9), 6000, k.coffee);
    await tx(sql, b, ymd(P, 3, 9), 7000, k.retiredTiny);
    await tx(sql, b, ymd(P, 4, 4), 80000, k.oldRetired);
    await tx(sql, b, ymd(P, 1, 12), 90000, k.lackPlain);
    await tx(sql, b, ymd(P, 2, 12), 500000, k.own);
    await tx(sql, b, ymd(P, 3, 12), 99900, null);
    await tx(sql, b, ymd(Y, 1, 2), 777700, k.groceries); // Y itself: ignored
    await tx(sql, b, ymd(P - 1, 12, 31), 888800, k.groceries); // Y−2: ignored
    // Paging: 1100 rows in one category, and 1100 more pinned (so the pins also pass 1000).
    await bulk(sql, b, P, 1100, 100, k.bulk);
    await bulk(sql, b, P, 1100, 100, k.bulkPinned);
    await sql`insert into public.budget_pins (transaction_id, part, item_id) values (${pinnedRow}, null, ${holiday})`;
    await sql`insert into public.budget_pins (transaction_id, part, item_id) values (${split}, ${k.groceries}, ${holiday})`;
    await sql`insert into public.budget_pins (transaction_id, part, item_id)
      select id, null, ${holiday} from public.transactions where category_id = ${k.bulkPinned}`;
    await sql`insert into public.budget_one_offs (transaction_id, part) values (${flaggedRow}, null)`;
    expect((await sql`select count(*)::int as n from public.budget_pins`)[0]!.n).toBe(1102);

    const outcome = await performCreatePlan(member.client, { year: Y }, at(10));
    const planId = ok(outcome);
    expect((outcome as { missingSeedNames: string[] }).missingSeedNames).toEqual([]);
    const r = await readBack(sql, planId);

    // AC46 sides: P's copied (also where they break the rule); a category P lacks gets the new-category rule.
    expect(Object.fromEntries(Object.entries(k).map(([name, id]) => [name, r.sides.get(id)]))).toEqual({
      salary: "przychody", groceries: "wydatki", rent: "wydatki", medical: "wydatki", gift: "przychody",
      savings: "poza_planem", tiny: "wydatki", coffee: "wydatki", retiredTiny: "wydatki", oldRetired: "wydatki",
      bulk: "wydatki", bulkPinned: "wydatki", lackPlain: "wydatki", lackIncome: "przychody", lackOwn: "poza_planem",
      own: "poza_planem",
    });
    // AC46 Drobne membership: P's, the retired member included.
    expect(r.members).toEqual([k.tiny, k.coffee, k.retiredTiny].sort());

    // AC43: (9 × 900 000 + 3 × 900 000) / 12
    expect(r.lineOf(k.salary)?.amounts).toEqual(twelve(900000));
    // Groceries: 9 × 1000 zł + pending hold 100 zł (pinned 3000, flagged 4000, pinned split part 240,
    // expired hold, excluded row all out) + P's plan Oct..Dec 1500+1500+3000 → 15 100 zł / 12 = 1258.33 → 1260 zł
    expect(r.lineOf(k.groceries)?.amounts).toEqual(twelve(126000));
    expect(r.lineOf(k.groceries)?.mode).toBe("average");
    // AC44: last_year mode inherited; May carries the split's remainder; Oct..Dec from P's plan.
    expect(r.lineOf(k.rent)?.mode).toBe("last_year");
    expect(r.lineOf(k.rent)?.amounts).toEqual([200000, 200000, 200000, 200000, 236000, 200000, 200000, 200000, 200000,
      210000, 220000, 230000]);
    // AC45: refunded, p and n inherited; amount from DBIT only (9×500 + 3×500)/12 = 500 zł; refund row from CRDT
    // only (2×360 + 3×240)/12 = 120 zł. A net would have given 440 zł.
    const medical = r.lineOf(k.medical)!;
    expect({ refunded: medical.refunded, p: medical.refund_percent, n: medical.refund_delay })
      .toEqual({ refunded: true, p: 60, n: 2 });
    expect(medical.amounts).toEqual(twelve(50000));
    expect(medical.refunds).toEqual(twelve(12000));
    // Gift stays a Przychody line: 120 zł / 12 = 10 zł.
    expect(r.lineOf(k.gift)?.amounts).toEqual(twelve(1000));
    // Paging: 1100 × 1 zł = 1100 zł / 12 = 91.67 → 90 zł (a cut at 1000 rows gives 80 zł).
    expect(r.lineOf(k.bulk)?.amounts).toEqual(twelve(9000));
    // Every one of 1100 rows pinned: nothing left in the base net (a pin read cut at 1000 leaves 100 zł → 10 zł).
    expect(r.lineOf(k.bulkPinned)?.amounts).toEqual(twelve(0));
    // A category P's plan never sided: average of complete months, the average again for Oct..Dec: 900/9 = 100 zł.
    expect(r.lineOf(k.lackPlain)?.amounts).toEqual(twelve(10000));
    expect(r.lineOf(k.lackIncome)?.amounts).toEqual(twelve(0));
    // Drobne (inherited, mode average): Jan 30 + Feb 60 + Mar 70 zł + P's Drobne Oct..Dec 3 × 50 zł = 310 zł / 12 → 30 zł
    expect(r.lineOf(null)?.amounts).toEqual(twelve(3000));
    expect(r.lineOf(null)?.mode).toBe("average");
    for (const id of [k.savings, k.own, k.lackOwn, k.tiny, k.coffee, k.retiredTiny, k.oldRetired]) {
      expect(r.lineOf(id)).toBeUndefined();
    }
    expect(r.lines).toHaveLength(10);
    for (const l of r.lines) {
      const ln = r.lineOf(l.category_id)!;
      expect(ln.monthNumbers).toHaveLength(12);
      expect(ln.anyEdited).toBe(false);
      if (l.category_id !== k.medical) expect(ln.refunds).toEqual(twelve(0));
    }

    // AC48: every P item copied one year on as a suggestion, payments and refunds at the same months.
    expect(r.items).toEqual([
      { name: "Invented bonus", kind: "wplyw", categoryId: k.salary, suggestion: true,
        payments: [{ month: 12, amount: 300000 }], refunds: [] },
      { name: "Invented holiday", kind: "wydatek", categoryId: k.groceries, suggestion: true,
        payments: [{ month: 6, amount: 200000 }, { month: 7, amount: 100000 }], refunds: [{ month: 8, amount: 50000 }] },
    ]);

    // P's plan is untouched.
    const p = await readBack(sql, prev);
    expect(p.lineOf(k.groceries)?.amounts).toEqual(pad(150000, 150000, 300000, 1));
    expect(p.items.map((i) => i.suggestion).sort()).toEqual([false, true]);
  }, 180_000);

  it("editing mode: after Y's own side and Drobne change, the loader reads Y's stored ones, never Y−1's", async () => {
    const Y = CUR + 1, P = CUR;
    const b = await bank(sql);
    const gift = await cat(sql, "Invented Gift E");
    const tiny = await cat(sql, "Invented Tiny E");
    const food = await cat(sql, "Invented Food E");
    const prev = (await sql<{ id: string }[]>`insert into public.budget_plans (year) values (${P}) returning id`)[0]!.id;
    await sql`insert into public.budget_category_sides values (${prev}, ${gift}, 'przychody'), (${prev}, ${tiny}, 'wydatki'),
      (${prev}, ${food}, 'wydatki')`;
    for (const c of [gift, food]) {
      const id = (await sql<{ id: string }[]>`insert into public.budget_lines (plan_id, kind, category_id) values (${prev}, 'category', ${c}) returning id`)[0]!.id;
      await sql`insert into public.budget_line_months (line_id, month) select ${id}, m from generate_series(1, 12) m`;
    }
    const dl = (await sql<{ id: string }[]>`insert into public.budget_lines (plan_id, kind) values (${prev}, 'drobne') returning id`)[0]!.id;
    await sql`insert into public.budget_line_months (line_id, month) select ${dl}, m from generate_series(1, 12) m`;
    await sql`insert into public.budget_drobne_members values (${prev}, ${tiny})`;
    await tx(sql, b, ymd(P, 1, 5), 10000, food);
    const planId = ok(await performCreatePlan(member.client, { year: Y }, at(10)));
    // Y's side for Gift moves to Wydatki; Tiny leaves Y's Drobne (both as the owner: part 2 has no RPC yet).
    await sql`update public.budget_category_sides set side = 'wydatki' where plan_id = ${planId} and category_id = ${gift}`;
    await sql`delete from public.budget_drobne_members where plan_id = ${planId} and category_id = ${tiny}`;

    const read = await readPrefillContext(member.client as never, Y, at(10));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.planId).toBe(planId);
    expect(read.sides.get(gift)).toBe("wydatki");
    expect(read.drobneMembers).toEqual([]);
    expect(read.context.categories.find((c) => c.id === gift)?.side).toBe("wydatki");
    // Y−1's pieces are still read with Y−1's sides.
    expect(read.context.previousYear.sides.get(gift)).toBe("przychody");
    expect(read.context.previousPlan?.year).toBe(P);
  }, 60_000);

  it("with no Y−1 plan but an older one, sides come from the latest earlier plan; Drobne by the 300 zł rule", async () => {
    const Y = CUR + 1, P = CUR;
    const b = await bank(sql);
    const odd = await cat(sql, "Invented Oddly Sided F"); // rule says wydatki
    const small = await cat(sql, "Invented Small F");
    const big = await cat(sql, "Invented Big F");
    const old = (await sql<{ id: string }[]>`insert into public.budget_plans (year) values (${P - 1}) returning id`)[0]!.id;
    await sql`insert into public.budget_category_sides values (${old}, ${odd}, 'przychody'), (${old}, ${small}, 'wydatki'),
      (${old}, ${big}, 'poza_planem')`;
    await tx(sql, b, ymd(P, 1, 3), 90000, odd, { direction: "CRDT" });
    await tx(sql, b, ymd(P, 2, 3), 9000, small);
    await tx(sql, b, ymd(P, 3, 3), 900000, big);
    const outcome = await performCreatePlan(member.client, { year: Y }, at(10));
    const r = await readBack(sql, ok(outcome));
    expect((outcome as { missingSeedNames: string[] }).missingSeedNames).toEqual([]);
    expect([r.sides.get(odd), r.sides.get(small), r.sides.get(big)]).toEqual(["przychody", "wydatki", "poza_planem"]);
    // Odd: (900 zł + 3 × 100 zł average) / 12 = 100 zł as a Przychody line.
    expect(r.lineOf(odd)?.amounts).toEqual(twelve(10000));
    // Small: (90 + 3 × 10) / 12 = 10 zł/month, 120 zł/year < 300 zł → Drobne.
    expect(r.members).toEqual([small]);
    expect(r.lineOf(null)?.amounts).toEqual(twelve(1000));
    expect(r.lineOf(big)).toBeUndefined();
  }, 60_000);
});

// ---------------------------------------------------------------------------------------------
describe("Y+1 already has a plan: its refunded lines' months 1..n follow Y's new amounts (AC18 via §11)", () => {
  it("recomputes months 1..n of each refunded Y+1 line, keeps hand-edited months, leaves the rest", async () => {
    const Y = CUR, P = CUR - 1, N = CUR + 1;
    const b = await bank(sql);
    const med = await cat(sql, "Invented Medical C");
    const tiny = await cat(sql, "Invented Tiny C");
    const plain = await cat(sql, "Invented Plain C");
    const salary = await cat(sql, "Invented Salary C", { group: "przychody" });
    for (let m = 1; m <= 12; m++) {
      await tx(sql, b, ymd(P, m, 8), 120000, med);
      await tx(sql, b, ymd(P, m, 9), 60000, plain);
    }
    await tx(sql, b, ymd(P, 1, 9), 12000, tiny);
    const next = (await sql<{ id: string }[]>`insert into public.budget_plans (year) values (${N}) returning id`)[0]!.id;
    await sql`insert into public.budget_category_sides values (${next}, ${med}, 'wydatki'), (${next}, ${tiny}, 'wydatki'),
      (${next}, ${plain}, 'wydatki'), (${next}, ${salary}, 'przychody')`;
    const nline = async (c: string, refund: [number, number] | null, refundValue: number, editedMonth?: [number, number]) => {
      const id = (await sql<{ id: string }[]>`insert into public.budget_lines
        (plan_id, kind, category_id, refunded, refund_percent, refund_delay)
        values (${next}, 'category', ${c}, ${!!refund}, ${refund?.[0] ?? null}, ${refund?.[1] ?? null}) returning id`)[0]!.id;
      for (let m = 1; m <= 12; m++) {
        const edited = editedMonth?.[0] === m;
        await sql`insert into public.budget_line_months (line_id, month, amount_minor, refund_minor, refund_edited)
          values (${id}, ${m}, 100000, ${edited ? editedMonth![1] : refundValue}, ${edited})`;
      }
      return id;
    };
    const medLine = await nline(med, [50, 3], 4321, [2, 777]);
    const tinyLine = await nline(tiny, [100, 1], 4444);
    const plainLine = await nline(plain, [10, 0], 1111);
    const salaryLine = await nline(salary, null, 0);
    const logBefore = (await sql`select count(*)::int as n from public.activity_log where entity like 'budget%'`)[0]!.n;

    const planId = ok(await performCreatePlan(member.client, { year: Y }, at(10)));
    const y = await readBack(sql, planId);
    expect(y.lineOf(med)?.amounts).toEqual(twelve(120000));
    expect(y.members).toEqual([tiny]); // 10 zł/month → Drobne, so Y has no Tiny line

    const after = await readBack(sql, next);
    // Med: n = 3 → months 1..3 = 50% × Y's Oct..Dec (120 000) = 60 000; month 2 hand-edited keeps 777.
    expect(after.lineOf(med)?.refunds).toEqual([60000, 777, 60000, 4321, 4321, 4321, 4321, 4321, 4321, 4321, 4321, 4321]);
    // Tiny: Y has no Tiny line → AC18's 0 for month 1.
    expect(after.lineOf(tiny)?.refunds).toEqual([0, ...Array(11).fill(4444)]);
    // n = 0 reads nothing from Y.
    expect(after.lineOf(plain)?.refunds).toEqual(twelve(1111));
    expect(after.lineOf(salary)?.refunds).toEqual(twelve(0));
    for (const c of [med, tiny, plain, salary]) expect(after.lineOf(c)?.amounts).toEqual(twelve(100000));
    expect(after.lineOf(med)?.refund_percent).toBe(50);
    void medLine; void tinyLine; void plainLine; void salaryLine;
    // Y+1 is not given a side or line by the creation of Y, and the update is logged with the member as actor.
    expect(after.sides.size).toBe(4);
    const updates = await sql<{ actor: string; field: string; entity_id: string }[]>`
      select actor::text as actor, field, entity_id from public.activity_log
       where entity = 'budget_line_month' and action = 'update' order by entity_id`;
    expect(updates.map((u) => u.entity_id).sort()).toEqual([`${medLine}:1`, `${medLine}:3`, `${tinyLine}:1`].sort());
    expect(new Set(updates.map((u) => u.actor))).toEqual(new Set([member.id]));
    expect(updates.every((u) => u.field === "refund_minor")).toBe(true);
    expect((await sql`select count(*)::int as n from public.activity_log where entity like 'budget%'`)[0]!.n).toBeGreaterThan(logBefore);
  }, 90_000);
});

// ---------------------------------------------------------------------------------------------
describe("a category added or restored between the action's read and the RPC (RPC's own category read)", () => {
  it("gets a side by the new-category rule and, if active and counted, a 12-month zero line", async () => {
    const Y = CUR, P = CUR - 1;
    const b = await bank(sql);
    const plain = await cat(sql, "Invented Plain D");
    const retired = await cat(sql, "Invented Retired D", { active: false });
    for (let m = 1; m <= 12; m++) await tx(sql, b, ymd(P, m, 4), 50000, plain);
    const late: Record<string, string> = {};
    const real = member.client;
    const racing = new Proxy(real, {
      get: (target, property) => property === "rpc"
        ? async (name: string, ...rest: unknown[]) => {
          if (name === "budget_create_plan") {
            late.plain = await cat(sql, "Invented Late D");
            late.income = await cat(sql, "Invented Late Income D", { group: "przychody" });
            late.own = await cat(sql, "Invented Late Own D", { own: true });
            late.retired = await cat(sql, "Invented Late Retired D", { active: false });
            await sql`update public.categories set active = true where id = ${retired}`;
          }
          return (target.rpc.bind(target) as (...args: unknown[]) => unknown)(name, ...rest);
        }
        : Reflect.get(target, property, target),
    }) as SupabaseClient;
    const r = await readBack(sql, ok(await performCreatePlan(racing as never, { year: Y }, at(10))));
    expect([r.sides.get(late.plain!), r.sides.get(late.income!), r.sides.get(late.own!), r.sides.get(late.retired!)])
      .toEqual(["wydatki", "przychody", "poza_planem", "wydatki"]);
    expect(r.lineOf(late.plain!)?.amounts).toEqual(twelve(0));
    expect(r.lineOf(late.plain!)?.monthNumbers).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(r.lineOf(late.income!)?.amounts).toEqual(twelve(0));
    expect(r.lineOf(late.own!)).toBeUndefined();
    expect(r.lineOf(late.retired!)).toBeUndefined(); // not active
    // Restored meanwhile: its side came with the payload, its zero line from the RPC.
    expect(r.sides.get(retired)).toBe("wydatki");
    expect(r.lineOf(retired)?.amounts).toEqual(twelve(0));
    expect(r.lineOf(plain)?.amounts).toEqual(twelve(50000));
    expect(r.sides.size).toBe(6);
  }, 60_000);
});

// ---------------------------------------------------------------------------------------------
describe("typed refusals that write nothing", () => {
  const nothing = async () => expect(await budgetCounts(sql)).toEqual({
    plans: 0, sides: 0, lines: 0, months: 0, members: 0, items: 0, payments: 0, refunds: 0, logs: 0,
  });

  it("a year other than the current Warsaw year or the next → invalid-year", async () => {
    const b = await bank(sql);
    const food = await cat(sql, "Invented Food Y");
    await tx(sql, b, ymd(CUR - 1, 3, 3), 10000, food);
    for (const input of [{ year: CUR - 1 }, { year: CUR + 2 }, { year: CUR + 0.5 }, { year: String(CUR) }, {}, null,
      { year: 2000 }, { year: Number.NaN }]) {
      expect(await performCreatePlan(member.client, input, at(10))).toEqual({ ok: false, reason: "invalid-year" });
    }
    // Warsaw is already in the next year at 23:30 UTC on 31 December: then that next year is "current".
    expect(await performCreatePlan(member.client, { year: CUR }, new Date(`${CUR}-12-31T23:30:00Z`)))
      .toEqual({ ok: false, reason: "invalid-year" });
    await nothing();
  }, 60_000);

  it("a second plan for the year → plan-exists, the first one untouched, nothing logged", async () => {
    const b = await bank(sql);
    const food = await cat(sql, "Invented Food S");
    await tx(sql, b, ymd(CUR - 1, 3, 3), 120000, food);
    const first = ok(await performCreatePlan(member.client, { year: CUR }, at(10)));
    const before = await budgetCounts(sql);
    expect(await performCreatePlan(member.client, { year: CUR }, at(10))).toEqual({ ok: false, reason: "plan-exists" });
    expect(await budgetCounts(sql)).toEqual(before);
    expect((await sql`select id from public.budget_plans`).map((p) => p.id)).toEqual([first]);
  }, 60_000);

  it("Y−1 with counted pieces in two currencies → mixed-currencies naming the months, nothing written", async () => {
    const b = await bank(sql);
    const food = await cat(sql, "Invented Food M");
    const own = await cat(sql, "Invented Own M", { own: true });
    for (let m = 1; m <= 12; m++) await tx(sql, b, ymd(CUR - 1, m, 2), 10000, food);
    await tx(sql, b, ymd(CUR - 1, 3, 9), 5000, food, { currency: "EUR" });
    await tx(sql, b, ymd(CUR - 1, 8, 9), 5000, food, { currency: "EUR" });
    await tx(sql, b, ymd(CUR - 1, 4, 9), 5000, food, { currency: "EUR", excluded: true }); // not counted
    await tx(sql, b, ymd(CUR - 1, 5, 9), 5000, own, { currency: "EUR" }); // own transfer: not counted
    expect(await performCreatePlan(member.client, { year: CUR }, at(10)))
      .toEqual({ ok: false, reason: "mixed-currencies", months: [3, 8] });
    await nothing();
  }, 60_000);

  it("Y−1 has no plan and no complete month (creating next year in January) → no-complete-months", async () => {
    const b = await bank(sql);
    const food = await cat(sql, "Invented Food J");
    await tx(sql, b, ymd(CUR, 1, 5), 10000, food);
    expect(await performCreatePlan(member.client, { year: CUR + 1 }, at(1, 15)))
      .toEqual({ ok: false, reason: "no-complete-months" });
    // 23:59 on 31 January in Warsaw (22:59 UTC): January has not ended yet.
    expect(await performCreatePlan(member.client, { year: CUR + 1 }, new Date(`${CUR}-01-31T22:59:00Z`)))
      .toEqual({ ok: false, reason: "no-complete-months" });
    await nothing();
    // 00:30 on 1 February in Warsaw (23:30 UTC on 31 January): January is complete.
    const r = await readBack(sql, ok(await performCreatePlan(member.client, { year: CUR + 1 }, new Date(`${CUR}-01-31T23:30:00Z`))));
    expect(r.lineOf(food)?.amounts).toEqual(twelve(10000)); // 100 zł in the one complete month, averaged
  }, 60_000);

  it("a failing RPC rolls back everything: a payload whose item has no payment (BU009) leaves no row behind", async () => {
    // The RPC is the one transaction: a forged payload whose last part fails must not leave a plan.
    const food = await cat(sql, "Invented Food R");
    const { error } = await member.client.rpc("budget_create_plan", {
      p_year: CUR,
      p_plan: {
        sides: [{ categoryId: food, side: "wydatki" }],
        lines: [{ kind: "category", categoryId: food, mode: "average", refund: null,
          months: twelve(0).map(() => ({ amountMinor: 1000, refundMinor: 0 })) }],
        drobneMembers: [], nextYearRefunds: [],
        items: [{ name: "Invented no-pay", kind: "wydatek", categoryId: food, payments: [], refunds: [] }],
      },
    });
    expect(error?.code).toBe("BU009");
    await nothing();
  }, 60_000);
});

// ---------------------------------------------------------------------------------------------
describe("who may create (AC9 for this write path)", () => {
  const seed = async () => {
    const b = await bank(sql);
    const food = await cat(sql, "Invented Food X");
    await tx(sql, b, ymd(CUR - 1, 3, 3), 120000, food);
  };
  const noPlan = async () => {
    const [row] = await sql<{ plans: number; logs: number }[]>`select (select count(*)::int from public.budget_plans) as plans,
      (select count(*)::int from public.activity_log where entity like 'budget%') as logs`;
    expect(row).toEqual({ plans: 0, logs: 0 });
  };

  it("a member without TOTP (aal1) and a non-member with TOTP create nothing", async () => {
    await seed();
    const a = await performCreatePlan(aal1Member.client, { year: CUR }, at(10));
    expect(a.ok).toBe(false);
    const o = await performCreatePlan(outsider.client, { year: CUR }, at(10));
    expect(o.ok).toBe(false);
    await noPlan();
    // The RPC itself, called straight with each session, refuses with 42501.
    for (const client of [aal1Member.client, outsider.client]) {
      const { error } = await client.rpc("budget_create_plan", {
        p_year: CUR, p_plan: { sides: [], lines: [], drobneMembers: [], items: [], nextYearRefunds: [] },
      });
      expect(error?.code).toBe("42501");
    }
    await noPlan();
  }, 60_000);

  it("the server action: aal1 is redirected before anything is written; a member creates and the screens revalidate", async () => {
    await seed();
    state.client = aal1Member.client;
    await expect(createPlan({ year: CUR })).rejects.toThrow(/^redirect:/);
    state.client = outsider.client;
    await expect(createPlan({ year: CUR })).rejects.toThrow(/^redirect:/);
    await noPlan();
    expect(state.revalidated).toEqual([]);
    state.client = member.client;
    const outcome = await createPlan({ year: CUR });
    expect(outcome).toMatchObject({ ok: true });
    expect(state.revalidated.length).toBeGreaterThan(0);
    expect((await sql`select year from public.budget_plans`).map((p) => p.year)).toEqual([CUR]);
    // A refused action does not revalidate.
    state.revalidated = [];
    expect(await createPlan({ year: CUR })).toEqual({ ok: false, reason: "plan-exists" });
    expect(state.revalidated).toEqual([]);
  }, 60_000);
});

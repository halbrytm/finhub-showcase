/**
 * #181 G1 (D6/P5) and G3 verifier, on the local database. Written from the criteria
 * (`.ai/work/39-pin-guard-digest-181.md` and the verifier brief):
 *
 *   G1 — `guard_budget_piece` (BU014) refuses a NEW pin on a row whose category counts in no total
 *   (`counts_in_totals = false`, e.g. „Wypłata gotówki”) exactly as it refuses own transfers, so a
 *   bulk pin skips it as the preview says („poza sumami”). Existing pins keep counting (pin wins): the
 *   trigger must not fire on unrelated updates of an existing pin row. An own-transfer row is still
 *   refused.
 *   G3 — RLS and privileges unchanged; the trigger function's mode and grants as before.
 *
 * Every case runs in a rolled-back transaction; the committed seed (b3a's fixture) is undone by
 * snapshotPublic's restore in afterAll and its users dropped. Invented values only.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";

import { attempt, becomeOwner, inRolledBackTransaction } from "../rls/support.ts";
import { dropUsers, snapshotPublic, category } from "../support/real-household.ts";
import { connection, seed, row, pin, flag, member, type Fixture } from "../budget-b3a/support.ts";
import { previewBulk } from "../../src/lib/budget/bulk-preview.ts";
import { isOutsideTotals } from "../../supabase/functions/_shared/month/net.ts";
// CZĘŚCI 3.4 (migration 20261109200600) revoked save_split and the member's split_save_requests insert: a member splits
// through save_czesci (tests/czesci-ui/split-seed.ts); the split here is a fixture, not the subject.
import { saveSplitAsMember } from "../czesci-ui/split-seed.ts";

let sql: Sql, f: Fixture, restore: (() => Promise<void>) | undefined;
beforeAll(async () => { sql = connection(); restore = await snapshotPublic(sql); f = await seed(sql); });
afterAll(async () => {
  try { await restore?.(); } finally { if (f) await dropUsers(sql, [f.member, f.second, f.outsider]); await sql?.end({ timeout: 5 }); }
});
const tx = (fn: (tx: TransactionSql) => Promise<unknown>) => inRolledBackTransaction(sql, fn);

async function refused(t: TransactionSql, fn: (sp: TransactionSql) => Promise<unknown>, code: string) {
  const result = await attempt(t, async (sp) => { await fn(sp); return []; });
  expect(result, `expected ${code}`).toMatchObject({ refused: true, code });
}
async function allowed(t: TransactionSql, fn: (sp: TransactionSql) => Promise<unknown>) {
  const result = await attempt(t, async (sp) => { await fn(sp); return []; });
  expect(result.refused, result.message ?? "").toBe(false);
}
async function pinsOf(t: TransactionSql, id: string) {
  return t`select transaction_id, part, item_id, pinned_by from public.budget_pins where transaction_id = ${id} order by part nulls first`;
}
async function flagsOf(t: TransactionSql, id: string) {
  return t`select transaction_id, part from public.budget_one_offs where transaction_id = ${id} order by part nulls first`;
}

/** A „Wypłata gotówki”-like category: counts in no total, not an own transfer, with a plan side
 * (so BU016/BU017 cannot be the reason). Created as the table owner, the only role that may. */
async function outsideCategory(t: TransactionSql): Promise<string> {
  const [c] = await t`insert into public.categories (name, color_group, is_own_transfer, counts_in_totals)
    values (${`Invented cash withdrawal ${crypto.randomUUID()}`}, 'neutral', false, false) returning id`;
  await sideWydatki(t, c!.id as string);
  return c!.id as string;
}

/** A category insert seeds plan sides by trigger; make this plan's side `wydatki` whatever it seeded. */
async function sideWydatki(t: TransactionSql, categoryId: string): Promise<void> {
  await t`insert into public.budget_category_sides values (${f.plan}, ${categoryId}, 'wydatki')
    on conflict (plan_id, category_id) do update set side = 'wydatki'`;
}

describe("G1: a new pin or flag on a row in a category outside totals is refused with BU014", () => {
  it("single pin and flag, by RPC and by direct INSERT, as a member and as postgres without the marker", () => tx(async (t) => {
    const outside = await outsideCategory(t);
    const id = await row(t, f, { categoryId: outside });
    // postgres (table owner), no carry marker: same domain checks.
    await refused(t, (sp) => sp`insert into public.budget_pins(transaction_id, item_id) values (${id}, ${f.item})`, "BU014");
    await refused(t, (sp) => sp`insert into public.budget_one_offs(transaction_id) values (${id})`, "BU014");
    await member(t, f);
    await refused(t, (sp) => pin(sp, id, f.item), "BU014");
    await refused(t, (sp) => flag(sp, id), "BU014");
    await refused(t, (sp) => sp`insert into public.budget_pins(transaction_id, item_id) values (${id}, ${f.item})`, "BU014");
    await refused(t, (sp) => sp`insert into public.budget_one_offs(transaction_id) values (${id})`, "BU014");
    await becomeOwner(t);
    expect(await pinsOf(t, id)).toHaveLength(0);
    expect(await flagsOf(t, id)).toHaveLength(0);
  }));

  it("a member's forged carry marker does not bypass BU014", () => tx(async (t) => {
    const outside = await outsideCategory(t);
    const id = await row(t, f, { categoryId: outside });
    await member(t, f);
    await t`select set_config('finhub.pair_hold', ${id}, true)`;
    await refused(t, (sp) => pin(sp, id, f.item), "BU014");
    await refused(t, (sp) => sp`insert into public.budget_pins(transaction_id, item_id) values (${id}, ${f.item})`, "BU014");
  }));

  it("the same row in a counting category is pinnable (control: the refusal is the category's flag)", () => tx(async (t) => {
    const id = await row(t, f);
    await member(t, f);
    await allowed(t, (sp) => pin(sp, id, f.item));
  }));

  it("an own-transfer row is still refused, single and bulk", () => tx(async (t) => {
    const own = await category(t as unknown as Sql, `Invented own ${crypto.randomUUID()}`, { own: true });
    await sideWydatki(t, own);
    const id = await row(t, f, { categoryId: own });
    await member(t, f);
    await refused(t, (sp) => pin(sp, id, f.item), "BU014");
    await refused(t, (sp) => flag(sp, id), "BU014");
    expect((await t`select public.budget_pin_bulk(array[${id}]::uuid[], ${f.item}) as r`)[0]!.r).toEqual({ pinned: 0, skipped: 1 });
  }));

  it("split: a part in the outside category is refused, the counting remainder is not — and the reverse", () => tx(async (t) => {
    const outside = await outsideCategory(t);
    const a = await row(t, f); // remainder counts, part outside
    const b = await row(t, f, { categoryId: outside }); // remainder outside, part counts
    await member(t, f);
    await saveSplitAsMember(t, a, f.category, [{ categoryId: outside, amountMinor: 100 }]);
    await saveSplitAsMember(t, b, outside, [{ categoryId: f.drobneCategory, amountMinor: 100 }]);
    await refused(t, (sp) => pin(sp, a, f.item, outside), "BU014");
    await allowed(t, (sp) => pin(sp, a, f.item));
    await refused(t, (sp) => pin(sp, b, f.item), "BU014");
    await allowed(t, (sp) => pin(sp, b, f.otherItem, f.drobneCategory));
  }));
});

describe("G1: a bulk write skips the row, as the preview says („poza sumami”)", () => {
  it("bulk pin: the outside row is skipped and left unpinned; the counting row is pinned", () => tx(async (t) => {
    const outside = await outsideCategory(t);
    const out = await row(t, f, { categoryId: outside });
    const ok = await row(t, f);
    await member(t, f);
    const [r] = await t`select public.budget_pin_bulk(${[out, ok]}::uuid[], ${f.item}) as r`;
    expect(r!.r).toEqual({ pinned: 1, skipped: 1 });
    expect(await pinsOf(t, out)).toHaveLength(0);
    expect(await pinsOf(t, ok)).toHaveLength(1);
  }));

  it("bulk flag: the outside row is skipped with reason poza_sumami", () => tx(async (t) => {
    const outside = await outsideCategory(t);
    const out = await row(t, f, { categoryId: outside });
    const ok = await row(t, f);
    await member(t, f);
    const [r] = await t`select public.budget_flag_bulk(${[out, ok]}::uuid[]) as r`;
    expect(r!.r).toEqual({ flagged: 1, skipped: 1, skipped_reasons: { poza_sumami: 1 } });
    expect(await flagsOf(t, out)).toHaveLength(0);
  }));

  it("the preview names the same row „poza sumami” and the same skip count the database returned", () => {
    const outside = isOutsideTotals({ categoryIsOwnTransfer: false, excludedFromTotals: false, paired: false, categoryOutsideTotals: true });
    expect(outside).toBe(true);
    const rowState = (id: string, isOutside: boolean) => ({
      id, amountMinor: 1234, direction: "DBIT" as const, currency: "PLN", split: false, categoryId: "invented-cat",
      outside: isOutside, year: 2091, pinnedItemId: null, flagged: false,
    });
    const data = { rows: [rowState("out", outside), rowState("ok", false)], sides: { "2091": { "invented-cat": "wydatki" as const } }, items: [] };
    const item = { id: "invented-item", planYear: 2091 } as unknown as Parameters<typeof previewBulk>[2];
    const p = previewBulk(data, "pin", item);
    expect(p.skipped).toEqual({ poza_sumami: 1 });
  });
});

describe("G1: existing pins stay — the guard does not fire on unrelated changes", () => {
  it("the category of a pinned row stops counting: no error, the pin and a flag elsewhere stay", () => tx(async (t) => {
    const c = await category(t as unknown as Sql, `Invented later-outside ${crypto.randomUUID()}`);
    await sideWydatki(t, c);
    const pinned = await row(t, f, { categoryId: c });
    const flagged = await row(t, f, { categoryId: c });
    await member(t, f);
    await pin(t, pinned, f.item);
    await flag(t, flagged);
    await becomeOwner(t);
    const before = await pinsOf(t, pinned);
    await allowed(t, (sp) => sp`update public.categories set counts_in_totals = false where id = ${c}`);
    expect(await pinsOf(t, pinned)).toEqual(before);
    expect(await flagsOf(t, flagged)).toHaveLength(1);
  }));

  it("updating that pin row's unrelated columns (pinned_at, pinned_by) does not raise", () => tx(async (t) => {
    const c = await category(t as unknown as Sql, `Invented later-outside ${crypto.randomUUID()}`);
    await sideWydatki(t, c);
    const id = await row(t, f, { categoryId: c });
    const flagged = await row(t, f, { categoryId: c });
    await member(t, f);
    await pin(t, id, f.item);
    await flag(t, flagged);
    await becomeOwner(t);
    await t`update public.categories set counts_in_totals = false where id = ${c}`;
    await allowed(t, (sp) => sp`update public.budget_pins set pinned_at = now() - interval '1 day', pinned_by = ${f.second} where transaction_id = ${id}`);
    await allowed(t, (sp) => sp`update public.budget_one_offs set flagged_at = now() - interval '1 day' where flagged_by = ${f.member}`);
    expect((await pinsOf(t, id))[0]!.pinned_by).toBe(f.second);
  }));

  it("updating the pinned transaction (merchant, recategorise into the outside category) keeps the pin", () => tx(async (t) => {
    const outside = await outsideCategory(t);
    const id = await row(t, f);
    await member(t, f);
    await pin(t, id, f.item);
    const before = await pinsOf(t, id);
    await allowed(t, (sp) => sp`update public.transactions set category_id = ${outside}, category_source = 'manual' where id = ${id}`);
    await becomeOwner(t);
    await allowed(t, (sp) => sp`update public.transactions set merchant_display = 'Invented renamed' where id = ${id}`);
    expect(await pinsOf(t, id)).toEqual(before);
  }));

  it("re-pinning the same item is a no-op success; moving it (RPC, bulk, or UPDATE OF item_id) is a new pin: refused, the old pin stays", () => tx(async (t) => {
    const c = await category(t as unknown as Sql, `Invented later-outside ${crypto.randomUUID()}`);
    await sideWydatki(t, c);
    const id = await row(t, f, { categoryId: c });
    await member(t, f);
    await pin(t, id, f.item);
    await becomeOwner(t);
    await t`update public.categories set counts_in_totals = false where id = ${c}`;
    const before = await pinsOf(t, id);
    await member(t, f);
    await allowed(t, (sp) => pin(sp, id, f.item));
    await refused(t, (sp) => pin(sp, id, f.otherItem), "BU014");
    const [r] = await t`select public.budget_pin_bulk(array[${id}]::uuid[], ${f.otherItem}) as r`;
    expect(r!.r).toEqual({ pinned: 0, skipped: 1 });
    await becomeOwner(t);
    await refused(t, (sp) => sp`update public.budget_pins set item_id = ${f.otherItem} where transaction_id = ${id}`, "BU014");
    expect(await pinsOf(t, id)).toEqual(before);
  }));

  it("a pending hold pinned before its category stopped counting carries its pin to the booked row", () => tx(async (t) => {
    const c = await category(t as unknown as Sql, `Invented later-outside ${crypto.randomUUID()}`);
    await sideWydatki(t, c);
    const hold = await row(t, f, { categoryId: c, status: "HOLD" });
    const booked = await row(t, f, { categoryId: c });
    await member(t, f);
    await pin(t, hold, f.item);
    await becomeOwner(t);
    await t`update public.categories set counts_in_totals = false where id = ${c}`;
    await allowed(t, (sp) => sp`select public.pair_hold(${hold}, ${booked})`);
    expect((await pinsOf(t, booked)).map((p) => p.item_id)).toEqual([f.item]);
    expect(await pinsOf(t, hold)).toHaveLength(0);
  }));
});

describe("G3: the guard function's mode, grants and triggers are as before", () => {
  it("guard_budget_piece is security invoker, search_path empty, executable by its owner only", () => tx(async (t) => {
    const [p] = await t`select p.prosecdef, p.proconfig, p.proacl::text as acl, pg_get_userbyid(p.proowner) as owner
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'guard_budget_piece'`;
    expect(p!.prosecdef).toBe(false);
    expect(p!.proconfig).toEqual(['search_path=""']);
    expect(p!.owner).toBe("postgres");
    expect(p!.acl).toBe("{postgres=X/postgres}");
    for (const role of ["anon", "authenticated", "service_role"]) {
      const [x] = await t`select has_function_privilege(${role}, 'public.guard_budget_piece()', 'execute') as ok`;
      expect(x!.ok, role).toBe(false);
    }
  }));

  it("the two guard triggers fire only on INSERT and on UPDATE OF the piece's key columns", () => tx(async (t) => {
    const rows = await t`select c.relname, pg_get_triggerdef(tg.oid) as def from pg_trigger tg join pg_class c on c.oid = tg.tgrelid
      where c.relname in ('budget_pins', 'budget_one_offs') and not tg.tgisinternal and tg.tgfoid = 'public.guard_budget_piece()'::regprocedure
      order by c.relname`;
    expect(rows.map((r) => r.def)).toEqual([
      "CREATE TRIGGER budget_one_offs_guard BEFORE INSERT OR UPDATE OF transaction_id, part ON public.budget_one_offs FOR EACH ROW EXECUTE FUNCTION guard_budget_piece()",
      "CREATE TRIGGER budget_pins_guard BEFORE INSERT OR UPDATE OF transaction_id, part, item_id ON public.budget_pins FOR EACH ROW EXECUTE FUNCTION guard_budget_piece()",
    ]);
    const onCategories = await t`select tgname from pg_trigger where tgrelid = 'public.categories'::regclass and not tgisinternal
      and tgfoid = 'public.guard_budget_piece()'::regprocedure`;
    expect(onCategories).toEqual([]);
  }));
});

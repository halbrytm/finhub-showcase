/** Acceptance expectations from AC14/15/35, §8, §11. No implementation writes. */
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import type { Sql } from "postgres";
import { become, becomeOwner, attempt } from "../rls/support.ts";
import { snapshotPublic, dropUsers } from "../support/real-household.ts";
import { connection, seed, row, member, mark, save, pair, marks, deletes, type Fixture } from "./support.ts";

let sql: Sql, f: Fixture, restore: () => Promise<void>, oldCarry: boolean;
beforeAll(() => { sql = connection(); });
beforeEach(async () => {
  restore = await snapshotPublic(sql);
  oldCarry = (await sql`select carry from private.carry_settings`)[0]!.carry;
  f = await seed(sql);
});
afterEach(async () => {
  if (restore) await restore();
  if (f) await dropUsers(sql, [f.member, f.second, f.outsider]);
  await sql`update private.carry_settings set carry=${oldCarry}`;
});
afterAll(async () => { await sql.end({ timeout: 5 }); });

for (const kind of ["pin", "flag"] as const) {
  it(`AC14 ${kind}: unsplit mark stays on remainder through split, redo and unsplit`, async () => {
    const id = await row(sql, f);
    await sql.begin(async tx => { await member(tx, f); await mark(tx, f, id, kind); });
    const before = await marks(sql, id);
    for (const parts of [[{ categoryId: f.drobneCategory, amountMinor: 100 }],
      [{ categoryId: f.freeCategory, amountMinor: 300 }], []]) {
      await sql.begin(async tx => { await member(tx, f, true); await save(tx, f, id, parts); });
      expect(await marks(sql, id)).toEqual(before);
    }
    expect(await deletes(sql, before[0]!.id)).toEqual([]);
  });

  it(`AC15 ${kind}: redo deletes and logs C, preserves D with its original stamp`, async () => {
    const id = await row(sql, f);
    await sql.begin(async tx => {
      await member(tx, f);
      await save(tx, f, id, [{ categoryId: f.drobneCategory, amountMinor: 100 }, { categoryId: f.freeCategory, amountMinor: 200 }]);
      await mark(tx, f, id, kind, f.drobneCategory);
      await mark(tx, f, id, kind, f.freeCategory);
    });
    const before = await marks(sql, id), c = before.find(m => m.part === f.drobneCategory)!;
    const d = before.find(m => m.part === f.freeCategory)!;
    await sql.begin(async tx => { await member(tx, f, true); await save(tx, f, id, [{ categoryId: f.freeCategory, amountMinor: 450 }]); });
    expect(await marks(sql, id)).toEqual([d]);
    expect(await deletes(sql, c.id)).toMatchObject([{ actor: f.second, source: "manual", old_value: { transaction_id: id, part: f.drobneCategory } }]);
    expect(await deletes(sql, c.id)).toHaveLength(1);
    expect(await deletes(sql, d.id)).toEqual([]);
    // Repeating a save must not repeat the removal log.
    await sql.begin(async tx => { await member(tx, f); await save(tx, f, id, [{ categoryId: f.freeCategory, amountMinor: 450 }]); });
    expect(await deletes(sql, c.id)).toHaveLength(1);
  });
}

type Scenario = "copied" | "off" | "manual" | "own C" | "too small" | "equal" | "zero" | "uncategorised" | "excluded" | "foreign currency";
for (const kind of ["pin", "flag"] as const) for (const scenario of ["copied", "off", "manual", "own C", "too small", "equal", "zero", "uncategorised", "excluded", "foreign currency"] as Scenario[]) {
  it(`AC35 ${kind} part C → ${scenario === "copied" || scenario === "excluded" ? "copied C" : "remainder"}: ${scenario}; twice is harmless`, async () => {
    const hold = await row(sql, f, { status: "HOLD" });
    const booked = await row(sql, f, { categoryId: scenario === "uncategorised" ? null : f.category, categorySource: "import" });
    await sql.begin(async tx => { await member(tx, f); await save(tx, f, hold, [{ categoryId: f.drobneCategory, amountMinor: 100 }]); await mark(tx, f, hold, kind, f.drobneCategory); });
    const before = (await marks(sql, hold))[0]!;
    if (scenario === "own C") await sql.begin(async tx => { await member(tx, f); await save(tx, f, booked, [{ categoryId: f.drobneCategory, amountMinor: 200 }]); });
    if (scenario === "manual") await sql`update transactions set category_source='manual' where id=${booked}`;
    if (scenario === "too small" || scenario === "equal" || scenario === "zero") await sql`update transactions set amount_minor=${scenario === "equal" ? 100 : scenario === "zero" ? 0 : 99} where id=${booked}`;
    if (scenario === "excluded") await sql`update transactions set excluded_from_totals=true where id=${booked}`;
    if (scenario === "foreign currency") await sql`update transactions set currency='EUR' where id=${booked}`;
    const enabled = scenario !== "off" && scenario !== "uncategorised";
    await sql`update private.carry_settings set carry=${enabled}`;
    await pair(sql, hold, booked);
    const expectedPart = scenario === "copied" || scenario === "excluded" ? f.drobneCategory : null;
    expect(await marks(sql, hold)).toEqual([]);
    expect(await marks(sql, booked)).toEqual([{ ...before, transaction_id: booked, part: expectedPart }]);
    expect((await sql`select hold_state,paired_with from transactions where id=${hold}`)[0]).toMatchObject({ hold_state: "paired", paired_with: booked });
    const logs = await sql`select * from activity_log where entity_id=${before.id} and action='update'`;
    expect(logs).toEqual(expect.arrayContaining([expect.objectContaining({ field: "transaction_id", old_value: hold, new_value: booked, source: "hold", actor: null })]));
    expect(await deletes(sql, before.id)).toEqual([]);
    const logCount = logs.length;
    await pair(sql, hold, booked);
    expect(await marks(sql, booked)).toEqual([{ ...before, transaction_id: booked, part: expectedPart }]);
    expect(await sql`select * from activity_log where entity_id=${before.id} and action='update'`).toHaveLength(logCount);
  });
}

for (const enabled of [true, false]) for (const incoming of ["pin", "flag"] as const) for (const existing of ["pin", "flag"] as const) {
  it(`AC35 remainder carry=${enabled}, ${incoming} vs target ${existing}: target wins, loser deleted and logged`, async () => {
    const hold = await row(sql, f, { status: "HOLD" }), booked = await row(sql, f, { categorySource: "import" });
    await sql.begin(async tx => { await member(tx, f); await mark(tx, f, hold, incoming); await mark(tx, f, booked, existing); });
    const loser = (await marks(sql, hold))[0]!, winner = await marks(sql, booked);
    await sql`update private.carry_settings set carry=${enabled}`;
    await pair(sql, hold, booked); await pair(sql, hold, booked);
    expect(await marks(sql, hold)).toEqual([]);
    expect(await marks(sql, booked)).toEqual(winner);
    expect(await deletes(sql, loser.id)).toMatchObject([{ source: "hold", actor: null, old_value: { transaction_id: hold } }]);
    expect(await deletes(sql, loser.id)).toHaveLength(1);
    expect(await deletes(sql, winner[0]!.id)).toEqual([]);
  });
}

for (const first of ["pin", "flag"] as const) for (const second of ["pin", "flag"] as const) {
  it(`AC35 off: remainder ${first} and part ${second} collide at remainder, no BU012/23505`, async () => {
    const hold = await row(sql, f, { status: "HOLD" }), booked = await row(sql, f, { categorySource: "import" });
    await sql.begin(async tx => { await member(tx, f); await save(tx, f, hold, [{ categoryId: f.drobneCategory, amountMinor: 100 }]); await mark(tx, f, hold, first); await mark(tx, f, hold, second, f.drobneCategory); });
    const before = await marks(sql, hold);
    await sql`update private.carry_settings set carry=false`;
    await pair(sql, hold, booked);
    expect(await marks(sql, hold)).toEqual([]);
    expect(await marks(sql, booked)).toEqual([{ ...before[0]!, transaction_id: booked }]);
    expect(await deletes(sql, before[1]!.id)).toMatchObject([{ source: "hold" }]);
    expect(await deletes(sql, before[1]!.id)).toHaveLength(1);
  });
}

for (const writer of ["sync", "cash"] as const) for (const amount of [301, 300, 299, 0]) {
  it(`§8 ${writer} amount ${amount}: only vanished pieces deleted; correct actor/source`, async () => {
    const id = await row(sql, f);
    if (writer === "cash") await sql`update transactions set origin='manual',account_id=null,raw_payload_id=null,entry_reference=null,booking_date=null,merchant_key=null,merchant_source=null,description_raw=null,operation_type=null where id=${id}`;
    await sql.begin(async tx => { await member(tx, f); await save(tx, f, id, [{ categoryId: f.drobneCategory, amountMinor: 100 }, { categoryId: f.freeCategory, amountMinor: 200 }]); await mark(tx, f, id, "pin", f.drobneCategory); await mark(tx, f, id, "flag", f.freeCategory); await mark(tx, f, id, "pin"); });
    const before = await marks(sql, id);
    await sql.begin(async tx => { await become(tx, writer === "cash" ? "authenticated" : "service_role", writer === "cash" ? f.second : null); await tx`update transactions set amount_minor=${amount} where id=${id}`; });
    expect(await marks(sql, id)).toEqual(amount > 300 ? before : before.filter(m => m.part === null));
    for (const m of before.filter(m => m.part !== null)) {
      const logs = await deletes(sql, m.id);
      if (amount > 300) expect(logs).toEqual([]);
      else { expect(logs).toHaveLength(1); expect(logs[0]).toMatchObject({ actor: writer === "cash" ? f.second : null, source: writer === "cash" ? "manual" : "app" }); }
    }
  });
}

it("§8 transaction deletion cascades both marks and logs each once", async () => {
  const id = await row(sql, f);
  await sql.begin(async tx => { await member(tx, f); await save(tx, f, id, [{ categoryId: f.drobneCategory, amountMinor: 100 }]); await mark(tx, f, id, "pin"); await mark(tx, f, id, "flag", f.drobneCategory); });
  const before = await marks(sql, id);
  await sql`delete from transactions where id=${id}`;
  expect(await marks(sql, id)).toEqual([]);
  for (const m of before) expect(await deletes(sql, m.id)).toHaveLength(1);
});

it("grants: cleanup only service; no service-executable function sets split_save; owners/search paths safe", async () => {
  for (const [name, service] of [["pair_hold(uuid,uuid)", true], ["budget_drop_stale_hold_marks(date)", true], ["drop_split_on_amount_change()", false], ["apply_split_save_request()", false]] as const) {
    const [p] = await sql`select prosecdef,proconfig,has_function_privilege('service_role',oid,'execute') as service,
      has_function_privilege('anon',oid,'execute') as anon,has_function_privilege('authenticated',oid,'execute') as member
      from pg_proc where oid=${`public.${name}`}::regprocedure`;
    expect(p).toMatchObject({ prosecdef: true, service, anon: false, member: false });
    expect(p!.proconfig).toContain('search_path=""');
  }
  expect(await sql`select proname from pg_proc where pronamespace='public'::regnamespace
    and has_function_privilege('service_role',oid,'execute')
    and prosrc ~* 'set_config\\s*\\(\\s*''finhub.split_save'''`).toEqual([]);
  const [owner] = await sql`select p.proowner=c.relowner and p.proowner=f.relowner as same
    from pg_proc p,pg_class c,pg_class f where p.oid='public.pair_hold(uuid,uuid)'::regprocedure
    and c.oid='public.budget_pins'::regclass and f.oid='public.budget_one_offs'::regclass`;
  expect(owner!.same).toBe(true);
  for (const role of ["anon", "authenticated"] as const) await sql.begin(async tx => {
    await become(tx, role, role === "authenticated" ? f.member : null);
    expect((await attempt(tx, sp => sp`select public.budget_drop_stale_hold_marks('2091-01-01')`)).code).toBe("42501");
    await becomeOwner(tx);
  });
});

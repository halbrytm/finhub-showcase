/** #90: expectations derived from split spec §5 and binding §6a, not SQL bodies. */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";
import { attempt, connect, inRolledBackTransaction, insertCategory, insertTransaction } from "../rls/support.ts";
import { become, becomeOwner, fixture, logs, plan, save, split, transaction, type Fixture, type Part } from "./support.ts";
import { legacySaveSplitAsOwner } from "../czesci-ui/split-seed.ts";

let sql: Sql;
beforeAll(async () => { sql = await connect(); }, 30_000);
afterAll(async () => { if (sql) await sql.end({ timeout: 5 }); });
async function run(body: (tx: TransactionSql, f: Fixture) => Promise<void>) {
  await inRolledBackTransaction(sql, async tx => { const f = await fixture(tx); await body(tx, f); });
}
async function pick(tx: TransactionSql, value: object) {
  return (await tx`select public.pick_category(${tx.json(JSON.parse(JSON.stringify(value)))}::jsonb) as answer`)[0]!.answer;
}

// Mutation is a COPY under /tmp, never an edit of a repository implementation. The copied
// function is installed only inside this rolled-back test transaction; rollback restores it.
async function mutation(tx: TransactionSql) {
  const path = process.env.FINHUB_SPLIT_MUTATION;
  if (path) {
    if (!path.startsWith("/tmp/finhub-split-verifier/")) throw Error("mutation must be outside repository");
    await tx.unsafe(readFileSync(path, "utf8"));
  }
}

describe("split-s1 AC2 eligibility", () => {
  // S3 superseded 2026-10-09 (owner): a pending hold can be split (AC1/AC2 amended, #100); a paired or expired hold
  // cannot. /cto moved "pending" out of this refusal list into the test below.
  it("accepts a pending hold (AC1 as amended)", async () => run(async (tx, f) => {
    await tx`update public.transactions set status = 'HOLD', hold_state = 'pending' where id = ${f.transactionId}`;
    await become(tx, "authenticated", f.memberId);
    const result = await attempt(tx, sp => save(sp, f, [{ categoryId: f.part, amountMinor: 1 }], f.categoryId));
    expect(result.code).toBeNull();
    expect(await split(tx, f.transactionId)).toHaveLength(1);
  }));
  for (const state of ["expired", "own current", "own remainder", "paired", "one grosz"] as const) {
    it(`refuses ${state} without changing any row`, async () => run(async (tx, f) => {
      if (state === "expired") await tx`update public.transactions set status = 'HOLD', hold_state = ${state} where id = ${f.transactionId}`;
      if (state === "own current") await tx`update public.transactions set category_id = ${f.own} where id = ${f.transactionId}`;
      if (state === "one grosz") await tx`update public.transactions set amount_minor = 1 where id = ${f.transactionId}`;
      await become(tx, "authenticated", f.memberId);
      if (state === "paired") await tx`select public.link_own_transfer_pair(${f.transactionId}::uuid, ${f.credit}::uuid)`;
      const before = await transaction(tx, f.transactionId);
      const result = await attempt(tx, sp => save(sp, f, [{ categoryId: f.part, amountMinor: 1 }], state === "own remainder" ? f.own : f.categoryId));
      expect(result.code).toBe(({ expired: "SP002", "own current": "SP004", "own remainder": "SP004", paired: "SP003", "one grosz": "SP005" })[state]);
      expect(await transaction(tx, f.transactionId)).toEqual(before);
      expect(await split(tx, f.transactionId)).toEqual([]);
    }));
  }
  it("accepts exactly two grosze, with one grosz extra; currency follows transaction", async () => run(async (tx, f) => {
    await tx`update public.transactions set amount_minor = 2, currency = 'EUR' where id = ${f.transactionId}`;
    await become(tx, "authenticated", f.memberId);
    await save(tx, f, [{ categoryId: f.part, amountMinor: 1 }]);
    expect(await split(tx, f.transactionId)).toMatchObject([{ category_id: f.part, amount_minor: "1", currency: "EUR", updated_by: f.memberId }]);
  }));
  it("unknown and null ids refuse SP001", async () => run(async (tx, f) => {
    await become(tx, "authenticated", f.memberId);
    for (const id of [null, crypto.randomUUID()]) expect((await attempt(tx, sp => legacySaveSplitAsOwner(sp as TransactionSql, id, f.categoryId, []))).code).toBe("SP001");
  }));
});

describe("split-s1 AC14 every validation", () => {
  const cases: { name: string; code: string; parts: (f: Fixture) => Part[]; remainder?: (f: Fixture) => string | null }[] = [
    { name: "sum equal", code: "SP008", parts: f => [{ categoryId: f.part, amountMinor: 100 }] },
    { name: "sum exceeds", code: "SP008", parts: f => [{ categoryId: f.part, amountMinor: 101 }] },
    { name: "zero", code: "SP007", parts: f => [{ categoryId: f.part, amountMinor: 0 }] },
    { name: "negative", code: "SP007", parts: f => [{ categoryId: f.part, amountMinor: -1 }] },
    { name: "fraction", code: "SP006", parts: f => [{ categoryId: f.part, amountMinor: 0.5 }] },
    { name: "null remainder", code: "SP009", parts: f => [{ categoryId: f.part, amountMinor: 40 }], remainder: () => null },
    { name: "duplicate part category", code: "SP010", parts: f => [{ categoryId: f.part, amountMinor: 1 }, { categoryId: f.part, amountMinor: 1 }] },
    { name: "part equals remainder", code: "SP010", parts: f => [{ categoryId: f.categoryId, amountMinor: 1 }] },
    { name: "own-transfer part", code: "SP011", parts: f => [{ categoryId: f.own, amountMinor: 1 }] },
    { name: "new inactive part", code: "SP012", parts: f => [{ categoryId: f.inactive, amountMinor: 1 }] },
    { name: "unknown category", code: "SP012", parts: () => [{ categoryId: crypto.randomUUID(), amountMinor: 1 }] },
    { name: "inactive new remainder", code: "SP012", parts: f => [{ categoryId: f.part, amountMinor: 1 }], remainder: f => f.inactive },
  ];
  for (const c of cases) it(c.name, async () => run(async (tx, f) => {
    await mutation(tx);
    await become(tx, "authenticated", f.memberId); await save(tx, f);
    const before = await split(tx, f.transactionId), rowBefore = await transaction(tx, f.transactionId), logBefore = await logs(tx, f.transactionId);
    expect((await attempt(tx, sp => save(sp, f, c.parts(f), c.remainder ? c.remainder(f) : f.categoryId))).code).toBe(c.code);
    expect(await split(tx, f.transactionId)).toEqual(before);
    expect(await transaction(tx, f.transactionId)).toEqual(rowBefore);
    expect(await logs(tx, f.transactionId)).toEqual(logBefore);
  }));
  it("saved inactive part may stay, removed inactive part cannot be re-added", async () => run(async (tx, f) => {
    await become(tx, "authenticated", f.memberId); await save(tx, f);
    await becomeOwner(tx); await tx`update public.categories set active = false where id = ${f.part}`;
    await become(tx, "authenticated", f.memberId); await save(tx, f, [{ categoryId: f.part, amountMinor: 41 }]);
    expect(await split(tx, f.transactionId)).toMatchObject([{ category_id: f.part, amount_minor: "41" }]);
    await save(tx, f, []);
    expect((await attempt(tx, sp => save(sp, f))).code).toBe("SP012");
  }));
  it("no cap: twenty distinct parts leave one grosz", async () => run(async (tx, f) => {
    const parts: Part[] = [];
    for (let i = 0; i < 20; i++) parts.push({ categoryId: await insertCategory(tx), amountMinor: 1 });
    await tx`update public.transactions set amount_minor = 21 where id = ${f.transactionId}`;
    await become(tx, "authenticated", f.memberId); await save(tx, f, parts);
    expect(await split(tx, f.transactionId)).toHaveLength(20);
  }));
  it("malformed arrays/objects/ids/strings/huge numbers refuse without writes", async () => run(async (tx, f) => {
    await become(tx, "authenticated", f.memberId);
    for (const value of [null, {}, [null], [1], [{ categoryId: f.part, amountMinor: "1" }], [{ categoryId: "bad", amountMinor: 1 }], [{ categoryId: f.part, amountMinor: 1, extra: true }], [{ categoryId: f.part, amountMinor: 1e30 }]]) {
      const result = await attempt(tx, sp => legacySaveSplitAsOwner(sp as TransactionSql, f.transactionId, f.categoryId, value));
      expect(result.refused).toBe(true);
      expect(await split(tx, f.transactionId)).toEqual([]);
    }
  }));
});

it("split-s1 AC11 injected late failure after replacing parts restores full rows, logs and cleared state", async () => run(async (tx, f) => {
  await become(tx, "authenticated", f.memberId); await save(tx, f);
  const oldParts = await split(tx, f.transactionId), oldRow = await transaction(tx, f.transactionId), oldLogs = await logs(tx, f.transactionId);
  await becomeOwner(tx);
  await tx.unsafe(`create function public.split_verifier_late_failure() returns trigger language plpgsql as $$ begin
    if not exists (select 1 from public.transaction_split_parts where transaction_id = new.id and amount_minor = 60) then raise exception 'test did not reach replaced parts'; end if;
    raise exception 'invented failure after parts replaced'; end $$`);
  await tx.unsafe(`create trigger z_split_verifier_late_failure after update on public.transactions for each row execute function public.split_verifier_late_failure()`);
  await become(tx, "authenticated", f.b);
  expect((await attempt(tx, sp => save(sp, f, [{ categoryId: f.next, amountMinor: 60 }], f.part))).message).toBe("invented failure after parts replaced");
  await becomeOwner(tx);
  expect(await split(tx, f.transactionId)).toEqual(oldParts); expect(await transaction(tx, f.transactionId)).toEqual(oldRow); expect(await logs(tx, f.transactionId)).toEqual(oldLogs);
  expect(await tx`select * from public.transaction_cleared where user_id = ${f.b} and transaction_id = ${f.transactionId}`).toEqual([]);
}));

it("split-s1 AC13 [] removes split and sets remainder category", async () => run(async (tx, f) => {
  await become(tx, "authenticated", f.memberId); await save(tx, f); await save(tx, f, [], f.next);
  expect(await split(tx, f.transactionId)).toEqual([]); expect(await transaction(tx, f.transactionId)).toMatchObject({ category_id: f.next, category_source: "manual" });
  expect((await logs(tx, f.transactionId)).filter(l => l.field === "split")).toMatchObject([{ old_value: [], new_value: [{ categoryId: f.part, amountMinor: 40 }] }, { old_value: [{ categoryId: f.part, amountMinor: 40 }], new_value: [] }]);
}));

it("split-s1 AC23 save leaves merchant memory, mixed state and every other full transaction untouched", async () => run(async (tx, f) => {
  await tx`insert into public.merchant_settings(merchant_key, is_mixed, mixed_source, always_ask) values ('INVENTED SPLIT SHOP', true, 'user', true)`;
  const memory = await tx`select * from public.merchant_categories order by id`, settings = await tx`select * from public.merchant_settings order by merchant_key`, others = await tx`select * from public.transactions where id <> ${f.transactionId} order by id`;
  await become(tx, "authenticated", f.memberId); await save(tx, f, [{ categoryId: f.part, amountMinor: 40 }], f.next); await becomeOwner(tx);
  expect(await tx`select * from public.merchant_categories order by id`).toEqual(memory); expect(await tx`select * from public.merchant_settings order by merchant_key`).toEqual(settings); expect(await tx`select * from public.transactions where id <> ${f.transactionId} order by id`).toEqual(others);
}));

it("split-s1 AC24 one parts log; category log only for changed remainder; unchanged parts cause no split log", async () => run(async (tx, f) => {
  await become(tx, "authenticated", f.memberId);
  const before = (await logs(tx, f.transactionId)).length;
  await save(tx, f);
  const first = (await logs(tx, f.transactionId)).slice(before);
  expect(first).toHaveLength(1); expect(first[0]).toMatchObject({ actor: f.memberId, entity: "transaction", entity_id: f.transactionId, field: "split", old_value: [], new_value: [{ categoryId: f.part, amountMinor: 40 }], source: "manual" }); expect(first[0]!.at).toBeInstanceOf(Date);
  await save(tx, f, [{ categoryId: f.part, amountMinor: 41 }], f.next);
  const second = (await logs(tx, f.transactionId)).slice(before + 1);
  expect(second.map(l => l.field).sort()).toEqual(["category_id", "split"]);
  expect(second.find(l => l.field === "split")).toMatchObject({ old_value: [{ categoryId: f.part, amountMinor: 40 }], new_value: [{ categoryId: f.part, amountMinor: 41 }] });
  await save(tx, f, [{ categoryId: f.part, amountMinor: 41 }], f.categoryId);
  expect((await logs(tx, f.transactionId)).slice(before + 3).map(l => l.field)).toEqual(["category_id"]);
}));

it("split-s1 AC25 same remainder clears only saver", async () => run(async (tx, f) => {
  await tx`delete from public.transaction_cleared where transaction_id = ${f.transactionId}`;
  await become(tx, "authenticated", f.memberId); await save(tx, f); await becomeOwner(tx);
  expect(await tx`select user_id from public.transaction_cleared where transaction_id = ${f.transactionId}`).toEqual([{ user_id: f.memberId }]);
  await become(tx, "authenticated", f.b); expect(await tx`select * from public.transaction_cleared where transaction_id = ${f.transactionId}`).toEqual([]);
}));

for (const role of ["authenticated", "service_role"] as const) {
  it(`split-s1 AC29 ${role} distinct category refused, same-value cash shape allowed`, async () => run(async (tx, f) => {
    await mutation(tx);
    await become(tx, "authenticated", f.memberId); await save(tx, f); await becomeOwner(tx); await become(tx, role, role === "authenticated" ? f.memberId : null);
    expect((await attempt(tx, sp => sp`update public.transactions set category_id = ${f.next} where id = ${f.transactionId}`)).code).toBe("SP013");
    await tx`update public.transactions set category_id = ${f.categoryId} where id = ${f.transactionId}`;
    expect(await transaction(tx, f.transactionId)).toMatchObject({ category_id: f.categoryId }); expect(await split(tx, f.transactionId)).toHaveLength(1);
  }));
}

it("split-s1 AC26 and §6a.1–2 stale bulk skips split, drops its memory/mixed and excludes skipped prior", async () => run(async (tx, f) => {
  const key = `INVENTED SPLIT SOURCE ${crypto.randomUUID()}`;
  const stale = { ...plan([f.transactionId, f.credit], f.next), pairs: [{ merchantKey: key, titleKey: null, categoryId: f.next, origin: "user", sourceIds: [f.transactionId] }], mixed: [{ merchantKey: key, isMixed: true, mixedSource: "automatic", sourceIds: [f.transactionId] }] };
  await become(tx, "authenticated", f.b); await save(tx, f); const before = await transaction(tx, f.transactionId), parts = await split(tx, f.transactionId);
  await become(tx, "authenticated", f.memberId); const result = await pick(tx, stale);
  expect(result).toMatchObject({ skipped: 1, remembered: false, prior: { transactions: [{ transactionId: f.credit }], pairs: [], settings: [] } }); expect(result.prior.transactions).toHaveLength(1);
  expect(Object.keys(result.prior).sort()).toEqual(["pairs", "settings", "transactions"]);
  expect(await transaction(tx, f.transactionId)).toEqual(before); expect(await split(tx, f.transactionId)).toEqual(parts); expect(await transaction(tx, f.credit)).toMatchObject({ category_id: f.next });
  expect(await tx`select * from public.merchant_categories where merchant_key = ${key}`).toEqual([]); expect(await tx`select * from public.merchant_settings where merchant_key = ${key}`).toEqual([]);
}));
for (const category of ["ordinary", "own"] as const) it(`split-s1 §6a.2 all-skipped ${category} pick succeeds with no memory and remembered false`, async () => run(async (tx, f) => {
  await become(tx, "authenticated", f.memberId); await save(tx, f);
  const key = `INVENTED ALL SPLIT ${crypto.randomUUID()}`, target = category === "own" ? f.own : f.next;
  const before = await transaction(tx, f.transactionId), beforeLogs = await logs(tx, f.transactionId);
  const result = await pick(tx, { ...plan([f.transactionId], target), pairs: [{ merchantKey: key, titleKey: null, categoryId: target, origin: "user", sourceIds: [f.transactionId] }], mixed: [{ merchantKey: key, isMixed: true, mixedSource: "automatic", sourceIds: [f.transactionId] }] });
  expect(result).toEqual({ skipped: 1, remembered: false, others: [], prior: { transactions: [], pairs: [], settings: [] } });
  expect(await transaction(tx, f.transactionId)).toEqual(before); expect(await logs(tx, f.transactionId)).toEqual(beforeLogs);
  expect(await tx`select * from public.merchant_categories where merchant_key = ${key}`).toEqual([]); expect(await tx`select * from public.merchant_settings where merchant_key = ${key}`).toEqual([]);
}));
it("split-s1 §6a.2 remaining ordinary row remembers its own pair", async () => run(async (tx, f) => {
  await become(tx, "authenticated", f.memberId); await save(tx, f);
  const key = `INVENTED REMAINING ${crypto.randomUUID()}`;
  const result = await pick(tx, { ...plan([f.transactionId, f.credit], f.next), pairs: [{ merchantKey: key, titleKey: null, categoryId: f.next, origin: "user", sourceIds: [f.credit] }] });
  expect(result.remembered).toBe(true); expect(result.skipped).toBe(1);
  expect(await tx`select category_id from public.merchant_categories where merchant_key = ${key}`).toEqual([{ category_id: f.next }]);
}));
it("split-s1 AC29 undo refuses whole with SP014 after other member splits", async () => run(async (tx, f) => {
  await become(tx, "authenticated", f.memberId); const result = await pick(tx, plan([f.transactionId, f.credit], f.next));
  await become(tx, "authenticated", f.b); await save(tx, f, [{ categoryId: f.part, amountMinor: 40 }], f.next);
  const before = await tx`select * from public.transactions order by id`, beforeLogs = await logs(tx, f.transactionId);
  await become(tx, "authenticated", f.memberId);
  expect((await attempt(tx, sp => sp`select public.undo_pick(${sp.json(result.prior)}::jsonb)`)).code).toBe("SP014");
  expect(await tx`select * from public.transactions order by id`).toEqual(before); expect(await logs(tx, f.transactionId)).toEqual(beforeLogs);
}));

for (const writer of ["sync", "cash"] as const) for (const amount of [100, 101, 41, 40, 39]) {
  it(`split-s1 AC27 ${writer} amount ${amount}: positive remainder kept, <=0 drops exactly once`, async () => run(async (tx, f) => {
    if (writer === "cash") await tx`update public.transactions set origin = 'manual', account_id = null, raw_payload_id = null, entry_reference = null, booking_date = null, merchant_key = null, merchant_source = null, description_raw = null, operation_type = null where id = ${f.transactionId}`;
    await become(tx, "authenticated", f.memberId); await save(tx, f); const oldParts = await split(tx, f.transactionId), oldLogs = await logs(tx, f.transactionId), oldRow = await transaction(tx, f.transactionId);
    await becomeOwner(tx); await become(tx, writer === "sync" ? "service_role" : "authenticated", writer === "sync" ? null : f.memberId);
    // Uses the real conflict-update shape for bank corrections; sync never names the category.
    if (writer === "sync") await tx`insert into public.transactions (account_id, entry_reference, booking_date, transaction_date_resolved, status, amount_minor, currency, direction, raw_payload_id) values (${f.accountId}, ${oldRow!.entry_reference}, '2026-02-03', '2026-02-03', 'BOOK', ${amount}, 'PLN', 'DBIT', ${f.rawPayloadId}) on conflict(account_id, entry_reference) do update set amount_minor = excluded.amount_minor`;
    else await tx`update public.transactions set amount_minor = ${amount}, category_id = ${f.categoryId}, category_source = 'manual' where id = ${f.transactionId}`;
    await becomeOwner(tx);
    expect(await transaction(tx, f.transactionId)).toMatchObject({ category_id: f.categoryId });
    const afterLogs = (await logs(tx, f.transactionId)).slice(oldLogs.length), splitLogs = afterLogs.filter(l => l.field === "split");
    if (amount > 40) { expect(await split(tx, f.transactionId)).toEqual(oldParts); expect(splitLogs).toEqual([]); }
    else { expect(await split(tx, f.transactionId)).toEqual([]); expect(splitLogs).toHaveLength(1); expect(splitLogs[0]).toMatchObject({ old_value: [{ categoryId: f.part, amountMinor: 40 }], new_value: [], source: writer === "cash" ? "manual" : "app" }); }
    if (amount === 100) { expect(await transaction(tx, f.transactionId)).toEqual(oldRow); expect(afterLogs).toEqual([]); }
  }));
}
it("split-s1 AC28 hold carry does not replace split/category even when it lists category_id", async () => run(async (tx, f) => {
  const hold = await insertTransaction(tx, f.accountId, f.rawPayloadId);
  await tx`update public.transactions set status = 'HOLD', hold_state = 'pending', category_id = ${f.next}, category_source = 'manual' where id = ${hold}`;
  await tx`update private.carry_settings set carry = true`;
  await become(tx, "authenticated", f.memberId); await save(tx, f); const oldParts = await split(tx, f.transactionId), oldLogs = await logs(tx, f.transactionId);
  await becomeOwner(tx); await become(tx, "service_role", null);
  await tx`select public.pair_hold(${hold}::uuid, ${f.transactionId}::uuid)`;
  await becomeOwner(tx);
  expect(await split(tx, f.transactionId)).toEqual(oldParts); expect(await transaction(tx, f.transactionId)).toMatchObject({ category_id: f.categoryId, category_source: "manual" });
  expect((await logs(tx, f.transactionId)).filter(l => l.field === "split")).toEqual(oldLogs.filter(l => l.field === "split"));
}));
it("split-s1 cash delete cascades parts", async () => run(async (tx, f) => {
  await tx`update public.transactions set origin = 'manual', account_id = null, raw_payload_id = null, entry_reference = null, booking_date = null, merchant_key = null, merchant_source = null, description_raw = null, operation_type = null where id = ${f.transactionId}`;
  await become(tx, "authenticated", f.memberId); await save(tx, f); await tx`delete from public.transactions where id = ${f.transactionId}`;
  expect(await split(tx, f.transactionId)).toEqual([]); expect(await transaction(tx, f.transactionId)).toBeUndefined();
}));

it("split-s1 §6a.5/AC14: authenticated SQL caller cannot self-set marker and insert an invalid sum", async () => run(async (tx, f) => {
  await become(tx, "authenticated", f.memberId);
  const outcome = await attempt(tx, async sp => {
    await sp`select set_config('finhub.split_save', ${f.transactionId}, true)`;
    return sp`insert into public.transaction_split_parts(transaction_id, category_id, amount_minor, currency) values (${f.transactionId}, ${f.part}, 100, 'PLN')`;
  });
  expect(outcome.refused, "AC14 shall refuse sum equal to whole amount, whichever caller; §6a.5 requires validation in invoker table guards").toBe(true);
  expect(await split(tx, f.transactionId)).toEqual([]);
}));
it("split-s1 §6a.5/AC2: authenticated SQL caller cannot self-set marker and split a pending hold", async () => run(async (tx, f) => {
  await tx`update public.transactions set status = 'HOLD', hold_state = 'pending' where id = ${f.transactionId}`;
  await become(tx, "authenticated", f.memberId);
  const outcome = await attempt(tx, async sp => {
    await sp`select set_config('finhub.split_save', ${f.transactionId}, true)`;
    return sp`insert into public.transaction_split_parts(transaction_id, category_id, amount_minor, currency) values (${f.transactionId}, ${f.part}, 1, 'PLN')`;
  });
  expect(outcome.refused, "AC2 save-only eligibility must be enforced in invoker parts guards per §6a.5").toBe(true);
  expect(await split(tx, f.transactionId)).toEqual([]);
}));

it("split-s1 §6a.5 catalogue: policies enumerate membership, revoked trigger functions, invoker save", async () => run(async (tx) => {
  const policies = await tx`select policyname, cmd, qual, with_check from pg_policies where schemaname = 'public' and tablename = 'transaction_split_parts' order by policyname`;
  expect(policies.map(p => p.cmd).sort()).toEqual(["DELETE", "INSERT", "SELECT"]);
  for (const p of policies) expect(String(p.qual ?? p.with_check)).toContain("is_household_member()");
  const functions = await tx`select proname, prosecdef, has_function_privilege('authenticated', oid, 'EXECUTE') as member, has_function_privilege('service_role', oid, 'EXECUTE') as service from pg_proc where pronamespace = 'public'::regnamespace and proname in ('save_split', 'guard_transaction_split_part', 'guard_split_transaction_category', 'log_split_save', 'drop_split_on_amount_change') order by proname`;
  expect(functions).toHaveLength(5);
  // CZĘŚCI 3.4 (spec 2026-11-09 §7 "BREAKING (internal)", migration 20261109200600): execute on save_split is revoked from
  // `authenticated` too — no application role may call it now; a member's call is refused.
  for (const fn of functions) { expect(fn.prosecdef).toBe(fn.proname !== "save_split"); expect(fn.member).toBe(false); expect(fn.service).toBe(false); }
}));
it("CZĘŚCI 3.4: a member's own aal2 call to save_split is refused 42501 and writes nothing", async () => run(async (tx, f) => {
  await become(tx, "authenticated", f.memberId);
  expect((await attempt(tx, sp => sp`select public.save_split(${f.transactionId}::uuid, ${f.categoryId}::uuid, ${sp.json([{ categoryId: f.part, amountMinor: 40 }])}::jsonb)`)).code).toBe("42501");
  expect(await split(tx, f.transactionId)).toEqual([]);
}));

for (const role of ["authenticated", "service_role"] as const) for (const side of ["debit", "credit"] as const) it(`split-s1 AC3 pair-forming matrix ${role}, split ${side}`, async () => run(async (tx, f) => {
  await become(tx, "authenticated", f.memberId);
  const id = side === "debit" ? f.transactionId : f.credit;
  await legacySaveSplitAsOwner(tx, id, f.categoryId, [{ categoryId: f.part, amountMinor: 40 }]);
  await becomeOwner(tx); await become(tx, role, role === "authenticated" ? f.memberId : null);
  const link = await attempt(tx, sp => sp`select public.link_own_transfer_pair(${f.transactionId}::uuid, ${f.credit}::uuid)`);
  expect(link.code).toBe(role === "authenticated" ? "PR015" : "42501");
  for (const evidence of ["number", "category"] as const) {
    const result = await tx`select public.apply_own_transfer_pairs(${tx.json([{ debitId: f.transactionId, creditId: f.credit, evidence }])}::jsonb) as n`;
    expect(result[0]!.n).toBe(0);
    const direct = await attempt(tx, sp => sp`insert into public.transaction_pairs(debit_id, credit_id, evidence) values(${f.transactionId}, ${f.credit}, ${evidence})`);
    expect(direct.refused).toBe(true); expect(direct.message).toContain("a row is split");
  }
  expect(await tx`select * from public.transaction_pairs where debit_id = ${f.transactionId}`).toEqual([]);
}));
for (const kind of ["outsider", "aal1"] as const) it(`split-s1 pair access ${kind} refuses each path`, async () => run(async (tx, f) => {
  await become(tx, "authenticated", f.memberId); await save(tx, f); await becomeOwner(tx);
  await become(tx, "authenticated", kind === "outsider" ? f.outsiderId : f.memberId, kind === "aal1" ? "aal1" : "aal2");
  expect((await attempt(tx, sp => sp`select public.link_own_transfer_pair(${f.transactionId}::uuid, ${f.credit}::uuid)`)).code).toBe("42501");
  expect((await attempt(tx, sp => sp`select public.apply_own_transfer_pairs(${sp.json([{ debitId: f.transactionId, creditId: f.credit, evidence: "number" }])}::jsonb)`)).code).toBe("42501");
  expect((await attempt(tx, sp => sp`insert into public.transaction_pairs(debit_id, credit_id, evidence) values(${f.transactionId}, ${f.credit}, 'manual')`)).refused).toBe(true);
}));

it("split-s1 AC29 authenticated SQL caller cannot self-set marker and change split remainder", async () => run(async (tx, f) => {
  await become(tx, "authenticated", f.memberId); await save(tx, f);
  const before = await transaction(tx, f.transactionId);
  const outcome = await attempt(tx, async sp => {
    await sp`select set_config('finhub.split_save', ${f.transactionId}, true)`;
    return sp`update public.transactions set category_id = ${f.next} where id = ${f.transactionId}`;
  });
  expect(outcome.code, "AC29 only split save may change a split row's category").toBe("SP013");
  expect(await transaction(tx, f.transactionId)).toEqual(before);
}));
// CZĘŚCI 3.4 (migration 20261109200600) revoked save_split from every application role: save_czesci is the one RPC left.
it("split-s1 marker restored after save, only the allowlisted split RPC (save_czesci since CZĘŚCI 3.4) may set the marker", async () => run(async (tx, f) => {
  await become(tx, "authenticated", f.memberId); await save(tx, f);
  expect((await attempt(tx, sp => sp`insert into public.transaction_split_parts(transaction_id,category_id,amount_minor,currency) values (${f.transactionId},${f.next},1,'PLN')`)).code).toBe("SP015");
  await becomeOwner(tx);
  const writers = await tx`select proname from pg_proc where pronamespace='public'::regnamespace and prokind = 'f' and replace(pg_get_functiondef(oid), 'set_config(''finhub.split_save'', '''', true)', '') like '%set_config(''finhub.split_save''%' /* setting the marker counts, resetting it to '' does not (CZĘŚCI P1 fix: every definer writer clears inherited finhub.* settings) */ and (has_function_privilege('authenticated',oid,'EXECUTE') or has_function_privilege('service_role',oid,'EXECUTE')) order by proname`;
  expect(writers).toEqual([{ proname: "save_czesci" }]);
}));

/** #90 AC3/§6a.4 and §8: separate committed connections; all fixture ids explicitly cleaned. */
import { readFileSync } from "node:fs";
import type { Sql, TransactionSql } from "postgres";
import { afterAll, beforeAll, expect, it } from "vitest";
import { attempt, connect } from "../rls/support.ts";
import { become, cleanup, fixture, save, split, type Fixture } from "./support.ts";
let owner: Sql;
let original: string | undefined;
beforeAll(async () => {
  owner = await connect();
  const path = process.env.FINHUB_SPLIT_RACE_MUTATION;
  if (path) {
    if (!path.startsWith("/tmp/finhub-split-verifier/")) throw Error("mutation must be a copy outside repository");
    original = (await owner`select pg_get_functiondef('public.save_split(uuid,uuid,jsonb)'::regprocedure) as def`)[0]!.def as string;
    await owner.unsafe(readFileSync(path, "utf8"));
  }
}, 30_000);
afterAll(async () => { if (owner) { if (original) await owner.unsafe(original); await owner.end({ timeout: 5 }); } });
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
function gate() { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r; }); return { promise, resolve }; }
async function use(body: (f: Fixture, a: Sql, b: Sql) => Promise<void>) {
  const old = (await owner`select enabled, window_days from public.pairing_settings`)[0]!;
  const f = await owner.begin(tx => fixture(tx)), a = await connect(), b = await connect();
  try { await body(f, a, b); }
  finally { await a.end({ timeout: 5 }); await b.end({ timeout: 5 }); await cleanup(owner, f); await owner`update public.pairing_settings set enabled = ${old.enabled}, window_days = ${old.window_days}`; }
}
async function pairedAndSplit(f: Fixture) {
  const row = (await owner`select exists(select 1 from public.transaction_split_parts where transaction_id = ${f.transactionId}) as split, exists(select 1 from public.transaction_pairs where debit_id = ${f.transactionId} or credit_id = ${f.transactionId}) as paired`)[0]!;
  return row.split === true && row.paired === true;
}
async function pair(tx: TransactionSql, f: Fixture, path: "link" | "apply" | "direct") {
  if (path === "link") return tx`select public.link_own_transfer_pair(${f.transactionId}::uuid, ${f.credit}::uuid)`;
  if (path === "apply") return tx`select public.apply_own_transfer_pairs(${tx.json([{ debitId: f.transactionId, creditId: f.credit, evidence: "number" }])}::jsonb)`;
  const inserted = await tx`insert into public.transaction_pairs(debit_id, credit_id, evidence) values(${f.transactionId}, ${f.credit}, 'manual') returning id`;
  await tx`insert into public.transaction_pair_members(transaction_id, pair_id) values (${f.transactionId}, ${inserted[0]!.id}), (${f.credit}, ${inserted[0]!.id})`;
  return inserted;
}

for (const path of ["link", "apply", "direct"] as const) for (const order of ["split first", "pair first"] as const) {
  it(`split-s1 AC3 race ${path}: ${order}, other writer waits; never both paired and split`, async () => use(async (f, a, b) => {
    const ready = gate(), release = gate();
    const first = a.begin(async tx => {
      await become(tx, "authenticated", f.memberId);
      await tx`set local statement_timeout = '5s'`;
      if (order === "split first") await save(tx, f); else await pair(tx, f, path);
      ready.resolve(); await release.promise;
    });
    first.catch(() => ready.resolve());
    await ready.promise;
    const second = b.begin(async tx => {
      await become(tx, path === "direct" && order === "split first" ? "service_role" : "authenticated", path === "direct" && order === "split first" ? null : f.b);
      await tx`set local statement_timeout = '5s'`;
      return attempt(tx, sp => order === "split first" ? pair(sp, f, path) : save(sp, f));
    });
    let early: string;
    try { early = await Promise.race([second.then(() => "settled"), delay(150).then(() => "waiting")]); }
    finally { release.resolve(); }
    const [, result] = await Promise.all([first, second]);
    // Assert the invariant before the waiting assertion, so the lock mutation yields the actual corruption.
    expect(await pairedAndSplit(f), "a transaction MUST NOT end paired and split").toBe(false);
    expect(early).toBe("waiting");
    if (order === "pair first") expect(result.code).toBe("SP003");
    else if (path === "link") expect(result.code).toBe("PR015");
    else if (path === "direct") { expect(result.refused).toBe(true); expect(result.message).toContain("a row is split"); }
    else { expect(result.refused).toBe(false); expect(result.rows[0]!.apply_own_transfer_pairs).toBe(0); }
  }), 20_000);
}
it("split-s1 AC3 race stress: thirty simultaneous split/link attempts never end paired and split", async () => {
  for (let i = 0; i < 30; i++) await use(async (f, a, b) => {
    const one = () => a.begin(async tx => { await become(tx, "authenticated", f.memberId); return attempt(tx, sp => save(sp, f)); });
    const two = () => b.begin(async tx => { await become(tx, "authenticated", f.b); return attempt(tx, sp => pair(sp, f, "link")); });
    const [x, y] = await Promise.all(i % 2 ? [one(), two()] : [two(), one()]);
    expect(await pairedAndSplit(f), `iteration ${i}`).toBe(false);
    expect([x.refused, y.refused].filter(Boolean)).toHaveLength(1);
  });
}, 30_000);
it("split-s1 §8 concurrent saves: last whole set wins, never a mix, direct other-member insert refused", async () => use(async (f, a, b) => {
  const ready = gate(), release = gate();
  const first = a.begin(async tx => { await become(tx, "authenticated", f.memberId); await save(tx, f, [{ categoryId: f.part, amountMinor: 40 }]); ready.resolve(); await release.promise; });
  await ready.promise;
  const direct = await b.begin(async tx => { await become(tx, "authenticated", f.b); return attempt(tx, sp => sp`insert into public.transaction_split_parts(transaction_id, category_id, amount_minor, currency) values (${f.transactionId}, ${f.next}, 1, 'PLN')`); });
  expect(direct.code).toBe("SP015");
  const second = b.begin(async tx => { await become(tx, "authenticated", f.b); await save(tx, f, [{ categoryId: f.next, amountMinor: 60 }]); });
  try { expect(await Promise.race([second.then(() => "settled"), delay(100).then(() => "waiting")])).toBe("waiting"); } finally { release.resolve(); }
  await Promise.all([first, second]);
  expect(await split(owner, f.transactionId)).toMatchObject([{ category_id: f.next, amount_minor: "60", updated_by: f.b }]); expect(await split(owner, f.transactionId)).toHaveLength(1);
}), 20_000);
for (const order of ["save first", "deactivate first"] as const) it(`split-s1 AC14 deactivate_category race ${order}`, async () => use(async (f, a, b) => {
  const ready = gate(), release = gate();
  const first = a.begin(async tx => { await become(tx, "authenticated", f.memberId);
    // #180 S1 re-expression: "Zapomnij" now carries the pair count the sheet showed; the subquery is
    // that count as of the statement's start, i.e. what a sheet opened just before would have shown.
    if (order === "save first") await save(tx, f); else await tx`select public.deactivate_category(${f.part}::uuid, null::uuid, true,
      (select count(*)::int from public.merchant_categories where category_id = ${f.part}::uuid))`;
    ready.resolve(); await release.promise;
  });
  await ready.promise;
  const second = b.begin(async tx => { await become(tx, "authenticated", f.b);
    return attempt(tx, sp => order === "save first" ? sp`select public.deactivate_category(${f.part}::uuid, null::uuid, true,
      (select count(*)::int from public.merchant_categories where category_id = ${f.part}::uuid))` : save(sp, f));
  });
  try { expect(await Promise.race([second.then(() => "settled"), delay(100).then(() => "waiting")])).toBe("waiting"); } finally { release.resolve(); }
  const [, result] = await Promise.all([first, second]);
  if (order === "save first") { expect(result.refused).toBe(false); expect(await split(owner, f.transactionId)).toHaveLength(1); }
  else { expect(result.code).toBe("SP012"); expect(await split(owner, f.transactionId)).toEqual([]); }
}), 20_000);

/** #171 U1–U4. Invented fixtures only. HTTP/action fixtures explicitly cleaned;
 * SQL probes always roll back. Only Next's cookie adapter is replaced. */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { Sql, TransactionSql } from "postgres";
import type { SupabaseClient } from "@supabase/supabase-js";
import { attempt, become, becomeOwner, connect, inRolledBackTransaction, insertTransaction } from "../rls/support.ts";
import { cleanup, fixture, plan, type Fixture } from "../split-s1/support.ts";
import { localKeys, login } from "../split-s1/local-client.ts";
import type { PriorState } from "../../supabase/functions/_shared/categorise/memory.ts";
import type { PickOutcome } from "../../src/lib/transakcje/outcome.ts";
import { computeTotals } from "../../supabase/functions/_shared/month/net.ts";
const state = vi.hoisted(() => ({ client: null as SupabaseClient | null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
import { performBulkPick, performMarkOwnTransfer, performPick, performUndo } from "../../src/lib/transakcje/pick.ts";
import { loadMonth } from "../../src/lib/transakcje/data.ts";
import { performBreakPair } from "../../src/lib/pairs/write.ts";
let sql: Sql;
beforeAll(async () => { sql = await connect(); });
afterAll(async () => { if (sql) await sql.end(); });
const empty = { category_id: null, category_source: null };
async function row(db: Sql | TransactionSql, id: string) {
  return (await db`select category_id, category_source from public.transactions where id = ${id}`)[0]!;
}
function prior(outcome: PickOutcome): PriorState {
  expect(outcome.ok).toBe(true);
  if (!outcome.ok || !outcome.undo) throw Error("pick must provide undo");
  return outcome.undo;
}
async function pair(db: Sql | TransactionSql, f: Fixture) {
  const result = await db`select public.apply_own_transfer_pairs(${db.json([{ debitId: f.transactionId, creditId: f.credit, evidence: "number" }])}::jsonb) as n`;
  expect(result[0]!.n).toBe(1);
  return (await db`select id from public.transaction_pairs where debit_id = ${f.transactionId}`)[0]!.id as string;
}
async function setup(db: Sql | TransactionSql, f: Fixture) {
  await db`update public.categories set name = 'Przelew własny' where id = ${f.own}`;
  // A deterministic recent day, safely within pairing's supported range.
  await db`update public.transactions set transaction_date_resolved = (now() at time zone 'Europe/Warsaw')::date,
    category_id = null, category_source = null, merchant_key = null, merchant_source = null where account_id in (${f.accountId}, ${f.accountB})`;
}
async function use(body: (f: Fixture, a: Awaited<ReturnType<typeof login>>, b: Awaited<ReturnType<typeof login>>) => Promise<void>) {
  // Vitest serialises files; the dedicated local stack has no other writers. Include
  // month/entity audit records made by fixture setup or cleanup, not just transaction ids.
  const logId = (await sql`select coalesce(max(id), 0)::text as id from public.activity_log`)[0]!.id as string;
  const old = (await sql`select enabled, window_days from public.pairing_settings`)[0]!;
  const f = await sql.begin(tx => fixture(tx));
  try {
    const keys = localKeys();
    const a = await login(sql, f.memberId, keys); f.memberId = a.userId;
    const b = await login(sql, f.b, keys); f.b = b.userId;
    state.client = a.client;
    await setup(sql, f);
    await body(f, a, b);
  } finally {
    state.client = null;
    const ids = (await sql`select id from public.transactions where account_id in (${f.accountId}, ${f.accountB})`).map(r => r.id as string);
    await sql`delete from public.closed_months where closed_by in (${f.memberId}, ${f.b})`;
    await cleanup(sql, f);
    await sql`delete from public.activity_log where entity_id in ${sql(ids)}`;
    await sql`update public.pairing_settings set enabled = ${old.enabled}, window_days = ${old.window_days}`;
    await sql`delete from public.activity_log where id > ${logId}::bigint`;
  }
}
async function rpcPick(tx: TransactionSql, ids: string[], category: string): Promise<PriorState> {
  return (await tx`select public.pick_category(${tx.json(plan(ids, category))}::jsonb) as answer`)[0]!.answer.prior;
}
async function rpcUndo(tx: TransactionSql, p: PriorState) {
  await tx`select public.undo_pick(${tx.json(p as never)}::jsonb)`;
}

for (const mode of ["single", "bulk", "own"] as const) it(`U1 ${mode}: pair-sourced prior category/source restore exactly, old three-key state works, pre-existing pair survives`, async () => use(async (f, a) => {
  await sql`update public.transactions set category_id = ${f.categoryId}, category_source = 'manual' where id = ${f.credit}`;
  expect((await a.client.rpc("apply_own_transfer_pairs", { p_pairs: [{ debitId: f.transactionId, creditId: f.credit, evidence: "number" }] })).error).toBeNull();
  const pairId = (await sql`select id from public.transaction_pairs where debit_id = ${f.transactionId}`)[0]!.id;
  expect(await row(sql, f.transactionId)).toEqual({ category_id: f.categoryId, category_source: "pair" });
  const result = mode === "single" ? await performPick({ transactionId: f.transactionId, categoryId: f.next, remember: false })
    : mode === "bulk" ? await performBulkPick({ transactionIds: [f.transactionId, f.credit], categoryId: f.next, remember: false })
    : await performMarkOwnTransfer({ transactionIds: [f.transactionId, f.credit] });
  const p = prior(result);
  expect(p.transactions).toContainEqual({ transactionId: f.transactionId, categoryId: f.categoryId, categorySource: "pair" });
  expect(p.formedPairs).toBeUndefined();
  expect(Object.keys(p).sort()).toEqual(["pairs", "settings", "transactions"]);
  expect(await performUndo(p)).toMatchObject({ ok: true });
  expect(await row(sql, f.transactionId)).toEqual({ category_id: f.categoryId, category_source: "pair" });
  expect(await sql`select id from public.transaction_pairs where id = ${pairId}`).toHaveLength(1);
}));

it("U2/U3 action: new pair removed without marks, pairing-time carry cleared, original debit counts again in real month totals", async () => use(async (f) => {
  await sql`update public.transactions set category_id = ${f.categoryId}, category_source = 'manual' where id = ${f.transactionId}`;
  const month = (await sql`select to_char(now() at time zone 'Europe/Warsaw', 'YYYY-MM') as month`)[0]!.month as string;
  const totals = async () => computeTotals((await loadMonth(month)).rows.filter(r => r.id === f.transactionId), "PLN");
  expect(await totals()).toMatchObject({ expensesMinor: -100 });
  const p = prior(await performPick({ transactionId: f.transactionId, categoryId: f.own, remember: false }));
  expect(p.formedPairs).toHaveLength(1);
  expect(await row(sql, f.credit)).toEqual({ category_id: f.own, category_source: "pair" });
  expect(await totals()).toMatchObject({ expensesMinor: 0 });
  expect(await performUndo(p)).toMatchObject({ ok: true });
  expect(await sql`select id from public.transaction_pairs where id in ${sql(p.formedPairs!)}`).toHaveLength(0);
  expect(await sql`select * from public.transaction_pair_breaks where transaction_id in (${f.transactionId}, ${f.credit})`).toHaveLength(0);
  expect(await row(sql, f.credit)).toEqual(empty);
  expect(await row(sql, f.transactionId)).toEqual({ category_id: f.categoryId, category_source: "manual" });
  expect(await totals()).toMatchObject({ expensesMinor: -100 });
}));

it("U2 bulk action forms and undoes two pairs, not merely the first pair", async () => use(async (f) => {
  const [d, c] = await sql.begin(async tx => [await insertTransaction(tx, f.accountId, f.rawPayloadId), await insertTransaction(tx, f.accountB, f.rawPayloadId)]);
  await sql`update public.transactions set direction = 'CRDT' where id = ${c!}`;
  await sql`update public.transactions set amount_minor = 207, counterparty_number = ${"PL" + "2".repeat(26)}, category_id = null, category_source = null,
    transaction_date_resolved = (now() at time zone 'Europe/Warsaw')::date where id in (${d!}, ${c!})`;
  await sql`update public.transactions set counterparty_number = ${"PL" + "1".repeat(26)} where id = ${c!}`;
  const p = prior(await performMarkOwnTransfer({ transactionIds: [f.transactionId, d!] }));
  expect(p.formedPairs).toHaveLength(2);
  expect(await performUndo(p)).toMatchObject({ ok: true });
  expect(await sql`select id from public.transaction_pairs where id in ${sql(p.formedPairs!)}`).toHaveLength(0);
  for (const id of [f.transactionId, f.credit, d!, c!]) expect(await row(sql, id)).toEqual(empty);
  expect(await sql`select * from public.transaction_pair_breaks where transaction_id in ${sql([f.transactionId, f.credit, d!, c!])}`).toHaveLength(0);
}));

for (const original of ["null", "category"] as const) it(`U3 pick-time carry: uncategorised partner restored to null, original picked category=${original}`, async () => use(async (f, a) => {
  expect((await a.client.rpc("apply_own_transfer_pairs", { p_pairs: [{ debitId: f.transactionId, creditId: f.credit, evidence: "number" }] })).error).toBeNull();
  if (original === "category") {
    // Reachable member edits: categorise one side, then clear its carried partner.
    expect((await a.client.from("transactions").update({ category_id: f.categoryId, category_source: "manual" }).eq("id", f.transactionId)).error).toBeNull();
    expect((await a.client.from("transactions").update({ category_id: null, category_source: null }).eq("id", f.credit)).error).toBeNull();
  }
  const p = prior(await performPick({ transactionId: f.transactionId, categoryId: f.next, remember: false }));
  expect(await row(sql, f.credit)).toEqual({ category_id: f.next, category_source: "pair" });
  expect(p.transactions).toContainEqual({ transactionId: f.credit, categoryId: null, categorySource: null });
  expect(await performUndo(p)).toMatchObject({ ok: true });
  expect(await row(sql, f.credit)).toEqual(empty);
  expect(await row(sql, f.transactionId)).toEqual(original === "null" ? empty : { category_id: f.categoryId, category_source: "manual" });
  expect(await sql`select id from public.transaction_pairs where debit_id = ${f.transactionId}`).toHaveLength(1);
}));

it("U2 already manually broken: undo tolerates missing pair and preserves Rozłącz marks", async () => use(async (f) => {
  const p = prior(await performMarkOwnTransfer({ transactionIds: [f.transactionId] }));
  expect(p.formedPairs).toHaveLength(1);
  expect(await performBreakPair({ transactionId: f.transactionId })).toMatchObject({ ok: true, otherId: f.credit });
  const marks = await sql`select transaction_id, broken_at, broken_by from public.transaction_pair_breaks where transaction_id in (${f.transactionId}, ${f.credit}) order by transaction_id`;
  expect(marks).toHaveLength(2);
  expect(await performUndo(p)).toMatchObject({ ok: true });
  expect(await sql`select transaction_id, broken_at, broken_by from public.transaction_pair_breaks where transaction_id in (${f.transactionId}, ${f.credit}) order by transaction_id`).toEqual(marks);
}));

for (const malformed of [null, {}, "not-array", ["no-uuid"], [42], ["10000000-0000-0000-0000-000000000001", "10000000-0000-0000-0000-000000000001"]]) it(`U2 malformed formedPairs ${JSON.stringify(malformed)} is refused atomically`, async () => {
  await inRolledBackTransaction(sql, async tx => {
    const f = await fixture(tx); await setup(tx, f);
    await become(tx, "authenticated", f.memberId);
    const p = await rpcPick(tx, [f.transactionId], f.next);
    const result = await attempt(tx, sp => sp`select public.undo_pick(${sp.json({ ...p, formedPairs: malformed } as never)}::jsonb)`);
    expect(result.code).toBe("22023");
    expect(await row(tx, f.transactionId)).toEqual({ category_id: f.next, category_source: "manual" });
  });
});

for (const evidence of ["number", "manual"] as const) it(`U2 forged formedPairs must not dissolve pre-existing ${evidence} pair of undone row`, async () => use(async (f, a) => {
  const inserted = evidence === "number"
    ? await a.client.rpc("apply_own_transfer_pairs", { p_pairs: [{ debitId: f.transactionId, creditId: f.credit, evidence }] })
    : await a.client.rpc("link_own_transfer_pair", { p_transaction_id: f.transactionId, p_other_id: f.credit });
  expect(inserted.error).toBeNull();
  const pairId = (await sql`select id from public.transaction_pairs where debit_id = ${f.transactionId}`)[0]!.id as string;
  const p = prior(await performPick({ transactionId: f.transactionId, categoryId: f.next, remember: false }));
  expect(p.formedPairs).toBeUndefined();
  expect(await performUndo({ ...p, formedPairs: [pairId] })).toMatchObject({ ok: true });
  expect(await sql`select * from public.transaction_pair_breaks where transaction_id in (${f.transactionId}, ${f.credit})`).toHaveLength(0);
  // /cto ruling after round 1 (finding 2): a forged undo state is a hand-crafted request by a trusted member (D14);
  // it may dissolve an automatic pair (no break mark, so it re-forms on the next run), as „Rozłącz” could anyway.
  // A member's own („Połącz”, manual) pair is never dissolved.
  expect(await sql`select id from public.transaction_pairs where id = ${pairId}`).toHaveLength(evidence === "manual" ? 1 : 0);
}));

it("U2 forged unrelated other member's manual pair and unrelated automatic pair remain untouched", async () => {
  await inRolledBackTransaction(sql, async tx => {
    const f = await fixture(tx); await setup(tx, f);
    const d = await insertTransaction(tx, f.accountId, f.rawPayloadId), c = await insertTransaction(tx, f.accountB, f.rawPayloadId);
    await tx`update public.transactions set direction = 'CRDT' where id = ${c}`;
    await become(tx, "authenticated", f.b);
    const automatic = await pair(tx, f);
    const manual = (await tx`insert into public.transaction_pairs(debit_id, credit_id, evidence) values (${d}, ${c}, 'manual') returning id`)[0]!.id as string;
    await become(tx, "authenticated", f.memberId);
    const p = await rpcPick(tx, [d], f.next);
    await rpcUndo(tx, { ...p, formedPairs: [automatic, manual] });
    expect(await tx`select id from public.transaction_pairs where id in (${automatic}, ${manual})`).toHaveLength(2);
  });
});

it("U4 bulk across a soft-closed month remains undoable", async () => use(async (f) => {
  const day = (await sql`select (date_trunc('month', now() at time zone 'Europe/Warsaw') - interval '1 month')::date::text as day`)[0]!.day as string;
  await sql`update public.transactions set transaction_date_resolved = ${day}::date where id = ${f.credit}`;
  await sql`insert into public.closed_months(month, closed_by) values (${day}::date, ${f.memberId})`;
  const p = prior(await performBulkPick({ transactionIds: [f.transactionId, f.credit], categoryId: f.next, remember: false }));
  expect(await performUndo(p)).toMatchObject({ ok: true });
  expect(await row(sql, f.transactionId)).toEqual(empty);
  expect(await row(sql, f.credit)).toEqual(empty);
  expect(await sql`select month from public.closed_months where month = ${day}::date`).toHaveLength(1);
}));

it("known marker ruling: set_config is not exposed by PostgREST, but direct member SQL can suppress a break", async () => use(async (f, a) => {
  expect((await a.client.rpc("set_config", { setting_name: "finhub.pair_undo", new_value: crypto.randomUUID(), is_local: true })).error?.code).toBe("PGRST202");
  const id = await sql.begin(async tx => {
    await become(tx, "authenticated", f.memberId);
    return pair(tx, f);
  });
  await sql.begin(async tx => {
    await become(tx, "authenticated", f.memberId);
    await tx`select set_config('finhub.pair_undo', ${id}, true)`;
    await tx`delete from public.transaction_pairs where id = ${id}`;
    expect(await tx`select * from public.transaction_pair_breaks where transaction_id in (${f.transactionId}, ${f.credit})`).toHaveLength(0);
    await becomeOwner(tx);
  });
}));

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>(r => { resolve = r; });
  return { promise, resolve };
}
it("U2/U4 two members: undo waits for a concurrent partner re-pick, then preserves that member's manual category", async () => use(async (f) => {
  const p = prior(await performMarkOwnTransfer({ transactionIds: [f.transactionId] }));
  const a = await connect(), b = await connect();
  const ready = gate(), release = gate(), started = gate();
  let first: Promise<unknown> | undefined, second: Promise<unknown> | undefined;
  let pid = 0;
  try {
    first = b.begin(async tx => {
      await become(tx, "authenticated", f.b);
      await tx`set local statement_timeout = '8s'`;
      await rpcPick(tx, [f.credit], f.next);
      ready.resolve(); await release.promise;
    });
    first.catch(() => ready.resolve()); await ready.promise;
    second = a.begin(async tx => {
      await become(tx, "authenticated", f.memberId);
      await tx`set local statement_timeout = '8s'`;
      pid = (await tx`select pg_backend_pid() as pid`)[0]!.pid as number;
      started.resolve(); await rpcUndo(tx, p);
    });
    second.catch(() => started.resolve()); await started.promise;
    let waiting = false;
    for (let i = 0; i < 100; i++) {
      waiting = (await sql`select wait_event_type = 'Lock' as waiting from pg_stat_activity where pid = ${pid}`)[0]?.waiting === true;
      if (waiting) break;
      await new Promise(r => setTimeout(r, 10));
    }
    release.resolve(); await Promise.all([first, second]);
    expect(waiting, "prove the two database transactions really overlapped").toBe(true);
    expect(await row(sql, f.credit)).toEqual({ category_id: f.next, category_source: "manual" });
    expect(await row(sql, f.transactionId)).toEqual(empty);
    expect(await sql`select id from public.transaction_pairs where debit_id = ${f.transactionId}`).toHaveLength(0);
    expect(await sql`select * from public.transaction_pair_breaks where transaction_id in (${f.transactionId}, ${f.credit})`).toHaveLength(0);
  } finally {
    release.resolve(); await Promise.allSettled([first, second].filter(Boolean));
    await a.end(); await b.end();
  }
}), 20_000);

it("U2 concurrent pairing: another member's runner wins between snapshots; this pick must not claim or undo its pair", async () => use(async (f, a, b) => {
  let otherFormed = 0, thisFormed = -1;
  // Delay only the RPC scheduling boundary. Both runners/writes use real aal2 HTTP clients;
  // no response or planner result is fabricated.
  state.client = new Proxy(a.client, {
    get(target, property, receiver) {
      if (property === "rpc") return async (name: string, args: Record<string, unknown>) => {
        if (name === "apply_own_transfer_pairs") {
          const won = await b.client.rpc(name, args);
          expect(won.error).toBeNull(); otherFormed += Number(won.data);
          const lost = await target.rpc(name, args);
          expect(lost.error).toBeNull(); thisFormed = Number(lost.data);
          return lost;
        }
        return target.rpc(name, args);
      };
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const p = prior(await performPick({ transactionId: f.transactionId, categoryId: f.own, remember: false }));
  expect(otherFormed).toBe(1); expect(thisFormed).toBe(0);
  const id = (await sql`select id from public.transaction_pairs where debit_id = ${f.transactionId}`)[0]!.id as string;
  state.client = a.client;
  expect(await performUndo(p)).toMatchObject({ ok: true });
  expect(await sql`select id from public.transaction_pairs where id = ${id}`).toHaveLength(1);
}));

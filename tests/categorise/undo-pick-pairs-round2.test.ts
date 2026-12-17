/** #171 round 2: invented fixtures only. SQL rolls back; HTTP fixtures explicitly cleaned. */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { Sql, TransactionSql } from "postgres";
import type { SupabaseClient } from "@supabase/supabase-js";
import { attempt, become, connect, inRolledBackTransaction, insertTransaction } from "../rls/support.ts";
import { cleanup, fixture, plan, type Fixture } from "../split-s1/support.ts";
import { localKeys, login } from "../split-s1/local-client.ts";
import { runOwnTransferPairing } from "../../supabase/functions/_shared/pairs/run.ts";
import type { PriorState } from "../../supabase/functions/_shared/categorise/memory.ts";
import type { PickOutcome } from "../../src/lib/transakcje/outcome.ts";
const state = vi.hoisted(() => ({ client: null as SupabaseClient | null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
import { performBulkPick, performPick, performUndo } from "../../src/lib/transakcje/pick.ts";
let sql: Sql;
beforeAll(async () => { sql = await connect(); });
afterAll(async () => { if (sql) await sql.end(); });
const proposal = (f: Fixture) => [{ debitId: f.transactionId, creditId: f.credit, evidence: "number" }];
function prior(result: PickOutcome): PriorState {
  expect(result.ok).toBe(true);
  if (!result.ok || !result.undo) throw Error("missing undo state");
  return result.undo;
}
async function prepare(db: Sql | TransactionSql, f: Fixture) {
  await db`update public.categories set name = 'Przelew własny' where id = ${f.own}`;
  await db`update public.transactions set category_id = null, category_source = null,
    merchant_key = null, merchant_source = null,
    transaction_date_resolved = (now() at time zone 'Europe/Warsaw')::date
    where account_id in (${f.accountId}, ${f.accountB})`;
}
async function addPair(tx: TransactionSql, f: Fixture) {
  const d = await insertTransaction(tx, f.accountId, f.rawPayloadId);
  const c = await insertTransaction(tx, f.accountB, f.rawPayloadId);
  await tx`update public.transactions set amount_minor = 209, category_id = null, category_source = null,
    merchant_key = null, merchant_source = null,
    transaction_date_resolved = (now() at time zone 'Europe/Warsaw')::date
    where id in (${d}, ${c})`;
  await tx`update public.transactions set counterparty_number = ${"PL" + "2".repeat(26)} where id = ${d}`;
  await tx`update public.transactions set direction = 'CRDT', counterparty_number = ${"PL" + "1".repeat(26)} where id = ${c}`;
  return { ...f, transactionId: d, credit: c };
}
async function apply(tx: TransactionSql, f: Fixture, run: string | null) {
  return (await tx`select public.apply_own_transfer_pairs(${tx.json(proposal(f))}::jsonb, ${run}::uuid) as n`)[0]!.n;
}
async function listed(tx: TransactionSql, run: string | null) {
  return tx`select * from public.own_transfer_pairs_formed_in_run(${run}::uuid)`;
}
async function use(body: (f: Fixture, a: Awaited<ReturnType<typeof login>>, b: Awaited<ReturnType<typeof login>>) => Promise<void>) {
  const logId = (await sql`select coalesce(max(id), 0)::text as id from public.activity_log`)[0]!.id as string;
  const old = (await sql`select enabled, window_days from public.pairing_settings`)[0]!;
  const f = await sql.begin(tx => fixture(tx));
  try {
    const keys = localKeys();
    const a = await login(sql, f.memberId, keys); f.memberId = a.userId;
    const b = await login(sql, f.b, keys); f.b = b.userId;
    state.client = a.client;
    await prepare(sql, f);
    await body(f, a, b);
  } finally {
    state.client = null;
    await cleanup(sql, f);
    await sql`update public.pairing_settings set enabled = ${old.enabled}, window_days = ${old.window_days}`;
    await sql`delete from public.activity_log where id > ${logId}::bigint`;
  }
}

it("R2 catalog: exactly one defaulted invoker writer, invoker reader, empty search paths and least-privilege grants", async () => {
  const functions = await sql`select proname, prosecdef, proconfig, pronargdefaults,
    pg_get_function_identity_arguments(oid) as args,
    has_function_privilege('anon', oid, 'EXECUTE') as anon,
    has_function_privilege('authenticated', oid, 'EXECUTE') as member,
    has_function_privilege('service_role', oid, 'EXECUTE') as service
    from pg_proc where pronamespace = 'public'::regnamespace
    and proname in ('apply_own_transfer_pairs', 'own_transfer_pairs_formed_in_run') order by proname`;
  expect(functions).toHaveLength(2);
  expect(functions[0]).toMatchObject({ proname: "apply_own_transfer_pairs", prosecdef: false,
    proconfig: ['search_path=""'], pronargdefaults: 1, args: "p_pairs jsonb, p_run uuid", anon: false, member: true, service: true });
  // Reader denial to service_role is a least-privilege review assumption, not an explicit U1–U4 rule.
  // Its failure is preserved and reported separately; it is not the reason for the verifier's no.
  expect(functions[1]).toMatchObject({ proname: "own_transfer_pairs_formed_in_run", prosecdef: false,
    proconfig: ['search_path=""'], anon: false, member: true, service: false });
  const policies = await sql`select policyname, qual, with_check from pg_policies
    where schemaname = 'public' and tablename = 'transaction_pairs' order by policyname`;
  expect(policies.map(p => p.policyname)).toEqual(["transaction_pairs_delete", "transaction_pairs_insert", "transaction_pairs_select"]);
  for (const p of policies) expect(p.qual ?? p.with_check).toBe("is_household_member()");
  for (const role of ["authenticated", "service_role"]) {
    for (const column of ["formed_run", "formed_run_by"]) {
      const [rights] = await sql`select has_column_privilege(${role}, 'public.transaction_pairs', ${column}, 'SELECT') as read,
        has_column_privilege(${role}, 'public.transaction_pairs', ${column}, 'INSERT') as insert,
        has_column_privilege(${role}, 'public.transaction_pairs', ${column}, 'UPDATE') as update`;
      expect(rights).toEqual({ read: true, insert: true, update: false });
    }
  }
});

it("R2 writer: duplicate proposal inserts once; identical run uuid still separates two members; null run never listed", async () => {
  await inRolledBackTransaction(sql, async tx => {
    const f = await fixture(tx); await prepare(tx, f);
    const g = await addPair(tx, f), h = await addPair(tx, f);
    // Prevent the two extra pairs sharing an amount from influencing any evidence.
    await tx`update public.transactions set amount_minor = 307 where id in (${h.transactionId}, ${h.credit})`;
    const run = crypto.randomUUID();
    await become(tx, "authenticated", f.memberId);
    expect((await tx`select public.apply_own_transfer_pairs(${tx.json([...proposal(f), ...proposal(f)])}::jsonb, ${run}::uuid) as n`)[0]!.n).toBe(1);
    const a = await listed(tx, run); expect(a).toHaveLength(1);
    expect(await listed(tx, null)).toHaveLength(0);
    await become(tx, "authenticated", f.b);
    expect(await listed(tx, run)).toHaveLength(0);
    expect(await apply(tx, g, run)).toBe(1);
    const b = await listed(tx, run); expect(b).toHaveLength(1);
    expect(b[0]!.pair_id).not.toBe(a[0]!.pair_id);
    // The one-argument member/Sosna path preserves its old interface.
    expect((await tx`select public.apply_own_transfer_pairs(${tx.json(proposal(h))}::jsonb) as n`)[0]!.n).toBe(1);
    expect(await listed(tx, run)).toEqual(b);
    const [unstamped] = await tx`select formed_run, formed_run_by from public.transaction_pairs where debit_id = ${h.transactionId}`;
    expect(unstamped).toEqual({ formed_run: null, formed_run_by: null });
    await become(tx, "authenticated", f.memberId);
    expect(await listed(tx, run)).toEqual(a);
  });
});

it("R2 sync: service_role one-argument writer forms a pair with null provenance, invisible to either member's run lookup", async () => {
  await inRolledBackTransaction(sql, async tx => {
    const f = await fixture(tx); await prepare(tx, f);
    await become(tx, "service_role", null);
    expect((await tx`select public.apply_own_transfer_pairs(${tx.json(proposal(f))}::jsonb) as n`)[0]!.n).toBe(1);
    expect((await tx`select formed_run, formed_run_by from public.transaction_pairs where debit_id = ${f.transactionId}`)[0]).toEqual({ formed_run: null, formed_run_by: null });
    for (const id of [f.memberId, f.b]) {
      await become(tx, "authenticated", id);
      expect(await listed(tx, null)).toHaveLength(0);
      expect(await listed(tx, crypto.randomUUID())).toHaveLength(0);
    }
  });
});

for (const caller of ["anon", "outsider", "aal1"] as const) it(`R2 access: ${caller} cannot read provenance, list pairs or invoke the writer`, async () => {
  await inRolledBackTransaction(sql, async tx => {
    const f = await fixture(tx); await prepare(tx, f);
    const run = crypto.randomUUID();
    await become(tx, "authenticated", f.memberId); expect(await apply(tx, f, run)).toBe(1);
    await become(tx, caller === "anon" ? "anon" : "authenticated", caller === "anon" ? null : caller === "outsider" ? f.outsiderId : f.memberId, caller === "aal1" ? "aal1" : "aal2");
    const read = await attempt(tx, sp => sp`select formed_run, formed_run_by from public.transaction_pairs`);
    expect(read.refused || read.rowCount === 0).toBe(true);
    const list = await attempt(tx, sp => listed(sp, run));
    expect(list.refused || list.rowCount === 0).toBe(true);
    expect((await attempt(tx, sp => sp`select public.apply_own_transfer_pairs('[]'::jsonb, ${run}::uuid)`)).code).toBe("42501");
  });
});

it("R2 provenance: direct member SQL cannot stamp a completed pair as the other member's run", async () => {
  await inRolledBackTransaction(sql, async tx => {
    const f = await fixture(tx); await prepare(tx, f);
    const run = crypto.randomUUID();
    await become(tx, "authenticated", f.memberId);
    const result = await attempt(tx, async sp => {
      const [p] = await sp`insert into public.transaction_pairs(debit_id, credit_id, evidence, formed_run, formed_run_by)
        values (${f.transactionId}, ${f.credit}, 'number', ${run}, ${f.b}) returning id`;
      await sp`insert into public.transaction_pair_members(transaction_id, pair_id) values (${f.transactionId}, ${p!.id}), (${f.credit}, ${p!.id})`;
      await sp`set constraints all immediate`;
      return sp`select formed_run_by from public.transaction_pairs where id = ${p!.id}`;
    });
    await become(tx, "authenticated", f.b);
    // Either reject the forged write or force the real caller; B must never be told it formed A's pair.
    expect(await listed(tx, run), `insert refused=${result.refused}; stored actor=${result.rows[0]?.formed_run_by}`).toHaveLength(0);
  });
});

for (const who of ["other member", "same member second tab"] as const) it(`R2 U2 concurrent picks: ${who} wins pairing, losing pick cannot claim its pair`, async () => use(async (f, a, b) => {
  const other = who === "other member" ? b.client : a.client;
  let nested: PriorState | undefined;
  let outerRun: string | undefined;
  let lookups = 0;
  state.client = new Proxy(a.client, {
    get(target, property, receiver) {
      if (property === "rpc") return (name: string, args: Record<string, unknown>) => {
        if (name !== "apply_own_transfer_pairs") {
          if (name === "own_transfer_pairs_formed_in_run") lookups++;
          return target.rpc(name, args);
        }
        return (async () => {
          outerRun = args.p_run as string;
          state.client = other;
          nested = prior(await performPick({ transactionId: f.transactionId, categoryId: f.own, remember: false }));
          expect(nested.formedPairs).toHaveLength(1);
          const response = await target.rpc(name, args);
          expect(response.error).toBeNull(); expect(response.data).toBe(0);
          return response;
        })();
      };
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const losing = prior(await performPick({ transactionId: f.transactionId, categoryId: f.own, remember: false }));
  expect(outerRun).toEqual(expect.any(String));
  expect(lookups).toBe(1);
  expect(losing.formedPairs).toBeUndefined();
  const [p] = await sql`select id, formed_run, formed_run_by from public.transaction_pairs where debit_id = ${f.transactionId}`;
  expect(p!.formed_run).not.toBe(outerRun);
  expect(p!.formed_run_by).toBe(who === "other member" ? b.userId : a.userId);
  state.client = a.client;
  expect(await performUndo(losing)).toMatchObject({ ok: true });
  expect(await sql`select id from public.transaction_pairs where id = ${p!.id}`).toHaveLength(1);
  state.client = other;
  expect(await performUndo(nested!)).toMatchObject({ ok: true });
  expect(await sql`select id from public.transaction_pairs where id = ${p!.id}`).toHaveLength(0);
}));

it("R2 U2 global pairing also forms unrelated pair, but undo dissolves only the picked pair", async () => use(async (f, a) => {
  const g = await sql.begin(tx => addPair(tx, f));
  const p = prior(await performPick({ transactionId: f.transactionId, categoryId: f.own, remember: false }));
  expect(p.formedPairs).toHaveLength(1);
  const [unrelated] = await sql`select id, formed_run from public.transaction_pairs where debit_id = ${g.transactionId}`;
  expect(unrelated).toBeDefined();
  const all = await a.client.rpc("own_transfer_pairs_formed_in_run", { p_run: unrelated!.formed_run });
  expect(all.error).toBeNull(); expect(all.data).toHaveLength(2);
  expect(await performUndo(p)).toMatchObject({ ok: true });
  expect(await sql`select id from public.transaction_pairs where id = ${unrelated!.id}`).toHaveLength(1);
}));

it("R2 runner: optional run id reaches every real write; default member runner omits p_run", async () => use(async (f, a) => {
  const seen: Record<string, unknown>[] = [];
  const client = new Proxy(a.client, {
    get(target, property, receiver) {
      if (property === "rpc") return (name: string, args: Record<string, unknown>) => {
        if (name === "apply_own_transfer_pairs") seen.push(args);
        return target.rpc(name, args);
      };
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  expect(await runOwnTransferPairing(client)).toEqual({ ran: true, formed: 1 });
  expect(seen).toHaveLength(1); expect(seen[0]).not.toHaveProperty("p_run");
  const g = await sql.begin(tx => addPair(tx, f));
  const run = crypto.randomUUID();
  expect(await runOwnTransferPairing(client, run)).toEqual({ ran: true, formed: 1 });
  expect(seen).toHaveLength(2); expect(seen[1]!.p_run).toBe(run);
  const answer = await a.client.rpc("own_transfer_pairs_formed_in_run", { p_run: run });
  expect(answer.error).toBeNull();
  expect(answer.data).toEqual([{ pair_id: expect.any(String), debit_id: g.transactionId, credit_id: g.credit }]);
}));

it("R2 U3 reverse side: restoring categorised credit last cannot re-carry into null-prior debit", async () => use(async (f, a) => {
  expect((await a.client.rpc("apply_own_transfer_pairs", { p_pairs: proposal(f) })).error).toBeNull();
  expect((await a.client.from("transactions").update({ category_id: f.categoryId, category_source: "manual" }).eq("id", f.credit)).error).toBeNull();
  expect((await a.client.from("transactions").update({ category_id: null, category_source: null }).eq("id", f.transactionId)).error).toBeNull();
  const p = prior(await performPick({ transactionId: f.credit, categoryId: f.next, remember: false }));
  // Even reversed user-submitted prior ordering must end at the exact state.
  expect(await performUndo({ ...p, transactions: [...p.transactions].reverse() })).toMatchObject({ ok: true });
  expect((await sql`select category_id, category_source from public.transactions where id = ${f.transactionId}`)[0]).toEqual({ category_id: null, category_source: null });
  expect((await sql`select category_id, category_source from public.transactions where id = ${f.credit}`)[0]).toEqual({ category_id: f.categoryId, category_source: "manual" });
}));

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>(r => { resolve = r; });
  return { promise, resolve };
}
for (const who of ["two members", "two tabs"] as const) it(`R2 U2 overlapping database runs: ${who}, losing insert reports zero and lists nothing`, async () => use(async (f) => {
  const first = await connect(), second = await connect();
  const ready = gate(), release = gate(), started = gate();
  const runA = crypto.randomUUID(), runB = crypto.randomUUID();
  let jobA: Promise<unknown> | undefined, jobB: Promise<unknown> | undefined;
  let pid = 0;
  try {
    jobA = first.begin(async tx => {
      await become(tx, "authenticated", f.memberId);
      await tx`set local statement_timeout = '8s'`;
      expect(await apply(tx, f, runA)).toBe(1);
      ready.resolve(); await release.promise;
    });
    jobA.catch(() => ready.resolve()); await ready.promise;
    jobB = second.begin(async tx => {
      await become(tx, "authenticated", who === "two tabs" ? f.memberId : f.b);
      await tx`set local statement_timeout = '8s'`;
      pid = (await tx`select pg_backend_pid() as pid`)[0]!.pid as number;
      started.resolve();
      expect(await apply(tx, f, runB)).toBe(0);
      expect(await listed(tx, runB)).toHaveLength(0);
    });
    jobB.catch(() => started.resolve()); await started.promise;
    let blocked = false;
    for (let i = 0; i < 100; i++) {
      blocked = (await sql`select wait_event_type = 'Lock' as blocked from pg_stat_activity where pid = ${pid}`)[0]?.blocked === true;
      if (blocked) break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    release.resolve(); await Promise.all([jobA, jobB]);
    expect(blocked, "the second writer really waited for the first transaction").toBe(true);
    const [p] = await sql`select formed_run, formed_run_by from public.transaction_pairs where debit_id = ${f.transactionId}`;
    expect(p).toEqual({ formed_run: runA, formed_run_by: f.memberId });
  } finally {
    release.resolve(); await Promise.allSettled([jobA, jobB].filter(Boolean));
    await first.end(); await second.end();
  }
}), 20_000);

it("R2 U2 genuine undo: forged writer provenance must not poison an honest member's bulk pick", async () => use(async (f, a) => {
  const g = await sql.begin(tx => addPair(tx, f));
  // This pair is not a candidate when A's real planner runs.
  await sql`update public.categories set counts_in_totals = false where id = ${f.part}`;
  await sql`update public.transactions set category_id = ${f.part}, category_source = 'manual' where id = ${g.credit}`;
  let ownFormed = -1, injected = "";
  let insertionError: unknown;
  state.client = new Proxy(a.client, {
    get(target, property, receiver) {
      if (property === "rpc") return (name: string, args: Record<string, unknown>) => {
        if (name !== "apply_own_transfer_pairs") return target.rpc(name, args);
        return (async () => {
          const response = await target.rpc(name, args);
          expect(response.error).toBeNull(); ownFormed = Number(response.data);
          injected = await sql.begin(async tx => {
            await become(tx, "authenticated", f.b);
            // B learns A's run id through an ordinary shared-table SELECT, not from the proxy's args.
            const [stamp] = await tx`select formed_run from public.transaction_pairs where debit_id = ${f.transactionId}`;
            await tx`update public.transactions set category_id = null, category_source = null where id = ${g.credit}`;
            const [pair] = await tx`insert into public.transaction_pairs(debit_id, credit_id, evidence, formed_run, formed_run_by)
              values (${g.transactionId}, ${g.credit}, 'number', ${stamp!.formed_run}, ${f.memberId}) returning id`;
            await tx`insert into public.transaction_pair_members(transaction_id, pair_id)
              values (${g.transactionId}, ${pair!.id}), (${g.credit}, ${pair!.id})`;
            return pair!.id as string;
          }).catch(error => { insertionError = error; throw error; });
          return response;
        })();
      };
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const p = prior(await performBulkPick({ transactionIds: [f.transactionId, g.transactionId], categoryId: f.own, remember: false }));
  if (insertionError) throw insertionError;
  expect(ownFormed).toBe(1);
  expect.soft(p.formedPairs, "only A's own writer insertion belongs in this untouched undo state").toHaveLength(1);
  state.client = a.client;
  expect(await performUndo(p)).toMatchObject({ ok: true });
  expect(await sql`select transaction_id from public.transaction_pair_breaks where transaction_id in (${g.transactionId}, ${g.credit})`).toHaveLength(0);
  expect(await sql`select id from public.transaction_pairs where id = ${injected}`,
    "B's insertion must survive A's genuine undo").toHaveLength(1);
}));

it("R2 U3 SQL-copy restore: non-null original must not refill null-prior partner", async () => {
  // Mutation seam: a temporary function copy, never a replacement of the public function.
  // FINHUB_TEST_UNDO_COPY points only at a throwaway mutated SQL copy during the verifier's experiment.
  const source = readFileSync(process.env.FINHUB_TEST_UNDO_COPY ?? new URL(
    "../../supabase/migrations/20261029130000_undo_pick_pair_source_and_own_transfer_pairs.sql", import.meta.url), "utf8");
  const start = source.indexOf("create or replace function public.undo_pick(p_prior jsonb)");
  expect(start).toBeGreaterThan(-1);
  const end = source.indexOf("$$;", start) + 3;
  expect(end).toBeGreaterThan(start);
  const definition = source.slice(start, end).replace("public.undo_pick(p_prior", "pg_temp.undo_pick_copy(p_prior");
  await inRolledBackTransaction(sql, async tx => {
    await tx`create temporary table undo_copy_namespace (unused boolean) on commit drop`;
    await tx.unsafe(definition);
    const f = await fixture(tx); await prepare(tx, f);
    await become(tx, "authenticated", f.memberId);
    expect(await apply(tx, f, null)).toBe(1);
    await tx`update public.transactions set category_id = ${f.categoryId}, category_source = 'manual' where id = ${f.transactionId}`;
    await tx`update public.transactions set category_id = null, category_source = null where id = ${f.credit}`;
    const [answer] = await tx`select public.pick_category(${tx.json(plan([f.transactionId], f.next))}::jsonb) as answer`;
    await tx`select pg_temp.undo_pick_copy(${tx.json(answer!.answer.prior)}::jsonb)`;
    expect((await tx`select category_id, category_source from public.transactions where id = ${f.credit}`)[0]).toEqual({ category_id: null, category_source: null });
    expect((await tx`select category_id, category_source from public.transactions where id = ${f.transactionId}`)[0]).toEqual({ category_id: f.categoryId, category_source: "manual" });
  });
});

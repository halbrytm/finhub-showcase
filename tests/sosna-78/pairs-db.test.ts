/** #78 verification. Invented fixtures only; every database change is rolled back. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type { Sql, TransactionSql } from "postgres";
import { runOwnTransferPairing, type PairingClient } from "../../supabase/functions/_shared/pairs/run.ts";
import { readChangedAfterClose } from "../../src/lib/month-lock/changes.ts";
import {
  attempt, become, becomeOwner, connect, inRolledBackTransaction, insertAccount,
  seedHousehold,
} from "../rls/support.ts";

let sql: Sql;
beforeAll(async () => { sql = await connect(); }, 30_000);
afterAll(async () => { if (sql) await sql.end({ timeout: 5 }); });

const A = "PL11111111111111111111111111";
const B = "PL22222222222222222222222222";
const C = "PL33333333333333333333333333";
type Fixture = { member: string; accountA: string; accountB: string; payload: string; own: string; other: string };

async function fixture(tx: TransactionSql): Promise<Fixture> {
  const h = await seedHousehold(tx);
  const accountB = await insertAccount(tx, h.connectionId);
  await tx`update public.accounts set own_number = ${A} where id = ${h.accountId}`;
  await tx`update public.accounts set own_number = ${B} where id = ${accountB}`;
  const [category] = await tx<{ id: string }[]>`insert into public.categories (name, active, is_own_transfer)
    values (${`Invented own transfer ${crypto.randomUUID()}`}, true, true) returning id`;
  return { member: h.memberId, accountA: h.accountId, accountB,
    payload: h.rawPayloadId, own: category!.id, other: h.categoryId };
}
async function add(tx: TransactionSql, f: Fixture, opts: {
  account?: string; direction?: "DBIT" | "CRDT"; day?: string; amount?: number;
  number?: string | null; category?: string | null; status?: "BOOK" | "HOLD";
} = {}): Promise<string> {
  const account = opts.account ?? f.accountA;
  const direction = opts.direction ?? "DBIT";
  const day = opts.day ?? "2026-03-10";
  const amount = opts.amount ?? 12345;
  const number = opts.number ?? null;
  const category = opts.category ?? null;
  const status = opts.status ?? "BOOK";
  const [row] = await tx<{ id: string }[]>`insert into public.transactions
    (account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved,
     status, amount_minor, currency, direction, raw_payload_id, counterparty_number,
     category_id, category_source, merchant_display)
    values (${account}, ${`invented-pair-${crypto.randomUUID()}`},
      ${status === "BOOK" ? day : null}, ${day}, ${day}, ${status}, ${amount}, 'PLN',
      ${direction}, ${f.payload}, ${number}, ${category}, ${category ? "manual" : null},
      'Invented transfer') returning id`;
  return row!.id;
}
async function on(tx: TransactionSql, window: number | null = 3) {
  await tx`update public.pairing_settings set enabled = true, window_days = ${window}`;
}
async function rpc(tx: TransactionSql, debitId: string, creditId: string, evidence: "number" | "category" = "number") {
  const [result] = await tx<{ n: number }[]>`select public.apply_own_transfer_pairs(
    ${tx.json([{ debitId, creditId, evidence }])}::jsonb) as n`;
  return result!.n;
}
async function members(tx: TransactionSql) {
  return tx<{ transaction_id: string; pair_id: string }[]>`select transaction_id, pair_id
    from public.transaction_pair_members order by transaction_id`;
}

// A transaction-scoped PostgREST-shaped client: the real runner and real RPC execute against
// the rollback fixture, not a mocked planner or writer. All reads come from public tables.
function client(tx: TransactionSql): PairingClient {
  return {
    from(table: string) {
      if (!["pairing_settings", "transactions", "transaction_pair_members", "transaction_pair_breaks", "accounts", "categories", "activity_log"].includes(table)) throw new Error("unexpected table");
      const filters: Array<(row: Record<string, unknown>) => boolean> = [];
      let order: string | null = null;
      let low = 0, high = Infinity;
      const q = {
        select(columns: string) { void columns; return q; },
        eq(field: string, value: unknown) { filters.push(row => row[field] === value); return q; },
        not(field: string, op: string, value: unknown) { if (op !== "is" || value !== null) throw Error("unexpected not"); filters.push(row => row[field] !== null); return q; },
        gte(field: string, value: string) { filters.push(row => String(row[field]) >= value); return q; },
        gt(field: string, value: string) { filters.push(row => String(row[field]) > value); return q; },
        lt(field: string, value: string) { filters.push(row => String(row[field]) < value); return q; },
        in(field: string, values: string[]) { filters.push(row => values.includes(String(row[field]))); return q; },
        or(expression: string) { if (expression !== "status.eq.BOOK,hold_state.eq.pending") throw Error("unexpected or"); filters.push(row => row.status === "BOOK" || row.hold_state === "pending"); return q; },
        order(field: string) { order = field; return q; },
        range(from: number, to: number) { low = from; high = to; return q; },
        async then(resolve: (value: { data: unknown[]; error: null }) => unknown) {
          const raw = await tx.unsafe(`select * from public.${table}`);
          let rows = (raw as Record<string, unknown>[]).filter(row => filters.every(f => f(row)))
            .map(row => Object.fromEntries(Object.entries(row).map(([key, value]) =>
              [key, value instanceof Date
                ? key === "transaction_date_resolved" ? value.toISOString().slice(0, 10)
                  : value.toISOString() : value])));
          if (order) rows = rows.sort((a, b) => String(a[order!]).localeCompare(String(b[order!])));
          return resolve({ data: rows.slice(low, high + 1), error: null });
        },
      };
      return q;
    },
    async rpc(name: string, args: Record<string, unknown>) {
      if (name !== "apply_own_transfer_pairs") throw Error("unexpected RPC");
      try {
        const [row] = await tx<{ n: number }[]>`select public.apply_own_transfer_pairs(${tx.json(args.p_pairs as never)}::jsonb) as n`;
        return { data: row!.n, error: null };
      } catch (e) {
        return { data: null, error: { code: (e as { code?: string }).code, message: "invented failure" } };
      }
    },
  };
}

describe("#78 switch, access, and stored pair invariants", () => {
  it("AC34: seeded off/null; off and null suppress the runner and reject RPC; existing pairs survive off", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const f = await fixture(tx);
      const d = await add(tx, f, { number: B });
      const c = await add(tx, f, { account: f.accountB, direction: "CRDT" });
      expect(await tx`select enabled, window_days from public.pairing_settings`).toMatchObject([{ enabled: false, window_days: null }]);
      await become(tx, "authenticated", f.member);
      expect(await runOwnTransferPairing(client(tx))).toEqual({ ran: false, formed: 0 });
      expect((await attempt(tx, sp => sp`select public.apply_own_transfer_pairs(${sp.json([{ debitId: d, creditId: c, evidence: "number" }])}::jsonb)`)).code).toBe("PR001");
      await becomeOwner(tx); await on(tx);
      await become(tx, "authenticated", f.member);
      expect(await rpc(tx, d, c)).toBe(1);
      await becomeOwner(tx);
      await tx`update public.pairing_settings set enabled = false`;
      await become(tx, "authenticated", f.member);
      expect(await runOwnTransferPairing(client(tx))).toEqual({ ran: false, formed: 0 });
      expect(await members(tx)).toHaveLength(2);
      await becomeOwner(tx);
      await on(tx, null);
      await become(tx, "authenticated", f.member);
      expect(await runOwnTransferPairing(client(tx))).toEqual({ ran: false, formed: 0 });
      expect((await attempt(tx, sp => sp`select public.apply_own_transfer_pairs('[]'::jsonb)`)).code).toBe("PR001");
      expect(await members(tx)).toHaveLength(2);
    });
  });

  it("AC34: no application role may update the switch, including service_role; outsiders cannot run RPC", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const f = await fixture(tx);
      for (const role of ["anon", "authenticated", "service_role"] as const) {
        await become(tx, role, role === "authenticated" ? f.member : null);
        const result = await attempt(tx, sp => sp`update public.pairing_settings set enabled = true`);
        expect(result.refused, role).toBe(true);
        await becomeOwner(tx);
      }
      await become(tx, "anon", null);
      expect((await attempt(tx, sp => sp`select public.apply_own_transfer_pairs('[]'::jsonb)`)).refused).toBe(true);
      await becomeOwner(tx);
      await on(tx);
      await become(tx, "authenticated", (await tx<{ id: string }[]>`select id from auth.users where id <> ${f.member} limit 1`)[0]!.id);
      expect((await attempt(tx, sp => sp`select public.apply_own_transfer_pairs('[]'::jsonb)`)).code).toBe("42501");
    });
  });

  it("AC41: a direct second membership, and a pair left with one member at commit, are refused", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const f = await fixture(tx); await on(tx);
      const d = await add(tx, f, { number: B });
      const c = await add(tx, f, { account: f.accountB, direction: "CRDT" });
      const c2 = await add(tx, f, { account: f.accountB, direction: "CRDT", day: "2026-03-11" });
      const loneD = await add(tx, f, { number: B, amount: 33445 });
      const loneC = await add(tx, f, { account: f.accountB, direction: "CRDT", amount: 33445 });
      await become(tx, "authenticated", f.member);
      expect(await rpc(tx, d, c)).toBe(1);
      const conflict = await attempt(tx, async sp => {
        const [pair] = await sp<{ id: string }[]>`insert into public.transaction_pairs (debit_id, credit_id, evidence)
          values (${d}, ${c2}, 'number') returning id`;
        return sp`insert into public.transaction_pair_members (transaction_id, pair_id)
          values (${d}, ${pair!.id})`;
      });
      expect(conflict.refused).toBe(true);
      const lone = await attempt(tx, async sp => {
        const [pair] = await sp<{ id: string }[]>`insert into public.transaction_pairs (debit_id, credit_id, evidence)
          values (${loneD}, ${loneC}, 'number') returning id`;
        await sp`insert into public.transaction_pair_members (transaction_id, pair_id)
          values (${loneD}, ${pair!.id})`;
        return sp`set constraints transaction_pairs_complete immediate`;
      });
      expect(lone.refused).toBe(true);
      expect(await members(tx)).toHaveLength(2);
    });
  });

  it("AC22: direct writes reject invalid shape and an evidence-free automatic-looking pair", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const f = await fixture(tx); await on(tx);
      const d = await add(tx, f);
      const wrongAmount = await add(tx, f, { account: f.accountB, direction: "CRDT", amount: 22222 });
      const wrongDirection = await add(tx, f, { account: f.accountB, direction: "DBIT" });
      const late = await add(tx, f, { account: f.accountB, direction: "CRDT", day: "2026-03-15" });
      const hold = await add(tx, f, { account: f.accountB, direction: "CRDT", status: "HOLD" });
      await become(tx, "authenticated", f.member);
      for (const c of [wrongAmount, wrongDirection, late, hold]) {
        const result = await attempt(tx, sp => sp`insert into public.transaction_pairs (debit_id, credit_id, evidence)
          values (${d}, ${c}, 'number')`);
        expect(result.refused, c).toBe(true);
      }
      await becomeOwner(tx); // Bank fixtures cannot be inserted by a member.
      const noEvidence = await add(tx, f, { account: f.accountB, direction: "CRDT" });
      await become(tx, "authenticated", f.member);
      // AC22's "shall not pair" is violated by a member's direct table write.
      const bypass = await attempt(tx, async sp => {
        const [pair] = await sp<{ id: string }[]>`insert into public.transaction_pairs (debit_id, credit_id, evidence)
          values (${d}, ${noEvidence}, 'number') returning id`;
        await sp`insert into public.transaction_pair_members (transaction_id, pair_id)
          values (${d}, ${pair!.id}), (${noEvidence}, ${pair!.id})`;
        return sp`select id from public.transaction_pairs where id = ${pair!.id}`;
      });
      expect(bypass.refused, "AC22: amount/date alone must never create an automatic-looking pair").toBe(true);
    });
  });

  it("AC23: a direct automatic-looking category pair must reject a third-account number", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const f = await fixture(tx); await on(tx);
      const d = await add(tx, f, { category: f.own });
      const c = await add(tx, f, { account: f.accountB, direction: "CRDT", category: f.own, number: C });
      await become(tx, "authenticated", f.member);
      const forged = await attempt(tx, async sp => {
        const [pair] = await sp<{ id: string }[]>`insert into public.transaction_pairs (debit_id, credit_id, evidence)
          values (${d}, ${c}, 'category') returning id`;
        await sp`insert into public.transaction_pair_members (transaction_id, pair_id)
          values (${d}, ${pair!.id}), (${c}, ${pair!.id})`;
        return sp`select id from public.transaction_pairs where id = ${pair!.id}`;
      });
      expect(forged.refused, "AC23: a third-account number restricts this row away from the pair").toBe(true);
    });
  });
});

describe("#78 end-to-end planner -> database writer and carry", () => {
  it("AC21/22/23/24/25: number and category evidence pair; pending HOLD pairs; no-evidence, ZUS, 2x1, old and broken do not", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const f = await fixture(tx); await on(tx);
      const numberD = await add(tx, f, { number: B, amount: 10101 });
      const numberC = await add(tx, f, { account: f.accountB, direction: "CRDT", amount: 10101 });
      const catD = await add(tx, f, { category: f.own, amount: 20202 });
      const catC = await add(tx, f, { account: f.accountB, direction: "CRDT", category: f.own, amount: 20202 });
      await add(tx, f, { amount: 30303 }); await add(tx, f, { account: f.accountB, direction: "CRDT", amount: 30303 });
      await add(tx, f, { number: C, category: f.own, amount: 40404 });
      await add(tx, f, { account: f.accountB, direction: "CRDT", category: f.own, amount: 40404 });
      for (let i = 0; i < 2; i++) await add(tx, f, { number: B, amount: 50505, day: `2026-03-${10+i}` });
      await add(tx, f, { account: f.accountB, direction: "CRDT", amount: 50505 });
      const holdD = await add(tx, f, { number: B, amount: 60606, status: "HOLD" });
      const holdC = await add(tx, f, { account: f.accountB, direction: "CRDT", amount: 60606 });
      await add(tx, f, { number: B, amount: 70707, day: "2025-12-31" });
      await add(tx, f, { account: f.accountB, direction: "CRDT", amount: 70707, day: "2025-12-31" });
      const broken = await add(tx, f, { number: B, amount: 80808 });
      await add(tx, f, { account: f.accountB, direction: "CRDT", amount: 80808 });
      await tx`insert into public.transaction_pair_breaks (transaction_id) values (${broken})`;
      await become(tx, "service_role", null);
      expect(await runOwnTransferPairing(client(tx))).toEqual({ ran: true, formed: 3 });
      await becomeOwner(tx);
      const pairs = await tx<{ debit_id: string; credit_id: string; evidence: string }[]>`
        select debit_id, credit_id, evidence from public.transaction_pairs`;
      expect(pairs).toEqual(expect.arrayContaining([
        { debit_id: numberD, credit_id: numberC, evidence: "number" },
        { debit_id: catD, credit_id: catC, evidence: "category" },
        { debit_id: holdD, credit_id: holdC, evidence: "number" },
      ]));
      expect(pairs).toHaveLength(3);
    });
  });

  it("AC24: equal 2x2 groups pair by resolved-date order", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const f = await fixture(tx); await on(tx);
      const d1 = await add(tx, f, { number: B, day: "2026-04-01" });
      const d2 = await add(tx, f, { number: B, day: "2026-04-02" });
      const c1 = await add(tx, f, { account: f.accountB, direction: "CRDT", day: "2026-04-01" });
      const c2 = await add(tx, f, { account: f.accountB, direction: "CRDT", day: "2026-04-02" });
      await become(tx, "authenticated", f.member);
      expect(await runOwnTransferPairing(client(tx))).toEqual({ ran: true, formed: 2 });
      await becomeOwner(tx);
      expect(await tx`select debit_id, credit_id from public.transaction_pairs order by debit_id`).toEqual(expect.arrayContaining([
        { debit_id: d1, credit_id: c1 }, { debit_id: d2, credit_id: c2 },
      ]));
    });
  });

  it("AC26/27: a failed run preserves unpaired candidates; an unrelated later trigger catches them all", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const f = await fixture(tx); await on(tx);
      const d = await add(tx, f, { number: B });
      const c = await add(tx, f, { account: f.accountB, direction: "CRDT" });
      await become(tx, "authenticated", f.member);
      await tx`set local statement_timeout = '5s'`;
      // A failing RPC is induced without modifying production code.
      const failing = client(tx);
      failing.rpc = async () => ({ data: null, error: { code: "42501", message: "invented denial" } });
      await expect(runOwnTransferPairing(failing)).rejects.toThrow("apply_own_transfer_pairs failed");
      expect(await members(tx)).toHaveLength(0);
      // The next run is unrelated to these old rows; it scans all candidates.
      await becomeOwner(tx);
      await add(tx, f, { amount: 99999 });
      await become(tx, "authenticated", f.member);
      expect(await runOwnTransferPairing(client(tx))).toEqual({ ran: true, formed: 1 });
      expect((await members(tx)).map(m => m.transaction_id).sort()).toEqual([d, c].sort());
    });
  });

  it("AC29/30: formation and later category carry once, log source pair, never overwrite or carry back", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const f = await fixture(tx); await on(tx);
      const d = await add(tx, f, { number: B, category: f.other });
      const c = await add(tx, f, { account: f.accountB, direction: "CRDT" });
      const d2 = await add(tx, f, { number: B, amount: 54321 });
      const c2 = await add(tx, f, { account: f.accountB, direction: "CRDT", amount: 54321 });
      const d3 = await add(tx, f, { number: B, amount: 55555, category: f.other });
      const c3 = await add(tx, f, { account: f.accountB, direction: "CRDT", amount: 55555, category: f.own });
      await become(tx, "authenticated", f.member);
      expect(await rpc(tx, d, c)).toBe(1);
      expect(await tx`select category_id, category_source from public.transactions where id = ${c}`)
        .toMatchObject([{ category_id: f.other, category_source: "pair" }]);
      expect(await rpc(tx, d2, c2)).toBe(1);
      expect(await tx`select category_id from public.transactions where id in (${d2}, ${c2})`)
        .toMatchObject([{ category_id: null }, { category_id: null }]);
      await tx`update public.transactions set category_id = ${f.other}, category_source = 'manual' where id = ${d2}`;
      expect(await tx`select category_id, category_source from public.transactions where id = ${c2}`)
        .toMatchObject([{ category_id: f.other, category_source: "pair" }]);
      await tx`update public.transactions set category_id = ${f.own}, category_source = 'manual' where id = ${d}`;
      expect(await tx`select category_id from public.transactions where id = ${c}`)
        .toMatchObject([{ category_id: f.other }]);
      expect(await rpc(tx, d3, c3)).toBe(1);
      expect(await tx`select id, category_id, category_source from public.transactions where id in (${d3}, ${c3}) order by id`)
        .toEqual(expect.arrayContaining([
          { id: d3, category_id: f.other, category_source: "manual" },
          { id: c3, category_id: f.own, category_source: "manual" },
        ]));
      await becomeOwner(tx);
      for (const id of [c, c2]) {
        expect(await tx`select field, source from public.activity_log where entity_id = ${id} and field = 'category_id'`)
          .toMatchObject([{ field: "category_id", source: "pair" }]);
      }
      expect(await tx`select field, source from public.activity_log where entity_id = ${d2} and source = 'pair' and field = 'category_id'`).toHaveLength(0);
      const cleared = await tx<{ transaction_id: string }[]>`select transaction_id from public.transaction_cleared
        where user_id = ${f.member} and transaction_id in (${d}, ${c}, ${d2}, ${c2})`;
      expect(cleared.map(row => row.transaction_id).sort()).toEqual([d, d2].sort());
    });
  });

  it("AC42: one pair log per side and both closed-month ids are counted", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const f = await fixture(tx); await on(tx);
      const d = await add(tx, f, { number: B });
      const c = await add(tx, f, { account: f.accountB, direction: "CRDT" });
      await become(tx, "authenticated", f.member);
      await tx`insert into public.closed_months (month) values ('2026-03-01')`;
      const [closedRow] = await tx<{ closed_at: Date }[]>`
        select closed_at from public.closed_months where month = '2026-03-01'`;
      const closedAt = closedRow!.closed_at.toISOString();
      expect(await rpc(tx, d, c)).toBe(1);
      const logs = await tx`select entity_id, field, source from public.activity_log
        where entity_id in (${d}, ${c}) and field = 'pair'`;
      expect(logs).toHaveLength(2);
      expect(logs).toEqual(expect.arrayContaining([
        { entity_id: d, field: "pair", source: "pair" },
        { entity_id: c, field: "pair", source: "pair" },
      ]));
      // readChangedAfterClose is the production soft-close count input.
      const changed = await readChangedAfterClose(client(tx) as never, "2026-03", closedAt);
      expect(changed.has(d)).toBe(true);
      expect(changed.has(c)).toBe(true);
    });
  });
});

it("AC41: overlapping calls on two connections commit one complete pair only", async () => {
  const second = await connect();
  let connection: string | null = null;
  let accountA: string | null = null;
  let accountB: string | null = null;
  let payload: string | null = null;
  let debit: string | null = null;
  let credit: string | null = null;
  try {
    const [created] = await sql<{ id: string }[]>`insert into public.bank_connections
      (institution_name, eb_session_id, consent_valid_until, status)
      values ('Invented overlap bank', ${`invented-overlap-${crypto.randomUUID()}`},
        '2030-01-01', 'active') returning id`;
    connection = created!.id;
    const [a] = await sql<{ id: string }[]>`insert into public.accounts
      (connection_id, eb_account_uid, name, product, currency, kind, own_number)
      values (${connection}, ${`invented-A-${crypto.randomUUID()}`}, 'Invented A', 'Current',
        'PLN', 'current', ${A}) returning id`;
    accountA = a!.id;
    const [b] = await sql<{ id: string }[]>`insert into public.accounts
      (connection_id, eb_account_uid, name, product, currency, kind, own_number)
      values (${connection}, ${`invented-B-${crypto.randomUUID()}`}, 'Invented B', 'Current',
        'PLN', 'current', ${B}) returning id`;
    accountB = b!.id;
    const [raw] = await sql<{ id: string }[]>`insert into public.raw_payloads
      (connection_id, endpoint, page_index, payload, http_status)
      values (${connection}, '/invented', 0, '{}'::jsonb, 200) returning id`;
    payload = raw!.id;
    const [d] = await sql<{ id: string }[]>`insert into public.transactions
      (account_id, entry_reference, booking_date, transaction_date_resolved, status,
       amount_minor, currency, direction, raw_payload_id, counterparty_number)
      values (${accountA}, ${`invented-d-${crypto.randomUUID()}`}, '2026-04-15', '2026-04-15',
        'BOOK', 98765, 'PLN', 'DBIT', ${payload}, ${B}) returning id`;
    debit = d!.id;
    const [c] = await sql<{ id: string }[]>`insert into public.transactions
      (account_id, entry_reference, booking_date, transaction_date_resolved, status,
       amount_minor, currency, direction, raw_payload_id)
      values (${accountB}, ${`invented-c-${crypto.randomUUID()}`}, '2026-04-15', '2026-04-15',
        'BOOK', 98765, 'PLN', 'CRDT', ${payload}) returning id`;
    credit = c!.id;
    await sql`update public.pairing_settings set enabled = true, window_days = 3`;
    const dId = debit, cId = credit;
    const results = await Promise.all([
      sql.begin(async tx => { await become(tx, "service_role", null); return rpc(tx, dId!, cId!); }),
      second.begin(async tx => { await become(tx, "service_role", null); return rpc(tx, dId!, cId!); }),
    ]);
    expect(results.sort()).toEqual([0, 1]);
    const pairs = await sql`select id from public.transaction_pairs where debit_id = ${debit} and credit_id = ${credit}`;
    expect(pairs).toHaveLength(1);
    expect(await sql`select transaction_id from public.transaction_pair_members where pair_id = ${pairs[0]!.id}`)
      .toHaveLength(2);
    const [pk] = await sql<{ columns: string[] }[]>`select array_agg(a.attname order by u.ord) as columns
      from pg_constraint c join lateral unnest(c.conkey) with ordinality as u(attnum, ord) on true
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = u.attnum
      where c.conrelid = 'public.transaction_pair_members'::regclass and c.contype = 'p'`;
    expect(pk!.columns).toEqual(["transaction_id"]);
  } finally {
    // All fixtures in this test were committed to make two sessions race; explicit cleanup.
    if (debit && credit) {
      await sql`delete from public.activity_log where entity = 'transaction' and entity_id in (${debit}, ${credit})`;
      await sql`delete from public.transaction_pair_members where transaction_id in (${debit}, ${credit})`;
      await sql`delete from public.transaction_pairs where debit_id = ${debit} and credit_id = ${credit}`;
      await sql`delete from public.transactions where id in (${debit}, ${credit})`;
    }
    if (payload) await sql`delete from public.raw_payloads where id = ${payload}`;
    if (accountA && accountB) await sql`delete from public.accounts where id in (${accountA}, ${accountB})`;
    if (connection) await sql`delete from public.bank_connections where id = ${connection}`;
    await sql`update public.pairing_settings set enabled = false, window_days = null`;
    await second.end({ timeout: 5 });
  }
});

describe("#78 mutation probes (transaction-local schema mutations, rolled back)", () => {
  it("removing the membership primary key is detected by the AC41 schema assertion", async () => {
    await inRolledBackTransaction(sql, async tx => {
      await tx`alter table public.transaction_pair_members drop constraint transaction_pair_members_pkey`;
      const [row] = await tx<{ n: number }[]>`select count(*)::int as n from pg_constraint
        where conrelid = 'public.transaction_pair_members'::regclass and contype = 'p'`;
      expect(() => expect(row!.n).toBe(1)).toThrow();
    });
  });

  it("removing both carry triggers is detected by the AC29 and AC30 category assertions", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const f = await fixture(tx); await on(tx);
      const d = await add(tx, f, { number: B, category: f.other });
      const c = await add(tx, f, { account: f.accountB, direction: "CRDT" });
      const d2 = await add(tx, f, { number: B, amount: 45678 });
      const c2 = await add(tx, f, { account: f.accountB, direction: "CRDT", amount: 45678 });
      await tx`alter table public.transaction_pair_members disable trigger transaction_pair_members_carry`;
      await tx`alter table public.transactions disable trigger transactions_carry_category_to_partner`;
      await become(tx, "authenticated", f.member);
      expect(await rpc(tx, d, c)).toBe(1);
      const [afterFormation] = await tx<{ category_id: string | null }[]>`
        select category_id from public.transactions where id = ${c}`;
      expect(() => expect(afterFormation!.category_id).toBe(f.other)).toThrow();
      expect(await rpc(tx, d2, c2)).toBe(1);
      await tx`update public.transactions set category_id = ${f.other}, category_source = 'manual'
        where id = ${d2}`;
      const [afterLater] = await tx<{ category_id: string | null }[]>`
        select category_id from public.transactions where id = ${c2}`;
      expect(() => expect(afterLater!.category_id).toBe(f.other)).toThrow();
    });
  });
});

it("AC26/27 plumbing: sync, upload and own-transfer pick invoke pairing after their write and isolate its failure", () => {
  const source = (relative: string) => readFileSync(new URL(`../../${relative}`, import.meta.url), "utf8");
  const cases = [
    { text: source("supabase/functions/sync/index.ts"), written: "await runSync(ports)", pair: "await runOwnTransferPairing(supabase)" },
    { text: source("src/lib/sosna/upload.ts"), written: 'supabase.rpc("upload_sosna_file"', pair: "await runOwnTransferPairing(supabase)" },
    // #171 round 2 (/cto, justified): the pick's pairing call carries the run id that stamps the pairs it forms.
    { text: source("src/lib/transakcje/pick.ts"), written: 'supabase.rpc("pick_category"', pair: "await runOwnTransferPairing(supabase, runId)" },
  ];
  for (const { text, written, pair } of cases) {
    const writeAt = text.indexOf(written);
    const pairAt = text.indexOf(pair);
    expect(writeAt, `missing committed write: ${written}`).toBeGreaterThan(-1);
    expect(pairAt, `missing post-write pairing: ${pair}`).toBeGreaterThan(writeAt);
    expect(text.slice(pairAt, pairAt + 220)).toMatch(/catch\s*\{/);
  }
  const pick = cases[2]!.text;
  expect(pick).toContain("pairAfterOwnTransferPick(supabase, categoryId, runId)");
  expect(pick.slice(pick.indexOf("async function pairAfterOwnTransferPick"), pick.indexOf("const MAX_BULK")))
    .toMatch(/is_own_transfer[^]*?await runOwnTransferPairing\(supabase, runId\)/);
  expect(pick).toContain("return applyPlan(supabase, plan.writes, ids, categoryId, merchantNames(transactions))");
});

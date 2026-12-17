/** #85 verification: invented values only; database fixtures always roll back. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";
import { findLinkCandidates, looksLikeOwnTransfer } from "../../supabase/functions/_shared/pairs/candidates.ts";
import type { PairCandidate } from "../../supabase/functions/_shared/pairs/match.ts";
import { computeTotals } from "../../supabase/functions/_shared/month/net.ts";
import { readChangedAfterClose } from "../../src/lib/month-lock/changes.ts";
import { attempt, become, becomeOwner, connect, createUser, inRolledBackTransaction, insertAccount, provision, seedHousehold } from "../rls/support.ts";

let sql: Sql;
beforeAll(async () => { sql = await connect(); }, 30_000);
afterAll(async () => { if (sql) await sql.end({ timeout: 5 }); });

const numberA = "PL11111111111111111111111111";
const numberB = "PL22222222222222222222222222";
type F = { member: string; outsider: string; a: string; b: string; payload: string; category: string };
async function fixture(tx: TransactionSql): Promise<F> {
  const h = await seedHousehold(tx);
  const b = await insertAccount(tx, h.connectionId);
  await tx`update public.accounts set own_number = ${numberA} where id = ${h.accountId}`;
  await tx`update public.accounts set own_number = ${numberB} where id = ${b}`;
  return { member: h.memberId, outsider: h.outsiderId, a: h.accountId, b, payload: h.rawPayloadId, category: h.categoryId };
}
async function row(tx: TransactionSql, f: F, options: {
  account?: string | null; direction?: "DBIT" | "CRDT"; day?: string; amount?: number;
  currency?: string; status?: "BOOK" | "HOLD"; category?: string | null;
  source?: "manual" | "merchant" | "pair" | null; number?: string | null;
} = {}): Promise<string> {
  const account = options.account === undefined ? f.a : options.account;
  const direction = options.direction ?? "DBIT";
  const day = options.day ?? "2026-03-10";
  const status = options.status ?? "BOOK";
  const category = options.category ?? null;
  if (account === null) {
    const [cash] = await tx<{ id: string }[]>`insert into public.transactions
      (origin, transaction_date_resolved, status, amount_minor, currency, direction,
       category_id, category_source, merchant_display)
      values ('manual', ${day}, 'BOOK', ${options.amount ?? 4321}, 'PLN', ${direction},
        ${f.category}, 'manual', 'Invented cash') returning id`;
    return cash!.id;
  }
  const [created] = await tx<{ id: string }[]>`insert into public.transactions
    (account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved,
     status, amount_minor, currency, direction, raw_payload_id, category_id, category_source,
     counterparty_number, merchant_display)
    values (${account}, ${`made-up-${crypto.randomUUID()}`}, ${status === "BOOK" ? day : null},
      ${day}, ${day}, ${status}, ${options.amount ?? 4321}, ${options.currency ?? "PLN"},
      ${direction}, ${f.payload}, ${category}, ${options.source ?? (category ? "manual" : null)},
      ${options.number ?? null}, 'Invented payment') returning id`;
  return created!.id;
}
async function window(tx: TransactionSql, days: number | null = 3) {
  await tx`update public.pairing_settings set enabled = false, window_days = ${days}`;
}
async function link(tx: TransactionSql, first: string, second: string): Promise<string> {
  const [r] = await tx<{ id: string }[]>`select public.link_own_transfer_pair(${first}, ${second}) as id`;
  return r!.id;
}
async function breakPair(tx: TransactionSql, id: string) {
  const [r] = await tx<{ result: { debitId: string; creditId: string; clearedTransactionIds: string[] } }[]>`
    select public.break_own_transfer_pair(${id}) as result`;
  return r!.result;
}
async function memberIds(tx: TransactionSql, ids: string[]): Promise<string[]> {
  const result = await tx<{ transaction_id: string }[]>`select transaction_id from public.transaction_pair_members
    where transaction_id in ${tx(ids)} order by transaction_id`;
  return result.map(r => r.transaction_id);
}
async function logRows(tx: TransactionSql, ids: string[]) {
  return tx<{ actor: string; entity_id: string; field: string; source: string; old_value: unknown; new_value: unknown }[]>`
    select actor, entity_id, field, source, old_value, new_value from public.activity_log
    where entity_id in ${tx(ids)} and field = 'pair' order by id`;
}
async function totals(tx: TransactionSql, ids: string[]) {
  const records = await tx<{ amount_minor: number; currency: string; direction: "DBIT" | "CRDT";
    category_id: string | null; own: boolean | null; excluded_from_totals: boolean; paired: boolean }[]>`
    select t.amount_minor, t.currency, t.direction, t.category_id, k.is_own_transfer as own,
      t.excluded_from_totals, m.transaction_id is not null as paired
    from public.transactions t left join public.categories k on k.id = t.category_id
    left join public.transaction_pair_members m on m.transaction_id = t.id where t.id in ${tx(ids)}`;
  return computeTotals(records.map(r => ({ amountMinor: Number(r.amount_minor), currency: r.currency,
    direction: r.direction, categoryId: r.category_id, categoryIsOwnTransfer: r.own ?? false,
    excludedFromTotals: r.excluded_from_totals, paired: r.paired })), "PLN");
}
// A transaction-scoped PostgREST-shaped reader; production code chooses the counted fields.
function changeReader(tx: TransactionSql) {
  return { from(table: string) {
    const predicates: Array<(r: Record<string, unknown>) => boolean> = [];
    let low = 0, high = Infinity;
    const q = {
      select(columns: string) { void columns; return q; },
      eq(field: string, value: unknown) { predicates.push(r => r[field] === value); return q; },
      gt(field: string, value: string) { predicates.push(r => String(r[field]) > value); return q; },
      gte(field: string, value: string) { predicates.push(r => String(r[field]) >= value); return q; },
      lt(field: string, value: string) { predicates.push(r => String(r[field]) < value); return q; },
      in(field: string, values: string[]) { predicates.push(r => values.includes(String(r[field]))); return q; },
      or(filter: string) { void filter; predicates.push(r => r.status === "BOOK" || r.hold_state === "pending"); return q; },
      order(field: string) { void field; return q; },
      range(from: number, to: number) { low = from; high = to; return q; },
      async then(resolve: (value: { data: Record<string, unknown>[]; error: null }) => unknown) {
        const rows = await tx.unsafe(`select * from public.${table}`);
        const normalised = (rows as Record<string, unknown>[]).map(r => Object.fromEntries(
          Object.entries(r).map(([key, value]) => [key, value instanceof Date
            ? key === "transaction_date_resolved" ? value.toISOString().slice(0, 10) : value.toISOString() : value])));
        return resolve({ data: normalised.filter(r => predicates.every(p => p(r))).slice(low, high + 1), error: null });
      },
    };
    return q;
  } };
}

const base: PairCandidate = { id: "a", accountId: "one", status: "BOOK", direction: "DBIT",
  amountMinor: 4321, currency: "PLN", resolvedDate: "2026-03-10", categoryId: null,
  counterpartyNumber: null, paired: false, brokenByMember: false };
const candidate = (id: string, changes: Partial<PairCandidate> = {}): PairCandidate =>
  ({ ...base, id, accountId: "two", direction: "CRDT", ...changes });

describe("#85 pure manual candidate rules", () => {
  it("AC33/S15: null window gives none; broken rows remain; filters every disqualifier and orders distance, date, id", () => {
    const good = [candidate("nearest", { resolvedDate: "2026-03-10", brokenByMember: true }),
      candidate("earlier", { resolvedDate: "2026-03-09" }), candidate("later", { resolvedDate: "2026-03-11" }),
      candidate("last", { resolvedDate: "2026-03-13" })];
    const bad = [candidate("self", { id: "a" }), candidate("account", { accountId: "one" }),
      candidate("direction", { direction: "DBIT" }), candidate("amount", { amountMinor: 4322 }),
      candidate("currency", { currency: "EUR" }), candidate("old", { resolvedDate: "2025-12-31" }),
      candidate("far", { resolvedDate: "2026-03-14" }), candidate("paired", { paired: true }),
      candidate("hold", { status: "HOLD" })];
    expect(findLinkCandidates({ row: base, others: [...bad, ...good], windowDays: null })).toEqual([]);
    expect(findLinkCandidates({ row: base, others: [...bad, ...good], windowDays: 3 }).map(r => r.id))
      .toEqual(["nearest", "earlier", "later", "last"]);
    for (const changes of [{ status: "HOLD" }, { paired: true }, { resolvedDate: "2025-12-31" }]) {
      expect(findLinkCandidates({ row: { ...base, ...changes }, others: good, windowDays: 3 })).toEqual([]);
    }
  });

  it("S15: own-transfer category or another own number, but not the row's own account number", () => {
    const accounts = [{ id: "one", ownNumber: numberA }, { id: "two", ownNumber: numberB }];
    const ownTransferCategoryIds = new Set(["own-category"]);
    const looks = (changes: Partial<PairCandidate>) => looksLikeOwnTransfer({
      row: { ...base, ...changes }, accounts, ownTransferCategoryIds,
    });
    expect(looks({ categoryId: "own-category" })).toBe(true);
    expect(looks({ counterpartyNumber: numberB })).toBe(true);
    expect(looks({ counterpartyNumber: numberA })).toBe(false);
    expect(looks({ categoryId: "ordinary" })).toBe(false);
  });
});

describe("#85 member link and break", () => {
  it("AC32/33/34/S13/S16/AC42: off still allows link, break clears only carried category, logs both, and undo carries again", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const f = await fixture(tx); await window(tx);
      const debit = await row(tx, f, { category: f.category, source: "manual" });
      const credit = await row(tx, f, { account: f.b, direction: "CRDT" });
      await become(tx, "authenticated", f.member);
      const pairId = await link(tx, credit, debit); // reverse arguments must be accepted
      expect(await memberIds(tx, [debit, credit])).toEqual([debit, credit].sort());
      const formed = await logRows(tx, [debit, credit]);
      expect(formed).toHaveLength(2);
      expect(formed.map(r => [r.entity_id, r.actor, r.source]).sort()).toEqual([
        [debit, f.member, "manual"], [credit, f.member, "manual"],
      ].sort());
      expect(await tx`select evidence, formed_by from public.transaction_pairs where id = ${pairId}`)
        .toMatchObject([{ evidence: "manual", formed_by: f.member }]);
      expect(await tx`select category_id, category_source from public.transactions where id = ${credit}`)
        .toMatchObject([{ category_id: f.category, category_source: "pair" }]);
      const undone = await breakPair(tx, credit);
      expect(undone).toEqual({ debitId: debit, creditId: credit, clearedTransactionIds: [credit] });
      expect(await memberIds(tx, [debit, credit])).toEqual([]);
      expect(await tx`select category_id, category_source from public.transactions where id = ${credit}`)
        .toMatchObject([{ category_id: null, category_source: null }]);
      expect(await tx`select category_id, category_source from public.transactions where id = ${debit}`)
        .toMatchObject([{ category_id: f.category, category_source: "manual" }]);
      expect(await tx`select actor, field, source, old_value, new_value from public.activity_log
        where entity_id = ${credit} and field = 'category_id' order by id`)
        .toMatchObject([
          { actor: f.member, field: "category_id", source: "pair", old_value: null, new_value: f.category },
          { actor: f.member, field: "category_id", source: "pair", old_value: f.category, new_value: null },
        ]);
      expect((await tx<{ transaction_id: string }[]>`select transaction_id from public.transaction_pair_breaks
        where transaction_id in (${debit}, ${credit})`).map(r => r.transaction_id).sort()).toEqual([debit, credit].sort());
      const logs = await logRows(tx, [debit, credit]);
      expect(logs).toHaveLength(4);
      expect(logs.slice(2).map(r => [r.entity_id, r.actor, r.source, r.new_value]).sort())
        .toEqual([[debit, f.member, "manual", null], [credit, f.member, "manual", null]].sort());
      await link(tx, debit, credit);
      expect(await tx`select category_id, category_source from public.transactions where id = ${credit}`)
        .toMatchObject([{ category_id: f.category, category_source: "pair" }]);
    });
  });

  it("AC25: a broken pair cannot be automatically re-paired, although it can be linked manually", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const f = await fixture(tx); await window(tx);
      const debit = await row(tx, f, { number: numberB });
      const credit = await row(tx, f, { account: f.b, direction: "CRDT" });
      await become(tx, "authenticated", f.member);
      await link(tx, debit, credit); await breakPair(tx, debit);
      await becomeOwner(tx); await tx`update public.pairing_settings set enabled = true`;
      await become(tx, "authenticated", f.member);
      const [result] = await tx<{ n: number }[]>`select public.apply_own_transfer_pairs(
        ${tx.json([{ debitId: debit, creditId: credit, evidence: "number" }])}::jsonb) as n`;
      expect(result!.n).toBe(0);
      expect(await memberIds(tx, [debit, credit])).toEqual([]);
      await link(tx, debit, credit);
      expect(await memberIds(tx, [debit, credit])).toHaveLength(2);
    });
  });

  it("S16: undo restores the link but cannot restore a carry when neither side retains a category", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const f = await fixture(tx); await window(tx);
      const d = await row(tx, f, { category: f.category, source: "manual" });
      const c = await row(tx, f, { account: f.b, direction: "CRDT" });
      await become(tx, "authenticated", f.member);
      await link(tx, d, c);
      const answer = await breakPair(tx, d);
      await tx`update public.transactions set category_id = null, category_source = null where id = ${d}`;
      await link(tx, answer.debitId, answer.creditId);
      expect(await memberIds(tx, [d, c])).toHaveLength(2);
      expect(await tx`select category_id from public.transactions where id in (${d}, ${c})`)
        .toEqual([{ category_id: null }, { category_id: null }]);
    });
  });

  it("AC27/R10: month totals exclude a pair, then follow each row's own category after break", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const f = await fixture(tx); await window(tx);
      const debit = await row(tx, f, { category: f.category, source: "manual" });
      const credit = await row(tx, f, { account: f.b, direction: "CRDT" });
      await become(tx, "authenticated", f.member);
      expect(await totals(tx, [debit, credit])).toEqual({ incomeMinor: 4321, expensesMinor: -4321, remainderMinor: 0 });
      await link(tx, debit, credit);
      expect(await totals(tx, [debit, credit])).toEqual({ incomeMinor: 0, expensesMinor: 0, remainderMinor: 0 });
      await breakPair(tx, debit);
      expect(await totals(tx, [debit, credit])).toEqual({ incomeMinor: 4321, expensesMinor: -4321, remainderMinor: 0 });
      // A later merchant category is not a carried category and survives another break.
      await tx`update public.transactions set category_id = ${f.category}, category_source = 'merchant' where id = ${credit}`;
      await link(tx, debit, credit);
      await breakPair(tx, credit);
      expect(await tx`select category_id, category_source from public.transactions where id = ${credit}`)
        .toMatchObject([{ category_id: f.category, category_source: "merchant" }]);
    });
  });

  it("AC42 / soft-close AC7: link and break each change two distinct closed-month rows", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const f = await fixture(tx); await window(tx);
      const d = await row(tx, f), c = await row(tx, f, { account: f.b, direction: "CRDT" });
      await tx`update public.transactions set inserted_at = '2026-03-01T00:00:00Z' where id in (${d}, ${c})`;
      await tx`insert into public.closed_months (month, closed_at, closed_by)
        values ('2026-03-01', '2026-03-31T00:00:00Z', ${f.member})`;
      await become(tx, "authenticated", f.member);
      await link(tx, d, c);
      const listedIds = new Set([d, c]);
      const changedListed = async () => [...await readChangedAfterClose(
        changeReader(tx) as never, "2026-03", "2026-03-31T00:00:00Z",
      )].filter(id => listedIds.has(id)).sort();
      expect(await changedListed()).toEqual([d, c].sort());
      // Treat formation as before a fresh close: the break by itself must count.
      await becomeOwner(tx);
      await tx`update public.activity_log set at = '2026-03-01T00:00:00Z'
        where entity_id in (${d}, ${c})`;
      await become(tx, "authenticated", f.member);
      expect(await changedListed()).toEqual([]);
      await breakPair(tx, d);
      expect(await changedListed()).toEqual([d, c].sort());
    });
  });

  it("AC32: direct member deletion behaves like break; transaction cascade is not a break", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const f = await fixture(tx); await window(tx);
      const debit = await row(tx, f, { category: f.category, source: "manual" });
      const credit = await row(tx, f, { account: f.b, direction: "CRDT" });
      await become(tx, "authenticated", f.member);
      const pairId = await link(tx, debit, credit);
      await tx`delete from public.transaction_pairs where id = ${pairId}`;
      expect(await memberIds(tx, [debit, credit])).toEqual([]);
      expect(await tx`select category_id, category_source from public.transactions where id = ${credit}`)
        .toMatchObject([{ category_id: null, category_source: null }]);
      expect(await tx`select transaction_id from public.transaction_pair_breaks where transaction_id in (${debit}, ${credit})`).toHaveLength(2);
      expect(await logRows(tx, [debit, credit])).toHaveLength(4);
    });
    await inRolledBackTransaction(sql, async tx => {
      const f = await fixture(tx); await window(tx);
      const debit = await row(tx, f), credit = await row(tx, f, { account: f.b, direction: "CRDT" });
      await become(tx, "authenticated", f.member); await link(tx, debit, credit);
      await becomeOwner(tx); await tx`delete from public.transactions where id = ${debit}`;
      expect(await tx`select * from public.transaction_pairs where debit_id = ${debit}`).toHaveLength(0);
      expect(await tx`select * from public.transaction_pair_breaks where transaction_id = ${credit}`).toHaveLength(0);
      expect(await logRows(tx, [debit, credit])).toHaveLength(2);
    });
  });

  it("AC33: each stated refusal code leaves no pair or break mark", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const f = await fixture(tx); await window(tx);
      const debit = await row(tx, f);
      const good = await row(tx, f, { account: f.b, direction: "CRDT" });
      const expired = await row(tx, f, { account: f.b, direction: "CRDT", status: "HOLD" });
      await tx`update public.transactions set hold_state = 'expired' where id = ${expired}`;
      const cases: Array<[string, string, string]> = [
        [debit, debit, "PR004"],
        [debit, crypto.randomUUID(), "PR005"],
        [debit, expired, "PR007"],
        [debit, await row(tx, f, { account: null, direction: "CRDT" }), "PR008"],
        [debit, await row(tx, f, { direction: "CRDT" }), "PR009"],
        [debit, await row(tx, f, { account: f.b }), "PR010"],
        [debit, await row(tx, f, { account: f.b, direction: "CRDT", amount: 4322 }), "PR011"],
        [debit, await row(tx, f, { account: f.b, direction: "CRDT", currency: "EUR" }), "PR011"],
        [debit, await row(tx, f, { account: f.b, direction: "CRDT", day: "2025-12-31" }), "PR012"],
        [debit, await row(tx, f, { account: f.b, direction: "CRDT", day: "2026-03-14" }), "PR013"],
      ];
      const [beforeLogs] = await tx<{ n: number }[]>`select count(*)::integer as n from public.activity_log where field = 'pair'`;
      const [beforeBreaks] = await tx<{ n: number }[]>`select count(*)::integer as n from public.transaction_pair_breaks`;
      const [beforePairs] = await tx<{ n: number }[]>`select count(*)::integer as n from public.transaction_pairs`;
      await become(tx, "authenticated", f.member);
      for (const [a, b, code] of cases) {
        const result = await attempt(tx, sp => sp`select public.link_own_transfer_pair(${a}, ${b})`);
        expect(result.code, `${code} for ${a} ${b}`).toBe(code);
        expect(await memberIds(tx, [debit, good])).toEqual([]);
        expect(await tx`select id from public.transaction_pairs`).toHaveLength(beforePairs!.n);
        expect(await tx`select id from public.activity_log where field = 'pair'`).toHaveLength(beforeLogs!.n);
        expect(await tx`select transaction_id from public.transaction_pair_breaks`).toHaveLength(beforeBreaks!.n);
      }
      const nullId = await attempt(tx, sp => sp`select public.link_own_transfer_pair(null, ${good})`);
      expect(nullId.code).toBe("PR004");
      await becomeOwner(tx); await window(tx, null); await become(tx, "authenticated", f.member);
      expect((await attempt(tx, sp => sp`select public.link_own_transfer_pair(${debit}, ${good})`)).code).toBe("PR003");
      await becomeOwner(tx); await window(tx); await become(tx, "authenticated", f.member);
      await link(tx, debit, good);
      expect((await attempt(tx, sp => sp`select public.link_own_transfer_pair(${debit}, ${good})`)).code).toBe("PR006");
      expect((await attempt(tx, sp => sp`select public.break_own_transfer_pair(null)`)).code).toBe("PR004");
      expect((await attempt(tx, sp => sp`select public.break_own_transfer_pair(${crypto.randomUUID()})`)).code).toBe("PR005");
      await becomeOwner(tx); // Imported fixture creation is an owner operation.
      const loose = await row(tx, f);
      await become(tx, "authenticated", f.member);
      expect((await attempt(tx, sp => sp`select public.break_own_transfer_pair(${loose})`)).code).toBe("PR014");
      expect((await attempt(tx, sp => sp.unsafe("select public.link_own_transfer_pair('not-a-uuid','also-not')"))).code)
        .toBe("22P02");
    });
  });

  it("Privileges: outsider and aal1 cannot link, break or delete; members cannot write membership or break marks", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const f = await fixture(tx); await window(tx);
      const d = await row(tx, f), c = await row(tx, f, { account: f.b, direction: "CRDT" });
      for (const [who, aal] of [[f.outsider, "aal2"], [f.member, "aal1"]] as const) {
        await become(tx, "authenticated", who, aal);
        expect((await attempt(tx, sp => sp`select public.link_own_transfer_pair(${d}, ${c})`)).code).toBe("42501");
        expect((await attempt(tx, sp => sp`select public.break_own_transfer_pair(${d})`)).code).toBe("42501");
        await becomeOwner(tx);
      }
      await become(tx, "authenticated", f.member);
      const pair = await link(tx, d, c);
      for (const [who, aal] of [[f.outsider, "aal2"], [f.member, "aal1"]] as const) {
        await becomeOwner(tx); await become(tx, "authenticated", who, aal);
        expect((await attempt(tx, sp => sp`delete from public.transaction_pairs where id = ${pair}`)).rowCount).toBe(0);
      }
      await becomeOwner(tx); await become(tx, "authenticated", f.member);
      expect((await attempt(tx, sp => sp`insert into public.transaction_pair_breaks (transaction_id) values (${d})`)).code).toBe("42501");
      expect((await attempt(tx, sp => sp`delete from public.household_members where user_id = ${f.member}`)).code).toBe("42501");
      for (const table of ["public.household_members", "public.transaction_pair_breaks"]) {
        for (const privilege of ["INSERT", "UPDATE", "DELETE"]) {
          const [grant] = await tx<{ allowed: boolean }[]>`select has_table_privilege('authenticated',
            ${table}, ${privilege}) as allowed`;
          expect(grant!.allowed, `${table} ${privilege}`).toBe(false);
        }
      }
      const [privilege] = await tx<{ allowed: boolean }[]>`select has_function_privilege('authenticated',
        'public.record_transaction_pair_break()', 'EXECUTE') as allowed`;
      expect(privilege!.allowed).toBe(false);
    });
  });
});

it("AC41: two members concurrently linking one row to different partners leave exactly one complete pair", async () => {
  const second = await connect();
  const saved = await sql<{ enabled: boolean; window_days: number | null }[]>`
    select enabled, window_days from public.pairing_settings`;
  let people: string[] = [], connection: string | null = null, accounts: string[] = [];
  let payload: string | null = null, transactions: string[] = [];
  try {
    const created = await sql.begin(async tx => {
      const first = await createUser(tx, "race-a"), other = await createUser(tx, "race-b");
      await provision(tx, first); await provision(tx, other);
      const [conn] = await tx<{ id: string }[]>`insert into public.bank_connections
        (institution_name, eb_session_id, consent_valid_until, status)
        values ('Invented concurrent bank', ${`invented-${crypto.randomUUID()}`}, '2030-01-01', 'active') returning id`;
      const ids: string[] = [];
      for (let i = 0; i < 3; i++) {
        const [a] = await tx<{ id: string }[]>`insert into public.accounts
          (connection_id, eb_account_uid, name, product, currency, kind)
          values (${conn!.id}, ${`invented-account-${crypto.randomUUID()}`}, 'Invented account',
            'Current', 'PLN', 'current') returning id`;
        ids.push(a!.id);
      }
      const [raw] = await tx<{ id: string }[]>`insert into public.raw_payloads
        (connection_id, endpoint, page_index, payload, http_status)
        values (${conn!.id}, '/invented', 0, '{}'::jsonb, 200) returning id`;
      const txIds: string[] = [];
      for (let i = 0; i < 3; i++) {
        const [r] = await tx<{ id: string }[]>`insert into public.transactions
          (account_id, entry_reference, booking_date, transaction_date_resolved, status,
           amount_minor, currency, direction, raw_payload_id)
          values (${ids[i]!}, ${`invented-race-${crypto.randomUUID()}`}, '2026-04-10', '2026-04-10',
            'BOOK', 8765, 'PLN', ${i === 0 ? "DBIT" : "CRDT"}, ${raw!.id}) returning id`;
        txIds.push(r!.id);
      }
      await tx`update public.pairing_settings set enabled = false, window_days = 3`;
      return { first, other, connection: conn!.id, accounts: ids, payload: raw!.id, transactions: txIds };
    });
    people = [created.first, created.other]; connection = created.connection;
    accounts = created.accounts; payload = created.payload; transactions = created.transactions;
    const results = await Promise.all([
      sql.begin(async tx => { await become(tx, "authenticated", people[0]!);
        return attempt(tx, sp => sp`select public.link_own_transfer_pair(${transactions[0]!}, ${transactions[1]!})`); }),
      second.begin(async tx => { await become(tx, "authenticated", people[1]!);
        return attempt(tx, sp => sp`select public.link_own_transfer_pair(${transactions[0]!}, ${transactions[2]!})`); }),
    ]);
    expect(results.map(r => r.code).sort()).toEqual([null, "PR006"].sort());
    const pairs = await sql<{ id: string }[]>`select id from public.transaction_pairs
      where debit_id = ${transactions[0]!}`;
    expect(pairs).toHaveLength(1);
    expect(await sql`select transaction_id from public.transaction_pair_members where pair_id = ${pairs[0]!.id}`)
      .toHaveLength(2);
  } finally {
    if (transactions.length) {
      await sql`delete from public.transaction_pairs where debit_id = ${transactions[0]!}`;
      await sql`delete from public.activity_log where entity = 'transaction' and entity_id in ${sql(transactions)}`;
      await sql`delete from public.transactions where id in ${sql(transactions)}`;
    }
    if (payload) await sql`delete from public.raw_payloads where id = ${payload}`;
    if (accounts.length) await sql`delete from public.accounts where id in ${sql(accounts)}`;
    if (connection) await sql`delete from public.bank_connections where id = ${connection}`;
    if (people.length) {
      await sql`delete from public.household_members where user_id in ${sql(people)}`;
      await sql`delete from auth.users where id in ${sql(people)}`;
    }
    await sql`update public.pairing_settings set enabled = ${saved[0]!.enabled}, window_days = ${saved[0]!.window_days}`;
    await second.end({ timeout: 5 });
  }
});

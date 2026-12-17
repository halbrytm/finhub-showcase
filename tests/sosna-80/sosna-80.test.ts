/** AC40 verifier: all numbers and payloads here are invented. DB fixtures roll back. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Sql, TransactionSql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { normaliseLazurPage } from "../../supabase/functions/_shared/normalise/lazur.ts";
import { normaliseOrbitaPage } from "../../supabase/functions/_shared/normalise/orbita.ts";
import { toUpsertRow } from "../../supabase/functions/_shared/normalise/transaction.ts";
import { connect, inRolledBackTransaction } from "../rls/support.ts";

const migration = readFileSync(fileURLToPath(new URL("../../supabase/migrations/20261004180000_counterparty_backfill.sql", import.meta.url)), "utf8");
const digits = "1".repeat(26);
const own = "2".repeat(26);
const generic = "gb82 west 1234 5698 7654 32";
const context = { accountId: "11111111-1111-4111-8111-111111111111", rawPayloadId: "22222222-2222-4222-8222-222222222222" };

function payload(ref: string, direction: "DBIT" | "CRDT", counterparty: unknown, holder: unknown = { other: { identification: own } }) {
  return {
    entry_reference: ref, status: "BOOK", booking_date: "2026-02-01", transaction_date: "2026-02-01",
    transaction_amount: { amount: "12.34", currency: "PLN" }, credit_debit_indicator: direction,
    creditor_account: direction === "DBIT" ? counterparty : holder,
    debtor_account: direction === "CRDT" ? counterparty : holder,
  };
}
function mapped(raw: ReturnType<typeof payload>) {
  return normaliseLazurPage({ transactions: [raw] }, context).transactions[0]!.counterpartyNumber;
}

const cases: Array<[string, "DBIT" | "CRDT", unknown, string | null]> = [
  ["bare", "DBIT", { iban: null, other: { identification: digits } }, `PL${digits}`],
  ["spaced", "CRDT", { other: { identification: ` ${digits.slice(0, 13)} ${digits.slice(13)} ` } }, `PL${digits}`],
  ["iban-wins", "DBIT", { iban: generic, other: { identification: digits } }, "GB82WEST12345698765432"],
  ["iban-normalised", "CRDT", { iban: ` pl ${digits.slice(0, 13)} ${digits.slice(13)} ` }, `PL${digits}`],
  ["letter-bban", "DBIT", { other: { identification: `A${digits.slice(1)}` } }, null],
  ["short-bban", "CRDT", { other: { identification: digits.slice(1) } }, null],
  ["empty", "DBIT", { iban: "", other: { identification: "" } }, null],
  // /cto, round 2: an empty or whitespace `iban` carries no number and counts as absent, so the
  // BBAN in `other.identification` is used (the brief's "non-null iban wins" meant a filled one).
  ["empty-iban-is-absent", "DBIT", { iban: "", other: { identification: digits } }, `PL${digits}`],
  ["whitespace-iban-is-absent", "CRDT", { iban: "   ", other: { identification: digits } }, `PL${digits}`],
  ["json-null", "CRDT", null, null],
  ["missing-object", "DBIT", undefined, null],
  ["invalid-iban", "DBIT", { iban: "not an iban", other: { identification: digits } }, null],
];

describe("Sosna #80 AC40 — new-row mapping", () => {
  it.each(cases)("%s reads only the %s counterparty and normalises its number", (_label, direction, account, expected) => {
    const row = payload(`invented-${crypto.randomUUID()}`, direction, account);
    expect(mapped(row)).toBe(expected);
    expect(toUpsertRow(normaliseLazurPage({ transactions: [row] }, context).transactions[0]!).counterparty_number).toBe(expected);
  });
  it("never substitutes the holder's side and never guesses for Orbita", () => {
    for (const direction of ["DBIT", "CRDT"] as const) {
      const row = payload(`invented-${direction}`, direction, null);
      expect(mapped(row)).toBeNull();
      expect(normaliseOrbitaPage({ transactions: [row] }, context).transactions[0]!.counterpartyNumber).toBeNull();
    }
  });
  it("a duplicate entry uses its final payload element", () => {
    const first = payload("invented-duplicate", "DBIT", { other: { identification: own } });
    const last = payload("invented-duplicate", "DBIT", { other: { identification: digits } });
    expect(normaliseLazurPage({ transactions: [first, last] }, context).transactions[0]!.counterpartyNumber).toBe(`PL${digits}`);
  });
  it("a contradictory CRDT debtor_account is indistinguishable from a genuine counterparty number", () => {
    const raw = payload("invented-contradiction", "CRDT", { other: { identification: own } });
    expect(mapped(raw)).toBe(`PL${own}`);
  });
});

let db: Sql;
beforeAll(async () => { db = await connect(); });
afterAll(async () => { if (db) await db.end({ timeout: 5 }); });

async function bank(tx: TransactionSql, name: string) {
  const uid = crypto.randomUUID();
  const [connection] = await tx<{ id: string }[]>`insert into public.bank_connections
    (institution_name, eb_session_id, consent_valid_until, status)
    values (${name}, ${uid}, '2030-01-01', 'active') returning id`;
  const [account] = await tx<{ id: string }[]>`insert into public.accounts
    (connection_id, eb_account_uid, name, currency)
    values (${connection!.id}, ${uid}, 'Invented account', 'PLN') returning id`;
  return { connectionId: connection!.id, accountId: account!.id };
}
async function seed(tx: TransactionSql, accountId: string, connectionId: string, ref: string,
  raw: ReturnType<typeof payload>, date = "2026-02-01", number: string | null = null, origin = "bank") {
  const [page] = await tx<{ id: string }[]>`insert into public.raw_payloads
    (connection_id, endpoint, page_index, payload, http_status)
    values (${connectionId}, '/invented/transactions', 0, ${tx.json(JSON.parse(JSON.stringify({ transactions: [raw] })))}, 200) returning id`;
  const [row] = await tx<{ id: string }[]>`insert into public.transactions
    (account_id, entry_reference, booking_date, transaction_date_resolved, status,
     amount_minor, currency, direction, raw_payload_id, counterparty_number, origin)
    values (${accountId}, ${ref}, ${date}, ${date}, 'BOOK', 1234, 'PLN', ${raw.credit_debit_indicator},
      ${page!.id}, ${number}, ${origin}) returning id`;
  return row!.id;
}

describe("Sosna #80 AC40 — the actual backfill SQL", () => {
  it("matches the TypeScript mapper on every invented account shape, including null shapes", async () => {
    await inRolledBackTransaction(db, async tx => {
      const mb = await bank(tx, "Lazur");
      const pairs: Array<{ id: string; raw: ReturnType<typeof payload> }> = [];
      for (const [label, direction, account] of cases) {
        const ref = `invented-copy-${label}-${crypto.randomUUID()}`;
        const raw = payload(ref, direction, account);
        pairs.push({ id: await seed(tx, mb.accountId, mb.connectionId, ref, raw), raw });
      }
      await tx.unsafe(migration);
      for (const { id, raw } of pairs) {
        const [row] = await tx<{ counterparty_number: string | null }[]>`
          select counterparty_number from public.transactions where id = ${id}`;
        expect(row!.counterparty_number, raw.entry_reference).toBe(mapped(raw));
      }
    });
  });
  it("agrees with TS, limits scope, changes only the number, creates no activity, and is idempotent", async () => {
    await inRolledBackTransaction(db, async tx => {
      const mb = await bank(tx, "Lazur");
      const rv = await bank(tx, "Orbita");
      const expected = new Map<string, string | null>();
      const mappedRows: Array<{ raw: ReturnType<typeof payload>; number: string | null }> = [];
      const ids: string[] = [];
      for (const [label, direction, account, number] of cases) {
        const ref = `invented-${label}-${crypto.randomUUID()}`;
        const raw = payload(ref, direction, account);
        ids.push(await seed(tx, mb.accountId, mb.connectionId, ref, raw));
        expected.set(ref, number);
        mappedRows.push({ raw, number });
      }
      const beforeDate = `invented-before-${crypto.randomUUID()}`;
      const orbita = `invented-orbita-${crypto.randomUUID()}`;
      const filled = `invented-filled-${crypto.randomUUID()}`;
      ids.push(await seed(tx, mb.accountId, mb.connectionId, beforeDate, payload(beforeDate, "DBIT", { other: { identification: digits } }), "2025-12-31"));
      ids.push(await seed(tx, rv.accountId, rv.connectionId, orbita, payload(orbita, "DBIT", { other: { identification: digits } })));
      ids.push(await seed(tx, mb.accountId, mb.connectionId, filled, payload(filled, "DBIT", { other: { identification: digits } }), "2026-02-01", `PL${own}`));
      const [category] = await tx<{ id: string }[]>`insert into public.categories (name)
        values (${`Invented cash ${crypto.randomUUID()}`}) returning id`;
      const [manual] = await tx<{ id: string }[]>`insert into public.transactions
        (origin, transaction_date_resolved, status, amount_minor, currency, direction, category_id, category_source)
        values ('manual', '2026-02-01', 'BOOK', 1234, 'PLN', 'DBIT', ${category!.id}, 'manual') returning id`;
      ids.push(manual!.id);
      const [uploadAccount] = await tx<{ id: string }[]>`insert into public.accounts
        (name, currency, kind, own_number, display_name)
        values ('Invented upload', 'PLN', 'savings', ${`PL${"3".repeat(26)}`}, 'Invented upload') returning id`;
      const [upload] = await tx<{ id: string }[]>`insert into public.account_uploads
        (account_id, uploaded_by, rows_added, rows_present, newest_booking_date,
         oldest_resolved_date, balance_minor, balance_as_of, file)
        values (${uploadAccount!.id}, ${crypto.randomUUID()}, 1, 0, '2026-02-01',
          '2026-02-01', 1234, '2026-02-01', decode('AA', 'hex')) returning id`;
      const [uploaded] = await tx<{ id: string }[]>`insert into public.transactions
        (origin, account_id, entry_reference, booking_date, transaction_date_resolved,
         status, amount_minor, currency, direction, upload_id, counterparty_number)
        values ('upload', ${uploadAccount!.id}, ${`invented-upload-${crypto.randomUUID()}`},
          '2026-02-01', '2026-02-01', 'BOOK', 1234, 'PLN', 'DBIT', ${upload!.id}, null) returning id`;
      ids.push(uploaded!.id);
      const before = await tx<{ id: string; entry_reference: string; counterparty_number: string | null; row: Record<string, unknown> }[]>`
        select id, entry_reference, counterparty_number, to_jsonb(t) as row from public.transactions t where id in ${tx(ids)} order by id`;
      const activityBefore = await tx<{ count: string }[]>`select count(*)::text as count from public.activity_log where entity_id in ${tx(ids)}`;
      const clearedBefore = await tx<{ count: string }[]>`select count(*)::text as count from public.transaction_cleared where transaction_id in ${tx(ids)}`;
      await tx.unsafe(migration);
      const after = await tx<{ id: string; entry_reference: string; counterparty_number: string | null; row: Record<string, unknown> }[]>`
        select id, entry_reference, counterparty_number, to_jsonb(t) as row from public.transactions t where id in ${tx(ids)} order by id`;
      for (const [i, row] of after.entries()) {
        const old = before[i]!;
        const oldWithout = { ...old.row }; const newWithout = { ...row.row };
        delete oldWithout.counterparty_number; delete newWithout.counterparty_number;
        expect(newWithout, row.entry_reference).toEqual(oldWithout);
      }
      expect(await tx`select count(*)::text as count from public.activity_log where entity_id in ${tx(ids)}`).toEqual(activityBefore);
      expect(await tx`select count(*)::text as count from public.transaction_cleared where transaction_id in ${tx(ids)}`).toEqual(clearedBefore);
      await tx.unsafe(migration);
      expect(await tx`select id, to_jsonb(t) as row from public.transactions t where id in ${tx(ids)} order by id`)
        .toEqual(after.map(({ id, row }) => ({ id, row })));
      for (const row of after) {
        const old = before.find(candidate => candidate.id === row.id)!;
        expect(row.counterparty_number, row.entry_reference).toBe(expected.get(row.entry_reference) ?? old.counterparty_number);
      }
      for (const { raw, number } of mappedRows) expect(mapped(raw)).toBe(number);
    });
  });
  it("uses the final element when a raw page repeats one entry reference", async () => {
    await inRolledBackTransaction(db, async tx => {
      const mb = await bank(tx, "Lazur");
      const ref = `invented-duplicate-${crypto.randomUUID()}`;
      const first = payload(ref, "DBIT", { other: { identification: own } });
      const last = payload(ref, "DBIT", { other: { identification: digits } });
      const [page] = await tx<{ id: string }[]>`insert into public.raw_payloads
        (connection_id, endpoint, page_index, payload, http_status)
        values (${mb.connectionId}, '/invented/transactions', 0,
          ${tx.json(JSON.parse(JSON.stringify({ transactions: [first, last] })))}, 200) returning id`;
      await tx`insert into public.transactions
        (account_id, entry_reference, booking_date, transaction_date_resolved, status,
         amount_minor, currency, direction, raw_payload_id)
        values (${mb.accountId}, ${ref}, '2026-02-01', '2026-02-01', 'BOOK',
          1234, 'PLN', 'DBIT', ${page!.id})`;
      await tx.unsafe(migration);
      const [row] = await tx<{ counterparty_number: string | null }[]>`
        select counterparty_number from public.transactions
        where account_id = ${mb.accountId} and entry_reference = ${ref}`;
      expect(row!.counterparty_number).toBe(`PL${digits}`);
    });
  });
  it("treats an empty IBAN as absent and uses the BBAN, as the TypeScript does (/cto, round 2)", async () => {
    await inRolledBackTransaction(db, async tx => {
      const mb = await bank(tx, "Lazur");
      const ref = `invented-empty-iban-${crypto.randomUUID()}`;
      const id = await seed(tx, mb.accountId, mb.connectionId, ref,
        payload(ref, "DBIT", { iban: "", other: { identification: digits } }));
      await tx.unsafe(migration);
      const [row] = await tx<{ counterparty_number: string | null }[]>`
        select counterparty_number from public.transactions where id = ${id}`;
      expect(row!.counterparty_number).toBe(`PL${digits}`);
    });
  });
});

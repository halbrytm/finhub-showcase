/**
 * Step 1.1 — AC1 and AC2, written from the criteria's own words.
 *
 *   AC1. The system shall store every amount as an integer number of minor
 *        units together with an ISO-4217 currency code, and shall never store
 *        a monetary value as a floating-point number.
 *   AC2. The system shall store every transaction amount as an unsigned value
 *        with its direction in a separate field whose only permitted values
 *        are `DBIT` and `CRDT`.
 *
 * Collected by `npm test -- rls` because the step verifies with that filter.
 * Everything runs in a transaction that is rolled back; fixtures are invented.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "postgres";

import {
  attempt,
  connect,
  inRolledBackTransaction,
  insertAccount,
  insertConnection,
  insertRawPayload,
} from "./support.ts";

let sql: Sql;

beforeAll(async () => {
  sql = await connect();
}, 30_000);

afterAll(async () => {
  if (sql) await sql.end({ timeout: 5 });
});

describe("AC1 — money is integer minor units plus an ISO-4217 code", () => {
  it("has no floating-point or inexact numeric column anywhere in the schema", async () => {
    const offenders = await sql<{ table_name: string; column_name: string; data_type: string }[]>`
      select c.table_name, c.column_name, c.data_type
      from information_schema.columns c
      join information_schema.tables t
        on t.table_schema = c.table_schema and t.table_name = c.table_name
      where c.table_schema = 'public'
        and t.table_type = 'BASE TABLE'
        and (
          c.data_type in ('numeric', 'real', 'double precision', 'money', 'decimal')
          or c.udt_name in ('numeric', 'float4', 'float8', 'money')
        )
      order by c.table_name, c.column_name
    `;

    expect(offenders.map((o) => `${o.table_name}.${o.column_name} (${o.data_type})`)).toEqual([]);
  });

  it("stores every money column as an integer type", async () => {
    const money = await sql<{ table_name: string; column_name: string; data_type: string }[]>`
      select c.table_name, c.column_name, c.data_type
      from information_schema.columns c
      join information_schema.tables t
        on t.table_schema = c.table_schema and t.table_name = c.table_name
      where c.table_schema = 'public'
        and t.table_type = 'BASE TABLE'
        and (c.column_name like '%amount%' or c.column_name like '%_minor')
      order by c.table_name, c.column_name
    `;

    // Guard against a vacuous pass: the data model (§6) puts money in at
    // least these two tables, so if the query finds neither, the test below
    // is asserting nothing.
    expect(money.map((m) => `${m.table_name}.${m.column_name}`)).toEqual(
      expect.arrayContaining(["balances.amount_minor", "transactions.amount_minor"]),
    );

    for (const column of money) {
      expect(
        { column: `${column.table_name}.${column.column_name}`, type: column.data_type },
        `${column.table_name}.${column.column_name} must be an integer type`,
      ).toEqual({
        column: `${column.table_name}.${column.column_name}`,
        type: expect.stringMatching(/^(bigint|integer|smallint)$/),
      });
    }
  });

  it("puts a char(3) currency column beside every money column", async () => {
    const pairs = await sql<
      { table_name: string; column_name: string; currency_type: string | null; currency_length: number | null }[]
    >`
      select
        c.table_name,
        c.column_name,
        cur.data_type as currency_type,
        cur.character_maximum_length as currency_length
      from information_schema.columns c
      join information_schema.tables t
        on t.table_schema = c.table_schema and t.table_name = c.table_name
      left join information_schema.columns cur
        on cur.table_schema = c.table_schema
       and cur.table_name = c.table_name
       and cur.column_name = 'currency'
      where c.table_schema = 'public'
        and t.table_type = 'BASE TABLE'
        and (c.column_name like '%amount%' or c.column_name like '%_minor')
      order by c.table_name, c.column_name
    `;

    expect(pairs.length).toBeGreaterThan(0);
    for (const pair of pairs) {
      expect(
        {
          money: `${pair.table_name}.${pair.column_name}`,
          currency: pair.currency_type,
          length: pair.currency_length,
        },
        `${pair.table_name} carries money but no char(3) currency column`,
      ).toEqual({
        money: `${pair.table_name}.${pair.column_name}`,
        currency: "character",
        length: 3,
      });
    }
  });

  it("accepts a three-letter ISO-4217 code and refuses what is not one", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const connectionId = await insertConnection(tx);
      const accountId = await insertAccount(tx, connectionId);

      const store = (currency: string) =>
        attempt(
          tx,
          (sp) => sp`
            insert into public.balances (account_id, balance_type, amount_minor, currency, reference_date)
            values (${accountId}, 'ITBD', 1000, ${currency}, '2026-02-03')
            returning id
          `,
        );

      expect((await store("PLN")).refused, "PLN must be storable").toBe(false);

      for (const bad of ["pln", "PL", "PLNN", "   "]) {
        const outcome = await store(bad);
        expect(outcome.refused, `currency ${JSON.stringify(bad)} must be refused`).toBe(true);
      }
    });
  });

  it("never lets a fractional amount survive as a fraction", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const connectionId = await insertConnection(tx);
      const accountId = await insertAccount(tx, connectionId);

      const outcome = await attempt(
        tx,
        (sp) => sp`
          insert into public.balances (account_id, balance_type, amount_minor, currency, reference_date)
          values (${accountId}, 'ITAV', 123.45, 'PLN', '2026-02-03')
          returning amount_minor::text as stored
        `,
      );

      if (!outcome.refused) {
        const stored = outcome.rows[0]?.["stored"];
        expect(String(stored), "a fractional amount must not be stored as a fraction").toMatch(
          /^-?\d+$/,
        );
      }
    });
  });
});

describe("AC2 — a transaction amount is unsigned, direction is a separate DBIT/CRDT field", () => {
  const storeTransaction = async (
    tx: Parameters<typeof attempt>[0],
    accountId: string,
    rawPayloadId: string,
    amountMinor: number,
    direction: string,
  ) =>
    attempt(
      tx,
      (sp) => sp`
        insert into public.transactions
          (account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved,
           status, amount_minor, currency, direction, raw_payload_id)
        values (${accountId}, ${`wpis-${crypto.randomUUID()}`}, '2026-02-03', '2026-02-03', '2026-02-03',
           'BOOK', ${amountMinor}, 'PLN', ${direction}, ${rawPayloadId})
        returning id
      `,
    );

  it("refuses a negative transaction amount and accepts zero and a positive one", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const connectionId = await insertConnection(tx);
      const accountId = await insertAccount(tx, connectionId);
      const rawPayloadId = await insertRawPayload(tx, connectionId);

      const negative = await storeTransaction(tx, accountId, rawPayloadId, -1, "DBIT");
      expect(negative.refused, "a negative transaction amount must be refused").toBe(true);
      expect(negative.code).toBe("23514");

      const bigNegative = await storeTransaction(tx, accountId, rawPayloadId, -12345, "CRDT");
      expect(bigNegative.refused, "a negative transaction amount must be refused").toBe(true);

      const zero = await storeTransaction(tx, accountId, rawPayloadId, 0, "DBIT");
      expect(zero.refused, "zero is not negative and must be storable").toBe(false);

      const positive = await storeTransaction(tx, accountId, rawPayloadId, 12345, "CRDT");
      expect(positive.refused, "a positive transaction amount must be storable").toBe(false);
    });
  });

  it("permits DBIT and CRDT as directions and nothing else", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const connectionId = await insertConnection(tx);
      const accountId = await insertAccount(tx, connectionId);
      const rawPayloadId = await insertRawPayload(tx, connectionId);

      for (const allowed of ["DBIT", "CRDT"]) {
        const outcome = await storeTransaction(tx, accountId, rawPayloadId, 100, allowed);
        expect(outcome.refused, `${allowed} must be a permitted direction`).toBe(false);
      }

      for (const rejected of ["DEBIT", "CREDIT", "dbit", "crdt", "DBIT ", " CRDT", "", "PENDING", "-"]) {
        const outcome = await storeTransaction(tx, accountId, rawPayloadId, 100, rejected);
        expect(outcome.refused, `direction ${JSON.stringify(rejected)} must be refused`).toBe(true);
        expect(outcome.code).toBe("23514");
      }
    });
  });

  it("requires a direction on every transaction", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const connectionId = await insertConnection(tx);
      const accountId = await insertAccount(tx, connectionId);
      const rawPayloadId = await insertRawPayload(tx, connectionId);

      const outcome = await attempt(
        tx,
        (sp) => sp`
          insert into public.transactions
            (account_id, entry_reference, booking_date, transaction_date_resolved,
             status, amount_minor, currency, direction, raw_payload_id)
          values (${accountId}, ${`wpis-${crypto.randomUUID()}`}, '2026-02-03', '2026-02-03',
             'BOOK', 100, 'PLN', ${null}, ${rawPayloadId})
          returning id
        `,
      );

      expect(outcome.refused, "a transaction with no direction must be refused").toBe(true);
      expect(outcome.code).toBe("23502");
    });
  });

  it("keeps a balance signed, which AC2 does not constrain (§6, a card's ITBD is negative)", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const connectionId = await insertConnection(tx);
      const accountId = await insertAccount(tx, connectionId);

      const outcome = await attempt(
        tx,
        (sp) => sp`
          insert into public.balances (account_id, balance_type, amount_minor, currency, reference_date)
          values (${accountId}, 'ITBD', -250000, 'PLN', '2026-02-03')
          returning id
        `,
      );

      expect(outcome.refused, "an overdrawn balance must remain storable").toBe(false);
    });
  });
});

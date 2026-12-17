/** Step 3.5a verifier: invented rows only; every database change rolls back. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Sql, TransactionSql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attempt, become, becomeOwner, connect, createUser, inRolledBackTransaction, provision } from "./rls/support.ts";

let db: Sql;
beforeAll(async () => { db = await connect(); });
afterAll(async () => { if (db) await db.end({ timeout: 5 }); });

const migration = readFileSync(process.env.FINHUB_TEST_MIGRATION_COPY ??
  fileURLToPath(new URL("../supabase/migrations/20260929180000_merchant_source_and_settings.sql", import.meta.url)), "utf8");

async function bank(tx: TransactionSql, name: string) {
  const suffix = crypto.randomUUID();
  const [connection] = await tx<{ id: string }[]>`insert into public.bank_connections
    (institution_name, eb_session_id, consent_valid_until, status)
    values (${name}, ${suffix}, '2030-01-01', 'active') returning id`;
  const [account] = await tx<{ id: string }[]>`insert into public.accounts
    (connection_id, eb_account_uid, name, currency)
    values (${connection!.id}, ${suffix}, 'Invented account', 'PLN') returning id`;
  return { connectionId: connection!.id, accountId: account!.id };
}

async function oldTransaction(tx: TransactionSql, accountId: string, rawPayloadId: string,
  ref: string, merchant: string | null) {
  await tx`insert into public.transactions
    (account_id, entry_reference, booking_date, transaction_date_resolved, status,
     amount_minor, currency, direction, merchant_display, merchant_key, raw_payload_id)
    values (${accountId}, ${ref}, '2026-02-01', '2026-02-01', 'BOOK', 1234, 'PLN',
      'DBIT', ${merchant}, ${merchant}, ${rawPayloadId})`;
}

describe("AC63 — existing transactions derive merchant source from their own raw element", () => {
  it("backfills both banks, blank Unicode names, duplicate references and missing raw elements", async () => {
    await inRolledBackTransaction(db, async tx => {
      // Recreate the schema immediately before this forward-only migration,
      // inside a transaction; executing the real file then tests the backfill.
      await tx.unsafe("drop table public.merchant_settings; alter table public.merchant_categories drop column title_key, add constraint merchant_categories_merchant_key_key unique (merchant_key); alter table public.transactions drop column merchant_source");
      const mb = await bank(tx, "Lazur");
      const rv = await bank(tx, "Orbita");
      const mbPage = { transactions: [
        { entry_reference: "blank-nbsp", status: "BOOK", credit_debit_indicator: "DBIT", creditor: { name: "\u00a0\u00a0" }, remittance_information: ["Invented fallback alpha"] },
        { entry_reference: "credit-debtor", status: "BOOK", credit_debit_indicator: "CRDT", debtor: { name: "Invented sender" }, remittance_information: ["Invented credit title"] },
        { entry_reference: "duplicate", status: "BOOK", credit_debit_indicator: "DBIT", creditor: { name: "Invented old name" }, remittance_information: ["Invented old title"] },
        { entry_reference: "duplicate", status: "PDNG", credit_debit_indicator: "DBIT", creditor: { name: "Invented pending name" }, remittance_information: ["Invented pending title"] },
        { entry_reference: "duplicate", status: "BOOK", credit_debit_indicator: "DBIT", creditor: { name: "" }, remittance_information: ["Invented final title"] },
        { entry_reference: "pending-last", status: "BOOK", credit_debit_indicator: "DBIT", creditor: { name: "Invented booked payee" }, remittance_information: ["Invented booked title"] },
        { entry_reference: "pending-last", status: "PDNG", credit_debit_indicator: "DBIT", creditor: { name: "" }, remittance_information: ["Invented pending title"] },
      ] };
      const rvPage = { transactions: [
        { entry_reference: "blank-ideographic", status: "BOOK", credit_debit_indicator: "DBIT", creditor: { name: "\u3000" }, remittance_information: ["Invented Orbita fallback"] },
        { entry_reference: "orbita-creditor", status: "BOOK", credit_debit_indicator: "CRDT", creditor: { name: "Invented Orbita creditor" }, remittance_information: ["Invented other title"] },
      ] };
      const [mbRaw] = await tx<{id:string}[]>`insert into public.raw_payloads
        (connection_id, endpoint, page_index, payload, http_status) values
        (${mb.connectionId}, '/invented/transactions', 0, ${tx.json(mbPage)}, 200) returning id`;
      const [rvRaw] = await tx<{id:string}[]>`insert into public.raw_payloads
        (connection_id, endpoint, page_index, payload, http_status) values
        (${rv.connectionId}, '/invented/transactions', 0, ${tx.json(rvPage)}, 200) returning id`;
      for (const [ref, merchant] of [
        ["blank-nbsp", "Invented fallback alpha"], ["credit-debtor", "Invented sender"],
        ["duplicate", "Invented final title"], ["missing", "Invented stored merchant"],
        ["pending-last", "Invented booked payee"],
      ] as const) await oldTransaction(tx, mb.accountId, mbRaw!.id, ref, merchant);
      await oldTransaction(tx, mb.accountId, mbRaw!.id, "no-merchant", null);
      await oldTransaction(tx, rv.accountId, rvRaw!.id, "blank-ideographic", "Invented Orbita fallback");
      await oldTransaction(tx, rv.accountId, rvRaw!.id, "orbita-creditor", "Invented Orbita creditor");

      await tx.unsafe(migration);
      const rows = await tx<{entry_reference:string; merchant_source:string|null}[]>`
        select entry_reference, merchant_source from public.transactions
        where account_id in (${mb.accountId}, ${rv.accountId}) order by entry_reference`;
      expect(Object.fromEntries(rows.map(r => [r.entry_reference, r.merchant_source]))).toEqual({
        "blank-ideographic": "description", "blank-nbsp": "description",
        "credit-debtor": "counterparty", duplicate: "description", missing: null,
        "no-merchant": null, "pending-last": "counterparty", "orbita-creditor": "counterparty",
      });
    });
  });
});

describe("AC64 — merchant settings are closed and internally consistent", () => {
  it("defaults both flags to false and permits only the three mixed sources, exactly when mixed", async () => {
    await inRolledBackTransaction(db, async tx => {
      const [row] = await tx<{is_mixed:boolean;always_ask:boolean;mixed_source:string|null}[]>`
        insert into public.merchant_settings (merchant_key) values ('INVENTED DEFAULT')
        returning is_mixed, always_ask, mixed_source`;
      expect(row).toEqual({ is_mixed: false, always_ask: false, mixed_source: null });
      for (const source of ["import", "automatic", "user"]) {
        const key = `INVENTED ${source}`;
        const [valid] = await tx<{mixed_source:string}[]>`
          insert into public.merchant_settings (merchant_key,is_mixed,mixed_source)
          values (${key},true,${source}) returning mixed_source`;
        expect(valid?.mixed_source).toBe(source);
      }
      expect((await attempt(tx, sp => sp`insert into public.merchant_settings
        (merchant_key,is_mixed) values ('INVENTED INVALID TRUE',true)`)).refused).toBe(true);
      expect((await attempt(tx, sp => sp`insert into public.merchant_settings
        (merchant_key,mixed_source) values ('INVENTED INVALID FALSE','import')`)).refused).toBe(true);
      expect((await attempt(tx, sp => sp`insert into public.merchant_settings
        (merchant_key,is_mixed,mixed_source) values ('INVENTED INVALID SOURCE',true,'other')`)).refused).toBe(true);
    });
  });

  it("allows household members CRUD, but neither anon nor an unprovisioned authenticated caller", async () => {
    await inRolledBackTransaction(db, async tx => {
      const member = await createUser(tx, "setting-member");
      const outsider = await createUser(tx, "setting-outsider");
      await provision(tx, member);
      await tx`insert into public.merchant_settings (merchant_key) values ('INVENTED ACCESS')`;
      for (const [role, user] of [["anon", null], ["authenticated", outsider]] as const) {
        await become(tx, role, user);
        const read = await attempt(tx, sp => sp`select * from public.merchant_settings`);
        expect(read.refused || read.rowCount === 0).toBe(true);
        const write = await attempt(tx, sp => sp`insert into public.merchant_settings (merchant_key) values ('INVENTED FORBIDDEN')`);
        expect(write.refused).toBe(true);
        const update = await attempt(tx, sp => sp`update public.merchant_settings set always_ask = true where merchant_key = 'INVENTED ACCESS'`);
        expect(update.refused || update.rowCount === 0).toBe(true);
        const remove = await attempt(tx, sp => sp`delete from public.merchant_settings where merchant_key = 'INVENTED ACCESS'`);
        expect(remove.refused || remove.rowCount === 0).toBe(true);
        await becomeOwner(tx);
      }
      await become(tx, "authenticated", member);
      expect((await attempt(tx, sp => sp`select * from public.merchant_settings where merchant_key = 'INVENTED ACCESS'`)).rowCount).toBe(1);
      expect((await attempt(tx, sp => sp`insert into public.merchant_settings (merchant_key) values ('INVENTED MEMBER')`)).refused).toBe(false);
      expect((await attempt(tx, sp => sp`update public.merchant_settings set always_ask = true where merchant_key = 'INVENTED MEMBER'`)).rowCount).toBe(1);
      expect((await attempt(tx, sp => sp`delete from public.merchant_settings where merchant_key = 'INVENTED MEMBER'`)).rowCount).toBe(1);
    });
  });
});

describe("AC65 — plain and title pairs", () => {
  it("allows a plain and title pair together but refuses two plain or duplicate title pairs", async () => {
    await inRolledBackTransaction(db, async tx => {
      const [cat] = await tx<{id:string}[]>`insert into public.categories (name) values (${`Invented ${crypto.randomUUID()}`}) returning id`;
      await tx`insert into public.merchant_categories (merchant_key,category_id,origin)
        values ('INVENTED MERCHANT',${cat!.id},'import')`;
      await tx`insert into public.merchant_categories (merchant_key,title_key,category_id,origin)
        values ('INVENTED MERCHANT','INVENTED TITLE',${cat!.id},'import')`;
      expect((await attempt(tx, sp => sp`insert into public.merchant_categories (merchant_key,category_id,origin)
        values ('INVENTED MERCHANT',${cat!.id},'import')`)).refused).toBe(true);
      expect((await attempt(tx, sp => sp`insert into public.merchant_categories (merchant_key,title_key,category_id,origin)
        values ('INVENTED MERCHANT','INVENTED TITLE',${cat!.id},'import')`)).refused).toBe(true);
    });
  });
});

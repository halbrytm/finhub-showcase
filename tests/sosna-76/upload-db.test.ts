import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";
import { parseSosnaExport, type SosnaParseOk } from "../../supabase/functions/_shared/sosna/parse.ts";
import { currentBalanceUpload, summariseUploads } from "../../src/lib/sosna/accounts.ts";
import { computeTotals, dayNet } from "../../supabase/functions/_shared/month/net.ts";
import { isNewToMember } from "../../supabase/functions/_shared/seen/rule.ts";
import { toListRow } from "../../src/lib/transakcje/data.ts";
import { planMerchantCategories } from "../../supabase/functions/_shared/categorise/lookup.ts";
import { attempt, become, becomeOwner, connect, createUser, inRolledBackTransaction, provision, seedHousehold } from "../rls/support.ts";

// Entirely invented ISO-8859-2 Sosna files. The fixture shape follows #75's builder.
const OWN = "11111111111111111111111111";
const OTHER = "22222222222222222222222222";
const high: Record<string, number> = {
  ą: 0xb1, ę: 0xea, ł: 0xb3, ń: 0xf1, ó: 0xf3, ś: 0xb6, ź: 0xbc, ż: 0xbf,
  Ą: 0xa1, Ę: 0xca, Ł: 0xa3, Ń: 0xd1, Ó: 0xd3, Ś: 0xa6, Ź: 0xac, Ż: 0xaf,
};
function bytes(s: string): Uint8Array {
  return Uint8Array.from([...s].map(c => {
    if (c.charCodeAt(0) < 128) return c.charCodeAt(0);
    if (high[c] === undefined) throw new Error(`Unmapped invented fixture character: ${c}`);
    return high[c];
  }));
}
type Fields = Record<string, string | undefined>;
function row(id: string, changes: Fields = {}, num = 1): string {
  const fields: Fields = {
    id, data_waluty: "2026-03-07", data_ksiegowa: "2026-03-08",
    rodzaj: "Przelew wymyślony", rachunek_o: OTHER, rachunek_n: OWN,
    kwota: "85.40", saldo_po_operacji: "1250.00", strona: "WN", waluta: "PLN",
    nazwa1: "Żółw sklep", tresc1: "Tytuł żółw", ...changes,
  };
  return `<operacja num="${num}">${Object.entries(fields).filter(([,v]) => v !== undefined)
    .map(([k,v]) => `<${k}>${v}</${k}>`).join("")}</operacja>`;
}
function file(...rows: string[]): Uint8Array {
  return bytes(`<?xml version="1.0" encoding="ISO-8859-2"?><operacje>${rows.join("")}</operacje>`);
}
function parsed(contents: Uint8Array): SosnaParseOk {
  const p = parseSosnaExport(contents);
  expect(p.ok).toBe(true);
  if (!p.ok) throw new Error("invented fixture rejected");
  return p;
}
async function upload(tx: TransactionSql, contents: Uint8Array, name: string | null = "Sosna fikcyjne", overrideRows?: unknown) {
  const p = parsed(contents);
  return tx`select * from public.upload_sosna_file(
    ${p.ownNumber}, ${name}, ${tx.json((overrideRows ?? p.rows) as never)}, ${p.balance.minor},
    ${p.balance.asOf}, ${p.newestBookingDate}, ${p.oldestResolvedDate},
    decode(${Buffer.from(contents).toString("hex")}, 'hex'), 'invented.xml')`;
}

let sql: Sql;
beforeAll(async () => { sql = await connect(); }, 30_000);
afterAll(async () => { if (sql) await sql.end({ timeout: 5 }); });

describe("Sosna #76 upload write — AC1, AC3, AC8, AC11, AC13/14", () => {
  it("stores every §4.2 field, exact original bytes, and the correct first-row balance", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const member = await createUser(tx, "sosna76"); await provision(tx, member);
      const contents = file(
        row("newest", { data_ksiegowa: "2026-04-10", data_waluty: "2026-04-09", saldo_po_operacji: "401.01" }, 1),
        row("same-day", { id: "same-day", data_ksiegowa: "2026-04-10", data_waluty: "2026-04-09", saldo_po_operacji: "302.02", strona: "MA", rachunek_o: OWN, rachunek_n: OTHER, nazwa1: undefined }, 2),
        row("older", { data_ksiegowa: "2026-04-08", data_waluty: "2026-04-07" }, 3),
      );
      const p = parsed(contents);
      await become(tx, "authenticated", member);
      const [result] = await upload(tx, contents);
      expect(result).toMatchObject({ rows_added: 3, rows_present: 0 });
      const stored = await tx`select entry_reference, account_id, origin, status, direction,
        amount_minor::integer as amount_minor, currency, booking_date::text, value_date::text, transaction_date,
        transaction_date_resolved::text, merchant_display, merchant_key, merchant_source,
        description_raw, operation_type, counterparty_number, upload_id
        from public.transactions where account_id = ${result!.account_id} order by entry_reference`;
      expect(stored).toHaveLength(3);
      for (const source of p.rows) {
        const found = stored.find(r => r.entry_reference === source.entryReference)!;
        expect(found).toMatchObject({
          account_id: result!.account_id, upload_id: result!.upload_id, origin: "upload", status: "BOOK",
          direction: source.direction, amount_minor: source.amountMinor, currency: source.currency,
          booking_date: source.bookingDate, value_date: source.valueDate,
          transaction_date_resolved: source.resolvedDate, transaction_date: null,
          merchant_display: source.merchant, merchant_key: source.merchantKey,
          merchant_source: source.merchantSource, description_raw: source.descriptionRaw,
          operation_type: source.operationType, counterparty_number: source.counterpartyNumber,
        });
      }
      const [record] = await tx`select rows_added, rows_present, balance_minor::integer as balance_minor,
        balance_as_of::text, encode(file, 'hex') as hex from public.account_uploads where id = ${result!.upload_id}`;
      expect(record).toMatchObject({ rows_added: 3, rows_present: 0, balance_minor: 40101,
        balance_as_of: "2026-04-10", hex: Buffer.from(contents).toString("hex") });
    });
  });

  it("re-upload adds zero; a later year-to-date file adds only the new row and records both counts", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const member = await createUser(tx, "sosna76"); await provision(tx, member);
      await become(tx, "authenticated", member);
      const first = file(row("first"), row("second", { data_ksiegowa: "2026-02-08" }, 2));
      const a = (await upload(tx, first))[0]!;
      const b = (await upload(tx, first, null))[0]!;
      const next = file(row("new-march", { data_ksiegowa: "2026-04-08" }), row("first", {}, 2), row("second", { data_ksiegowa: "2026-02-08" }, 3));
      const c = (await upload(tx, next, null))[0]!;
      expect([a.rows_added, a.rows_present, b.rows_added, b.rows_present, c.rows_added, c.rows_present])
        .toEqual([2, 0, 0, 2, 1, 2]);
      expect(new Set([a.account_id, b.account_id, c.account_id]).size).toBe(1);
      const uploads = await tx`select rows_added, rows_present from public.account_uploads where account_id = ${a.account_id} order by uploaded_at, id`;
      expect(uploads.map(x => [x.rows_added, x.rows_present]).sort()).toEqual([[0,2],[1,2],[2,0]].sort());
      expect((await tx`select id from public.transactions where account_id = ${a.account_id}`).length).toBe(3);
    });
  });

  it("a bad last row rolls back even a newly created account and upload record", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const member = await createUser(tx, "sosna76"); await provision(tx, member);
      const contents = file(row("good"), row("bad", {}, 2));
      const p = parsed(contents);
      await become(tx, "authenticated", member);
      const invalid = p.rows.map((r, i) => i === 1 ? { ...r, amountMinor: -1 } : r);
      const outcome = await attempt(tx, sp => upload(sp, contents, "Sosna fikcyjne", invalid));
      expect(outcome.refused).toBe(true);
      expect(outcome.code).toBe("23514");
      expect(await tx`select id from public.accounts where own_number = ${p.ownNumber}`).toHaveLength(0);
      expect(await tx`select id from public.account_uploads where file_name = 'invented.xml'`).toHaveLength(0);
      expect(await tx`select id from public.transactions where entry_reference in ('good','bad')`).toHaveLength(0);
    });
  });

  it("an older later-uploaded file cannot move balance backwards; newest-day tie uses later upload", () => {
    const common = { account_id: "invented", uploaded_by: "invented", newest_booking_date: "2026-04-10" };
    const newer = { ...common, uploaded_at: "2026-04-11T10:00:00Z", balance_as_of: "2026-04-10", balance_minor: 40101 };
    const older = { ...common, uploaded_at: "2026-05-01T10:00:00Z", balance_as_of: "2026-03-10", newest_booking_date: "2026-03-10", balance_minor: 90000 };
    const tie = { ...common, uploaded_at: "2026-05-02T10:00:00Z", balance_as_of: "2026-04-10", balance_minor: 40202 };
    expect(currentBalanceUpload([newer, older])).toBe(newer);
    expect(summariseUploads("invented", "Sosna fikcyjne", [newer, older])).toMatchObject({ balanceMinor: 40101, balanceAsOf: "2026-04-10" });
    expect(currentBalanceUpload([newer, older, tie])).toBe(tie);
  });
});

describe("Sosna #76 concurrent first file — AC4", () => {
  it("two aal2 members on two connections create exactly one account and each operation once", async () => {
    const second = await connect();
    const contents = file(row("concurrent-a"), row("concurrent-b", { data_ksiegowa: "2026-02-08" }, 2));
    const memberIds: string[] = [];
    let accountId: string | null = null;
    try {
      memberIds.push(await sql.begin(async tx => { const id = await createUser(tx, "race-a"); await provision(tx, id); return id; }));
      memberIds.push(await sql.begin(async tx => { const id = await createUser(tx, "race-b"); await provision(tx, id); return id; }));
      const one = sql.begin(async tx => { await become(tx, "authenticated", memberIds[0]!); return (await upload(tx, contents))[0]!; });
      const two = second.begin(async tx => { await become(tx, "authenticated", memberIds[1]!); return (await upload(tx, contents))[0]!; });
      const [a, b] = await Promise.all([one, two]);
      accountId = a.account_id;
      expect(a.account_id).toBe(b.account_id);
      expect([a.rows_added, b.rows_added].sort()).toEqual([0, 2]);
      expect([a.rows_present, b.rows_present].sort()).toEqual([0, 2]);
      expect(await sql`select id from public.accounts where own_number = ${parsed(contents).ownNumber}`).toHaveLength(1);
      expect(await sql`select entry_reference from public.transactions where account_id = ${accountId} order by entry_reference`)
        .toMatchObject([{ entry_reference: "concurrent-a" }, { entry_reference: "concurrent-b" }]);
    } finally {
      // Explicit cleanup of every committed fixture; the rest of this file rolls back transactions.
      accountId ??= (await sql`select id from public.accounts where own_number = ${parsed(contents).ownNumber}`)[0]?.id ?? null;
      if (accountId) {
        await sql`delete from public.transactions where account_id = ${accountId}`;
        await sql`delete from public.account_uploads where account_id = ${accountId}`;
        await sql`delete from public.accounts where id = ${accountId}`;
      }
      for (const id of memberIds) {
        await sql`delete from public.household_members where user_id = ${id}`;
        await sql`delete from auth.users where id = ${id}`;
      }
      await second.end({ timeout: 5 });
    }
  });
});

describe("Sosna #76 member boundary and forged upload origins — AC12", () => {
  it("keeps uploaded account, rows, file and both RPCs from anon, outsiders and aal1 members", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const household = await seedHousehold(tx);
      const contents = file(row("access-row"));
      await become(tx, "authenticated", household.memberId);
      const [made] = await upload(tx, contents);
      const roles = [
        ["anon", null, "aal2"],
        ["authenticated", household.outsiderId, "aal2"],
        ["authenticated", household.memberId, "aal1"],
      ] as const;
      for (const [role, user, aal] of roles) {
        await becomeOwner(tx); await become(tx, role, user, aal);
        for (const table of ["accounts", "account_uploads", "transactions"] as const) {
          const hidden = await attempt(tx, sp => sp`select id from public.${sp(table)} where id = ${table === "accounts" ? made!.account_id : table === "account_uploads" ? made!.upload_id : "00000000-0000-0000-0000-000000000001"}`);
          expect(hidden.refused || hidden.rowCount === 0, `${role}/${aal} reads ${table}`).toBe(true);
        }
        const deniedWrite = await attempt(tx, sp => upload(sp, contents));
        expect(deniedWrite.refused, `${role}/${aal} calls upload_sosna_file`).toBe(true);
        const deniedCategory = await attempt(tx, sp => sp`select public.categorise_uploaded_rows(${household.categoryId}::uuid, array[]::uuid[])`);
        expect(deniedCategory.refused, `${role}/${aal} calls categorise_uploaded_rows`).toBe(true);
      }
    });
  });

  it("refuses upload records on a synced account and upload transactions on a synced account", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const h = await seedHousehold(tx);
      const contents = file(row("forgery-source"));
      await become(tx, "authenticated", h.memberId);
      const [made] = await upload(tx, contents);
      const wrongUpload = await attempt(tx, sp => sp`insert into public.account_uploads
        (account_id, uploaded_by, rows_added, rows_present, newest_booking_date, oldest_resolved_date,
         balance_minor, balance_as_of, file)
        values (${h.accountId}, ${h.memberId}, 0, 0, '2026-03-08', '2026-03-07', 0, '2026-03-08', decode('ab', 'hex'))`);
      expect(wrongUpload.refused).toBe(true);
      const wrongRow = await attempt(tx, sp => sp`insert into public.transactions
        (account_id, entry_reference, booking_date, value_date, transaction_date_resolved, status,
         amount_minor, currency, direction, origin, upload_id)
        values (${h.accountId}, 'forged-bank-account', '2026-03-08', '2026-03-07', '2026-03-07',
         'BOOK', 8540, 'PLN', 'DBIT', 'upload', ${made!.upload_id})`);
      expect(wrongRow.refused, "an upload row must not be attachable to a synced account").toBe(true);
    });
  });

  it("TU004 refuses a synced account's own number; connected accounts still require an EB uid", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const h = await seedHousehold(tx);
      const contents = file(row("tu004"));
      await tx`update public.accounts set own_number = ${parsed(contents).ownNumber} where id = ${h.accountId}`;
      await become(tx, "authenticated", h.memberId);
      const denied = await attempt(tx, sp => upload(sp, contents));
      expect(denied.code).toBe("TU004");
      expect(await tx`select id from public.account_uploads where account_id = ${h.accountId}`).toHaveLength(0);
      const nullUid = await attempt(tx, sp => sp`insert into public.accounts
        (connection_id, name, currency, kind) values (${h.connectionId}, 'Bez UID', 'PLN', 'current')`);
      expect(nullUid.refused).toBe(true);
      expect(nullUid.code).toBe("23514");
    });
  });
});

describe("Sosna #76 arrival categorisation and parity — AC19/AC20", () => {
  it("the upload's parsed merchant gets exactly the synced row's memory decision, including mixed and always-ask", () => {
    const source = parsed(file(row("memory-parity"))).rows[0]!;
    const arrivals = ["upload", "bank"].map(id => ({
      id, merchantKey: source.merchantKey, merchantSource: source.merchantSource,
      descriptionRaw: source.descriptionRaw,
    }));
    const pairs = [
      { merchantKey: source.merchantKey!, titleKey: null, categoryId: "ordinary" },
      { merchantKey: source.merchantKey!, titleKey: source.titleKey, categoryId: "mixed-title" },
    ];
    const normal = planMerchantCategories(arrivals, [], pairs);
    expect(normal).toEqual([{ categoryId: "ordinary", transactionIds: ["upload", "bank"] }]);
    const mixed = planMerchantCategories(arrivals,
      [{ merchantKey: source.merchantKey!, isMixed: true, alwaysAsk: false }], pairs);
    expect(mixed).toEqual([{ categoryId: "mixed-title", transactionIds: ["upload", "bank"] }]);
    const ask = planMerchantCategories(arrivals,
      [{ merchantKey: source.merchantKey!, isMixed: true, alwaysAsk: true }], pairs);
    expect(ask).toEqual([]);
  });

  it("categorises only uncategorised upload rows, logs merchant source, and leaves member-new uncleared", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const h = await seedHousehold(tx);
      await become(tx, "authenticated", h.memberId);
      const [made] = await upload(tx, file(row("memory-row")));
      const [uploaded] = await tx`select id from public.transactions where upload_id = ${made!.upload_id}`;
      const changed = await tx`select public.categorise_uploaded_rows(${h.categoryId}::uuid,
        array[${uploaded!.id}::uuid, ${h.transactionId}::uuid]) as n`;
      expect(changed[0]!.n).toBe(1);
      const rows = await tx`select id, category_id, category_source from public.transactions
        where id in (${uploaded!.id}, ${h.transactionId}) order by id`;
      expect(rows.find(r => r.id === uploaded!.id)).toMatchObject({ category_id: h.categoryId, category_source: "merchant" });
      expect(rows.find(r => r.id === h.transactionId)!.category_id).toBeNull();
      expect(await tx`select transaction_id from public.transaction_cleared where user_id = ${h.memberId} and transaction_id = ${uploaded!.id}`).toHaveLength(0);
      const log = await tx`select source from public.activity_log where entity_id = ${uploaded!.id} and field = 'category_id'`;
      expect(log.map(r => r.source)).toContain("merchant");
      expect((await tx`select public.categorise_uploaded_rows(${h.categoryId}::uuid,
        array[${uploaded!.id}::uuid]) as n`)[0]!.n).toBe(0);
      const manual = await tx`update public.transactions set category_id = null, category_source = null where id = ${uploaded!.id}`;
      expect(manual.count).toBe(1);
      expect(await tx`select transaction_id from public.transaction_cleared where user_id = ${h.memberId} and transaction_id = ${uploaded!.id}`).toHaveLength(1);
    });
  });

  it("gives uploaded and bank rows equal list, totals, day-net and new treatment; Sosna credit increases income", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const h = await seedHousehold(tx);
      await become(tx, "authenticated", h.memberId);
      const [made] = await upload(tx, file(row("zus-like-credit", {
        strona: "MA", rachunek_o: OWN, rachunek_n: OTHER,
        nazwa1: "Fikcyjna instytucja", kwota: "200.00",
      })));
      const [uploaded] = await tx`select id, account_id, transaction_date_resolved::text,
        amount_minor::integer, currency, direction, description_raw, merchant_display, category_id,
        excluded_from_totals, hold_state, inserted_at::text, origin, created_by
        from public.transactions where upload_id = ${made!.upload_id}`;
      const bank = { ...uploaded!, id: h.transactionId, origin: "bank" };
      const uploadList = toListRow(uploaded as never, new Map());
      const bankList = toListRow(bank as never, new Map());
      expect({ ...uploadList, id: "same", accountId: "same" }).toEqual({ ...bankList, id: "same", accountId: "same" });
      expect(computeTotals([uploadList], "PLN")).toEqual(computeTotals([bankList], "PLN"));
      expect(computeTotals([uploadList], "PLN")).toMatchObject({ incomeMinor: 20000 });
      expect(dayNet([uploadList], "PLN")).toEqual(dayNet([bankList], "PLN"));
      expect(dayNet([uploadList], "PLN")).toEqual({ kind: "net", netMinor: 20000 });
      const member = { userId: h.memberId, state: { seenAt: "2026-01-01T00:00:00Z", baseline: "2026-01-01T00:00:00Z" } };
      expect(isNewToMember({ id: uploaded!.id, insertedAt: uploaded!.inserted_at, origin: "upload", createdBy: null }, member, new Set())).toBe(true);
      expect(isNewToMember({ id: bank.id, insertedAt: uploaded!.inserted_at, origin: "bank", createdBy: null }, member, new Set())).toBe(true);
    });
  });
});

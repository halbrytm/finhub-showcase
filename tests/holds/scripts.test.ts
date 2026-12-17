/** Job 5 step 1.2, AC12: one-off scripts ignore seeded HOLD rows.
 * Invented rows only. All committed fixtures and temporary workbooks are removed.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import postgres from "postgres";
import * as XLSX from "xlsx";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DB_URL } from "../rls/support.ts";

const root = resolve(import.meta.dirname, "../..");
const scripts = process.env.FINHUB_HOLD_SCRIPTS_ROOT ?? join(root, "scripts");
const db = postgres(DB_URL, { prepare: false });
const dir = mkdtempSync(join(tmpdir(), "finhub-hold-scripts-"));
const merchant = `INVENTED HOLD SCRIPT ${crypto.randomUUID()}`;
let connectionId = "";
let accountId = "";
let payloadId = "";
let holdId = "";
let categoryA = "";
let categoryB = "";

function workbook(headers: string[], rows: unknown[][]) {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([headers, ...rows]), "Lista transakcji 2026");
  const path = join(dir, `${crypto.randomUUID()}.xlsx`);
  writeFileSync(path, XLSX.write(book, { bookType: "xlsx", type: "buffer" }));
  return path;
}

function command(script: string, args: string[]) {
  return spawnSync(process.execPath, [join(scripts, script), ...args], {
    cwd: root, encoding: "utf8", timeout: 30_000,
    env: { ...process.env, FINHUB_SEED_MIXED_MERCHANTS_DB_URL: DB_URL },
  });
}

beforeAll(async () => {
  const [connection] = await db<{ id: string }[]>`insert into public.bank_connections
    (institution_name, eb_session_id, consent_valid_until, status)
    values ('Invented Hold Bank', ${crypto.randomUUID()}, '2030-01-01', 'active') returning id`;
  connectionId = connection!.id;
  const [account] = await db<{ id: string }[]>`insert into public.accounts
    (connection_id, eb_account_uid, name, currency)
    values (${connectionId}, ${crypto.randomUUID()}, 'Invented account', 'PLN') returning id`;
  accountId = account!.id;
  const [payload] = await db<{ id: string }[]>`insert into public.raw_payloads
    (connection_id, endpoint, page_index, payload, http_status)
    values (${connectionId}, '/invented', 0, ${db.json({})}, 200) returning id`;
  payloadId = payload!.id;
  const [a] = await db<{ id: string }[]>`insert into public.categories (name)
    values (${`Invented hold category A ${crypto.randomUUID()}`}) returning id`;
  const [b] = await db<{ id: string }[]>`insert into public.categories (name)
    values (${`Invented hold category B ${crypto.randomUUID()}`}) returning id`;
  categoryA = a!.id;
  categoryB = b!.id;
  const [hold] = await db<{ id: string }[]>`insert into public.transactions
    (account_id, entry_reference, transaction_date, transaction_date_resolved, status,
     amount_minor, currency, direction, raw_payload_id, merchant_key, merchant_source,
     merchant_display, description_raw, category_id, category_source)
    values (${accountId}, ${crypto.randomUUID()}, '2026-02-10', '2026-02-10', 'HOLD',
      321, 'PLN', 'DBIT', ${payloadId}, ${merchant}, 'counterparty', ${merchant},
      'Invented rental', ${categoryA}, 'manual') returning id`;
  holdId = hold!.id;
  await db`insert into public.transactions
    (account_id, entry_reference, transaction_date, transaction_date_resolved, status,
     amount_minor, currency, direction, raw_payload_id, merchant_key, merchant_source,
     merchant_display, description_raw, category_id, category_source)
    values (${accountId}, ${crypto.randomUUID()}, '2026-02-11', '2026-02-11', 'HOLD',
      654, 'PLN', 'DBIT', ${payloadId}, ${merchant}, 'counterparty', ${merchant},
      'Invented utility', ${categoryB}, 'manual')`;
});

afterAll(async () => {
  if (accountId) await db`delete from public.transactions where account_id = ${accountId}`;
  if (payloadId) await db`delete from public.raw_payloads where id = ${payloadId}`;
  if (accountId) await db`delete from public.accounts where id = ${accountId}`;
  if (connectionId) await db`delete from public.bank_connections where id = ${connectionId}`;
  if (categoryA) await db`delete from public.categories where id = ${categoryA}`;
  if (categoryB) await db`delete from public.categories where id = ${categoryB}`;
  await db.end({ timeout: 5 });
  rmSync(dir, { recursive: true, force: true });
});

describe("AC12: scripts select BOOK rows only", () => {
  it("mixed-merchant seed ignores a merchant represented only by holds", async () => {
    const result = command("seed-mixed-merchants/index.ts", []);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("Sprzedawcy, którzy zostaliby oznaczeni jako mieszani: 0");
    expect(result.stdout).toContain("Pary tytułowe, które zostałyby wstawione: 0");
  });

  it("history import does not match a spreadsheet row to an equal-date equal-amount hold", async () => {
    const headers = ["#Data operacji", "#Opis operacji", "#Rachunek", "#Kategoria", "#Kwota", "Miesiąc"];
    const date = (iso: string) => (Date.parse(`${iso}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / 86400000;
    const input = workbook(headers, [
      ...["Przelew własny", "Spłata karty kredytowej", "Regularne oszczędzanie", "Lokaty i konto oszcz."].map(
        (name) => [date("2023-01-01"), "Invented", "Invented account", name, -1, null]),
      [date("2026-02-10"), "Invented rental", "Invented account", "Invented correction", -3.21, null],
    ]);
    const review = join(dir, "invented-review.xlsx");
    const result = command("import-history/index.ts", ["--file", input, "--db-url", DB_URL, "--review", review]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("Joined to a stored transaction: 0");
    const book = XLSX.read(readFileSync(review), { type: "buffer" });
    const rows = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[book.SheetNames[0]!]!, { header: 1 });
    expect(rows.flat()).not.toContain(holdId);
  });

  it("history correction rejects a hold id as an unknown transaction", async () => {
    const input = workbook(["ID transakcji", "Korekta kategorii"], [[holdId, "Invented correction"]]);
    const result = command("import-history/import-corrections.ts", ["--file", input, "--db-url", DB_URL]);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("nieznany identyfikator transakcji");
    const [hold] = await db<{ category_id: string | null }[]>`
      select category_id from public.transactions where id = ${holdId}`;
    expect(hold?.category_id).toBe(categoryA);
  });
});

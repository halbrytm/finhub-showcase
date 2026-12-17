/** Job 1 §6.1: the two command-line readers see bank rows, never cash rows. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Sql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { connect, DB_URL } from "../rls/support.ts";

const root = resolve(import.meta.dirname, "../..");
const importDir = join(root, "scripts/import-history");
const seedScript = join(root, "scripts/seed-mixed-merchants/index.ts");
const scratch = mkdtempSync(join(tmpdir(), "finhub-cash-origin-"));
let db: Sql;
let cashId: string | undefined;
let categoryId: string | undefined;

beforeAll(async () => { db = await connect(); });
afterAll(async () => {
  if (db) {
    if (cashId) {
      await db`delete from public.transactions where id = ${cashId}`;
      await db`delete from public.activity_log where entity = 'transaction' and entity_id = ${cashId}`;
    }
    if (categoryId) await db`delete from public.categories where id = ${categoryId}`;
    await db.end({ timeout: 5 });
  }
  rmSync(scratch, { recursive: true, force: true });
});

function workbook(path: string, sheet: string, rows: unknown[][]): void {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), sheet);
  writeFileSync(path, XLSX.write(book, { bookType: "xlsx", type: "buffer" }));
}

function command(script: string, args: string[]) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: root, encoding: "utf8", timeout: 30_000,
    env: { ...process.env, FINHUB_SEED_MIXED_MERCHANTS_DB_URL: DB_URL },
  });
}

describe("job 1 §6.1 — non-app readers", () => {
  it("excludes a cash row from the history join/review and correction lookup", async () => {
    const [category] = await db<{ id: string }[]>`
      insert into public.categories (name) values (${`Invented cash category ${crypto.randomUUID()}`})
      returning id`;
    categoryId = category!.id;
    const [cash] = await db<{ id: string }[]>`
      insert into public.transactions
        (origin, transaction_date_resolved, status, amount_minor, currency, direction,
         category_id, category_source, merchant_display)
      values ('manual', '2026-06-02', 'BOOK', 1234, 'PLN', 'DBIT', ${categoryId},
              'manual', 'Invented cash note') returning id`;
    cashId = cash!.id;

    const input = join(scratch, "invented-history.xlsx");
    const review = join(scratch, "invented-review.xlsx");
    const header = ["#Data operacji", "#Opis operacji", "#Rachunek", "#Kategoria", "#Kwota", "Miesiąc"];
    const dateSerial = (date: string) =>
      (Date.parse(`${date}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / 86_400_000;
    workbook(input, "Lista transakcji 2026", [header,
      ...["Przelew własny", "Spłata karty kredytowej", "Regularne oszczędzanie", "Lokaty i konto oszcz."]
        .map(name => [dateSerial("2023-01-01"), "Invented", "Invented account", name, -1, null]),
      [dateSerial("2026-06-02"), "Invented candidate", "Invented account", "Invented category", -12.34, null],
    ]);
    const script = process.env.FINHUB_CASH_IMPORT_SCRIPT ?? join(importDir, "index.ts");
    const imported = command(script, ["--file", input, "--db-url", DB_URL, "--review", review]);
    expect(imported.status, imported.stderr).toBe(0);
    const book = XLSX.read(readFileSync(review), { type: "buffer" });
    const rows = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[book.SheetNames[0]!]!,
      { header: 1, defval: null });
    expect(rows.slice(1).map(row => row[0])).toEqual(["bez dopasowania"]);
    expect(JSON.stringify(rows)).not.toContain(cashId);
    expect(rows[1]?.[6]).toBeNull();

    const correction = join(scratch, "invented-correction.xlsx");
    const correctionHeaders = ["Status", "Data (arkusz)", "Opis (arkusz)", "Rachunek (arkusz)",
      "Kategoria (arkusz)", "Kwota (arkusz)", "ID transakcji", "Data (bank)",
      "Kwota (bank)", "Sprzedawca", "Opis (bank)", "Kategoria po imporcie",
      "Źródło kategorii", "Korekta kategorii"];
    const correctionRow = Array(correctionHeaders.length).fill(null);
    correctionRow[6] = cashId;
    correctionRow[13] = "Invented category";
    workbook(correction, "Review", [correctionHeaders, correctionRow]);
    const corrected = command(join(importDir, "import-corrections.ts"),
      ["--file", correction, "--db-url", DB_URL, "--apply"]);
    expect(corrected.status).not.toBe(0);
    const [unchanged] = await db<{ category_id: string; category_source: string }[]>`
      select category_id, category_source from public.transactions where id = ${cashId}`;
    expect(unchanged).toEqual({ category_id: categoryId, category_source: "manual" });
  });

  it("the mixed-merchant seed cannot treat cash as bank evidence", async () => {
    expect(cashId).toBeDefined();
    const before = await db<{ count: number }[]>`select count(*)::int as count from public.merchant_settings`;
    const seeded = command(seedScript, ["--apply"]);
    expect(seeded.status, seeded.stderr).toBe(0);
    expect(seeded.stdout).toMatch(/Sprzedawcy oznaczeni jako mieszani: 0/);
    const after = await db<{ count: number }[]>`select count(*)::int as count from public.merchant_settings`;
    expect(after).toEqual(before);
    // Because the manual shape forbids merchant_key, this query predicate is
    // not distinguishable from the merchant-key predicate by this fixture.
    // Assert the contract's bank-only predicate directly as well.
    const source = readFileSync(seedScript, "utf8");
    expect(source).toMatch(/from public\.transactions\s+where origin = 'bank' and merchant_key is not null/i);
  });
});

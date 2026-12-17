/** Independent verification of step 3.1. Every workbook value here is invented. */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as XLSX from "xlsx";

const ROOT = resolve(import.meta.dirname, "../..");
const SCRIPT = process.env.FINHUB_IMPORT_SCRIPT ?? join(ROOT, "scripts/import-history/index.ts");
const DB_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const HEADERS = ["#Data operacji", "#Opis operacji", "#Rachunek", "#Kategoria", "#Kwota", "Miesiąc"];
const OWN = ["Przelew własny", "Spłata karty kredytowej", "Regularne oszczędzanie", "Lokaty i konto oszcz."];
const inventedRow = (category: unknown, date = 46000): unknown[] =>
  [date, "invented description", "invented account", category, -12345, "ignored formula"];

type Sheet = [string, unknown[][]];
let dir: string;
const sql = postgres(DB_URL, { max: 1 });

function workbook(sheets: Sheet[]): string {
  const book = XLSX.utils.book_new();
  for (const [name, rows] of sheets) {
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), name);
  }
  const file = join(dir, `invented-${crypto.randomUUID()}.xlsx`);
  writeFileSync(file, XLSX.write(book, { bookType: "xlsx", type: "buffer" }));
  return file;
}

function run(file: string, args: string[] = [], dbUrl = DB_URL, env: NodeJS.ProcessEnv = process.env) {
  return spawnSync(process.execPath, [SCRIPT, "--file", file, "--db-url", dbUrl, ...args], {
    cwd: ROOT, encoding: "utf8", env, timeout: 20_000,
  });
}

function namesAndFlags() {
  return sql<{ name: string; is_own_transfer: boolean }[]>`
    select name, is_own_transfer from public.categories order by name
  `;
}

function repoSnapshot() {
  return {
    status: execFileSync("git", ["status", "--porcelain", "-uall"], { cwd: ROOT, encoding: "utf8" }),
    // Agent worktrees under .claude/worktrees are other checkouts (gitignored), not this repository's files; with
    // ~30k files each they overflowed the buffer (ENOBUFS, 2026-11-08).
    files: execFileSync("find", [".", "-path", "./.claude/worktrees", "-prune", "-o", "-type", "f", "-print"],
      { cwd: ROOT, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 })
      .split("\n").filter(Boolean).sort(),
  };
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "finhub-import-categories-"));
  expect(await namesAndFlags(), "local categories must start empty").toEqual([]);
});
beforeEach(async () => {
  expect(await namesAndFlags(), "each case starts with empty categories").toEqual([]);
});
afterEach(async () => {
  // The local table was empty on entry. Remove only this suite's category rows.
  await sql`delete from public.categories`;
});
afterAll(async () => {
  await sql.end({ timeout: 5 });
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("import-categories: AC21 and AC41", () => {
  it("creates every distinct category across all five years, folding only case and surrounding space, and marks exactly four own transfers", async () => {
    const file = workbook([
      ["Lista transakcji 2026", [HEADERS, inventedRow("Paliwo"), inventedRow("paliwo"), inventedRow(" PALIWO ")]],
      ["Lista transakcji 2025", [HEADERS, inventedRow("Przelew własny"), inventedRow("Paliwo ")]],
      ["Lista transakcji 2024", [HEADERS, inventedRow("Regularne oszczędzanie"), inventedRow("Zdrowie")]],
      ["Lista transakcji 2023", [HEADERS, inventedRow("Lokaty i konto oszcz."), inventedRow("Zdrówie"), inventedRow("Dom  i ogród")]],
      ["Lista transakcji 2022", [HEADERS, inventedRow(" spłata karty kredytowej ", 44500), inventedRow("Dom i ogród", 44501), inventedRow("Tylko dawna", 44502)]],
    ]);
    const result = run(file, ["--apply"]);
    expect(result.status, result.stderr).toBe(0);
    const rows = await namesAndFlags();
    expect(rows.map((row) => row.name).sort()).toEqual([
      "Dom  i ogród", "Dom i ogród", "Lokaty i konto oszcz.", "Paliwo", "Przelew własny",
      "Regularne oszczędzanie", "Tylko dawna", "Zdrowie", "Zdrówie", "spłata karty kredytowej",
    ].sort());
    expect(rows.filter((row) => row.is_own_transfer).map((row) => row.name).sort()).toEqual([
      "Przelew własny", "spłata karty kredytowej", "Regularne oszczędzanie", "Lokaty i konto oszcz.",
    ].sort());
    expect(rows.filter((row) => !row.is_own_transfer)).toHaveLength(6);
  });

  it("stores majority spelling, then latest date across sheets, then lexical spelling, regardless of sheet order", async () => {
    const sheets: Sheet[] = [
      ["Lista transakcji 2023", [HEADERS, inventedRow("Alfa", 45000), inventedRow("BETA", 45000), inventedRow("zeta", 45000)]],
      ["Lista transakcji 2022", [HEADERS, inventedRow("ALFA", 46000), inventedRow("beta", 45001), inventedRow("Zeta", 45000)]],
      ["Lista transakcji 2024", [HEADERS, inventedRow("Alfa", 44000), ...OWN.map((name) => inventedRow(name))]],
    ];
    const firstFile = workbook(sheets);
    const first = run(firstFile);
    const reversed = run(workbook([...sheets].reverse()));
    expect(first.status, first.stderr).toBe(0);
    expect(reversed.status, reversed.stderr).toBe(0);
    expect(first.stdout).toBe(reversed.stdout);
    expect(first.stdout).toContain("  - Alfa\n"); // majority beats latest
    expect(first.stdout).toContain("  - beta\n"); // latest date, not sheet year
    expect(first.stdout).toContain("  - Zeta\n"); // lexical tie
    const applied = run(firstFile, ["--apply"]);
    expect(applied.status, applied.stderr).toBe(0);
    expect((await namesAndFlags()).map((row) => row.name).filter((name) =>
      ["alfa", "beta", "zeta"].includes(name.toLowerCase())).sort()).toEqual(["Alfa", "Zeta", "beta"].sort());
  });
});

describe("import-categories: boundaries and refusals", () => {
  it("requires explicit file and database URL, even with a database environment variable", () => {
    const file = workbook([["Lista transakcji 2026", [HEADERS, ...OWN.map((name) => inventedRow(name))]]]);
    const env = { ...process.env, FINHUB_DATABASE_URL: DB_URL };
    for (const args of [[], ["--file", file], ["--db-url", DB_URL]]) {
      const result = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: "utf8", env });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("Usage:");
    }
  });

  it("defaults to dry run and writes only with --apply", async () => {
    const file = workbook([["Lista transakcji 2026", [HEADERS, ...OWN.map((name) => inventedRow(name))]]]);
    const dry = run(file);
    expect(dry.status, dry.stderr).toBe(0);
    expect(dry.stdout).toContain("Mode: dry run");
    expect(await namesAndFlags()).toEqual([]);
    const applied = run(file, ["--apply"]);
    expect(applied.status, applied.stderr).toBe(0);
    expect(await namesAndFlags()).toHaveLength(4);
  });

  it("ignores nonmatching sheet names and refuses a matching sheet missing any required header atomically", async () => {
    const valid: Sheet = ["Lista transakcji 2026", [HEADERS, ...OWN.map((name) => inventedRow(name))]];
    const ignored: Sheet[] = ["Lista transakcji 2024 (kopia)", "lista transakcji 2024", "Podsumowanie"]
      .map((name) => [name, [HEADERS, inventedRow("Ignorowana")]]);
    const good = run(workbook([valid, ...ignored]), ["--apply"]);
    expect(good.status, good.stderr).toBe(0);
    expect((await namesAndFlags()).map((row) => row.name)).not.toContain("Ignorowana");
    await sql`delete from public.categories`;
    for (const header of HEADERS.slice(0, 5)) {
      const badHeaders = HEADERS.filter((item) => item !== header);
      const bad = workbook([valid, ["Lista transakcji 2022", [badHeaders, inventedRow("Błąd")]]]);
      const result = run(bad, ["--apply"]);
      expect(result.status, `missing ${header}: ${result.stdout}`).not.toBe(0);
      expect(result.stderr).toContain(header);
      expect(await namesAndFlags()).toEqual([]);
    }
  });

  it("refuses a missing own-transfer name without writing", async () => {
    const missing = workbook([["Lista transakcji 2026", [HEADERS, ...OWN.slice(0, 3).map((name) => inventedRow(name))]]]);
    expect(run(missing, ["--apply"]).status).not.toBe(0);
    expect(await namesAndFlags()).toEqual([]);
  });

  it("re-applies by fold key without changing existing rows and inserts only new categories (6′)", async () => {
    const firstFile = workbook([["Lista transakcji 2026", [HEADERS, ...OWN.map((name) => inventedRow(name))]]]);
    const first = run(firstFile, ["--apply"]);
    expect(first.status, first.stderr).toBe(0);
    expect(first.stdout).toContain("Categories inserted: 4");
    expect(first.stdout).toContain("Categories already present (left unchanged): 0");

    // Job 4 AC8 and step 1.1 round 2 (`20261003110000_job4_categories.sql` section 5): an
    // own-transfer category can be neither deactivated nor unflagged, so this test's original
    // edit (name, active = false, is_own_transfer = false in one statement) is now refused.
    // Asserted here; the edit below changes only what can still change on such a row (its name
    // and colour group), and "Nowa kategoria" is deactivated further down so that the import
    // is still shown not to touch `active` (job 4 step 1.1 verifier, round 2).
    await expect(sql`
      update public.categories set active = false, is_own_transfer = false where name = ${OWN[0]!}
    `).rejects.toMatchObject({ code: "23514" });
    await expect(sql`
      update public.categories set is_own_transfer = false where name = ${OWN[0]!}
    `).rejects.toMatchObject({ code: "23514" });
    // Round 3 (G2, categories_name_trimmed_check): a stored name can no longer carry edge
    // whitespace, so round 2's padded edit is refused — asserted. The case-scrambled edit below
    // still differs from every workbook spelling; the importer's edge trimming is exercised on its
    // input instead (the padded spellings in `secondFile`).
    await expect(sql`
      update public.categories set name = ${" pRzElEw wŁaSnY "} where name = ${OWN[0]!}
    `).rejects.toMatchObject({ code: "23514", constraint_name: "categories_name_trimmed_check" });
    const editedName = "pRzElEw wŁaSnY";
    await sql`
      update public.categories
      set name = ${editedName}, color_group = 'auto'
      where name = ${OWN[0]!}
    `;
    const before = await sql<{ id: string; name: string; active: boolean; is_own_transfer: boolean }[]>`
      select id, name, active, is_own_transfer from public.categories order by id
    `;
    expect(before).toHaveLength(4);
    expect(before.find((row) => row.name === editedName)).toMatchObject({ active: true, is_own_transfer: true });
    const colourBefore = await sql`select id, color_group from public.categories order by id`;

    const second = run(firstFile, ["--apply"]);
    expect(second.status, second.stderr).toBe(0);
    expect(second.stdout).toContain("Categories inserted: 0");
    expect(second.stdout).toContain("Categories already present (left unchanged): 4");
    expect(await sql`select id, name, active, is_own_transfer from public.categories order by id`).toEqual(before);
    expect(await sql`select id, color_group from public.categories order by id`).toEqual(colourBefore);

    // The existing rows are matched by the importer's fold of its own input: each own-transfer
    // name arrives padded and/or re-cased (space, tab, U+00A0, upper case) and must still be found.
    const paddedOwn = [`\t${OWN[0]!.toUpperCase()} `, ` ${OWN[1]!}\u00a0`, `\u00a0${OWN[2]!.toLowerCase()}`, `${OWN[3]!}\t`];
    const secondFile = workbook([["Lista transakcji 2022", [HEADERS,
      ...paddedOwn.map((name) => inventedRow(name, 44500)), inventedRow("Nowa kategoria", 44501),
    ]]]);
    const withNewCategory = run(secondFile, ["--apply"]);
    expect(withNewCategory.status, withNewCategory.stderr).toBe(0);
    expect(withNewCategory.stdout).toContain("Categories inserted: 1");
    expect(withNewCategory.stdout).toContain("Categories already present (left unchanged): 4");
    const after = await sql<{ id: string; name: string; active: boolean; is_own_transfer: boolean }[]>`
      select id, name, active, is_own_transfer from public.categories order by id
    `;
    expect(after.filter((row) => row.name !== "Nowa kategoria")).toEqual(before);
    expect(after.find((row) => row.name === "Nowa kategoria")).toMatchObject({ active: true, is_own_transfer: false });

    // A deactivated, non-own-transfer row stays deactivated across a re-run (the `active = false`
    // half of the original edit, moved to a row on which it is still allowed).
    // Round 3 (G2): " NOWA kategoria " can no longer be stored; the re-cased name is.
    await sql`update public.categories set name = 'NOWA kategoria', active = false where name = 'Nowa kategoria'`;
    const edited = await sql<{ id: string; name: string; active: boolean; is_own_transfer: boolean }[]>`
      select id, name, active, is_own_transfer from public.categories order by id
    `;
    expect(edited.find((row) => row.name === "NOWA kategoria")).toMatchObject({ active: false, is_own_transfer: false });

    const third = run(secondFile, ["--apply"]);
    expect(third.status, third.stderr).toBe(0);
    expect(third.stdout).toContain("Categories inserted: 0");
    expect(third.stdout).toContain("Categories already present (left unchanged): 5");
    expect(await sql`select id, name, active, is_own_transfer from public.categories order by id`).toEqual(edited);
  });

  it("refuses two pre-existing rows sharing a fold key and writes nothing (6′)", async () => {
    // Job 4 AC2/AC8 (20261003110000_job4_categories.sql): the database now refuses this test's
    // original fixture — two names equal under lower(btrim(name)), and an inactive own-transfer
    // row. That refusal is asserted here.
    // Round 3: the padded half of the original fixture is now refused by the trimmed-name check
    // (23514) before the index sees it; the case-only twin is still the index's refusal (23505).
    await expect(sql`
      insert into public.categories (name, active, is_own_transfer)
      values ('Duplikat', true, false), (' duplikat ', false, false)
    `).rejects.toMatchObject({ code: "23514", constraint_name: "categories_name_trimmed_check" });
    await expect(sql`
      insert into public.categories (name, active, is_own_transfer)
      values ('Duplikat', true, false), ('duplikat', false, false)
    `).rejects.toMatchObject({ code: "23505" });
    await expect(sql`
      insert into public.categories (name, active, is_own_transfer) values ('Duplikat', false, true)
    `).rejects.toMatchObject({ code: "23514" });
    // Round 3 (G2, categories_name_trimmed_check): round 1's ' duplikat\t' twin can no longer be
    // stored either — asserted. The import's fold (String.trim, then toLowerCase) is still wider
    // than what the database calls edge whitespace: String.trim strips U+FEFF (ZERO WIDTH NO-BREAK
    // SPACE), which neither the check nor btrim removes. So two rows the import folds together can
    // still exist side by side, and the refusal this test was written for is still reachable.
    await expect(sql`
      insert into public.categories (name, active, is_own_transfer)
      values ('Duplikat', true, false), (' duplikat\t', false, false)
    `).rejects.toMatchObject({ code: "23514", constraint_name: "categories_name_trimmed_check" });
    await sql`
      insert into public.categories (name, active, is_own_transfer)
      values ('Duplikat', true, false), (${"duplikat\ufeff"}, false, false)
    `;
    const before = await sql`select id, name, active, is_own_transfer from public.categories order by id`;
    const file = workbook([["Lista transakcji 2026", [HEADERS,
      ...OWN.map((name) => inventedRow(name)), inventedRow("Nowa kategoria"),
    ]]]);
    const result = run(file, ["--apply"]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("more than one row folding to the same name");
    expect(await sql`select id, name, active, is_own_transfer from public.categories order by id`).toEqual(before);
  });

  it("rolls back all earlier inserts when a later insert fails", async () => {
    const file = workbook([["Lista transakcji 2026", [HEADERS, ...OWN.map((name) => inventedRow(name))]]]);
    // An invented temporary constraint makes the last category fail after
    // previous INSERTs have succeeded inside the import's transaction.
    await sql`alter table public.categories add constraint verifier_reject_last_category
      check (name <> 'Spłata karty kredytowej')`;
    try {
      const result = run(file, ["--apply"]);
      expect(result.status).not.toBe(0);
      expect(await namesAndFlags()).toEqual([]);
    } finally {
      await sql`alter table public.categories drop constraint verifier_reject_last_category`;
    }
  });

  it("counts seven physical rows as five data rows and one empty category; never prints sensitive columns or URL password", async () => {
    const sentinelDate = 49876;
    const sentinelAmount = 987654321;
    const rows = [HEADERS,
      [sentinelDate, "DESC_SENTINEL_7Q", "ACCOUNT_SENTINEL_8R", OWN[0], sentinelAmount],
      inventedRow(OWN[1]),
      [null, null, null, null, null, null],
      inventedRow(OWN[2]), inventedRow(OWN[3]),
      [46001, "description", "account", "   ", 12],
      ["   ", "  ", " ", "\t", "", " "],
    ];
    const file = workbook([["Lista transakcji 2026", rows]]);
    const result = run(file);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("Rows read: 5");
    expect(result.stdout).toContain("Rows with an empty category: 1");
    expect(result.stdout).not.toContain("Categories inserted:");
    expect(result.stdout).not.toContain("Categories already present");
    expect(result.stdout).toContain("Spłata karty kredytowej");
    for (const secret of ["DESC_SENTINEL_7Q", "ACCOUNT_SENTINEL_8R", String(sentinelDate), String(sentinelAmount)]) {
      expect(result.stdout + result.stderr).not.toContain(secret);
    }
    const password = "PASS_SENTINEL_4T";
    const unavailable = run(file, ["--apply"], `postgresql://postgres:${password}@127.0.0.1:1/postgres`);
    expect(unavailable.status).not.toBe(0);
    expect(unavailable.stdout + unavailable.stderr).not.toContain(password);
    expect(await namesAndFlags()).toEqual([]);
    const applied = run(file, ["--apply"]);
    expect(applied.status, applied.stderr).toBe(0);
    for (const secret of ["DESC_SENTINEL_7Q", "ACCOUNT_SENTINEL_8R", String(sentinelDate), String(sentinelAmount)]) {
      expect(applied.stdout + applied.stderr).not.toContain(secret);
    }
  });

  it("leaves repository files and git status unchanged in dry run and apply (AC26)", async () => {
    const file = workbook([["Lista transakcji 2026", [HEADERS, ...OWN.map((name) => inventedRow(name))]]]);
    const before = repoSnapshot();
    expect(run(file).status).toBe(0);
    expect(repoSnapshot()).toEqual(before);
    expect(run(file, ["--apply"]).status).toBe(0);
    expect(repoSnapshot()).toEqual(before);
  });
});

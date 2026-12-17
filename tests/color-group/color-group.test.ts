/** Step 2.2, spec §6.4. All category fixtures are invented and rolled back. */
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";

import { attempt, connect, inRolledBackTransaction } from "../rls/support.ts";

const SPEC = fileURLToPath(new URL("../../.ai/specs/2026-09-29-job1-close-the-month.md", import.meta.url));
const MIGRATION = process.env.FINHUB_COLOR_GROUP_MIGRATION_PATH ?? fileURLToPath(
  new URL("../../supabase/migrations/20260930180000_categories_color_group.sql", import.meta.url),
);
const SLUGS = [
  "codzienne", "dom", "auto", "dzieci", "osobiste", "rozrywka", "platnosci",
  "nieistotne", "firmowe", "nieskat", "przychody", "oszczednosci", "neutral",
];

// The table is the oracle, not the migration. These two comma-bearing names are
// single category names in §6.4; parenthesised notes are not part of names.
function specMap(): Map<string, string> {
  const section = readFileSync(SPEC, "utf8").split("**The backfill map**")[1]?.split("**The whole Nieistotne group")[0];
  if (!section) throw new Error("§6.4 backfill table not found");
  const result = new Map<string, string>();
  for (const match of section.matchAll(/^\s*\| `([^`]+)` \| (.+) \|\s*$/gm)) {
    const slug = match[1]!;
    const cells = match[2]!
      .replace(/\s*\([^)]*\)/g, "")
      .replaceAll("Multimedia, książki i prasa", "Multimedia<<comma>> książki i prasa")
      .replaceAll("TV, internet, telefon", "TV<<comma>> internet<<comma>> telefon")
      .split(", ")
      .map((name) => name.replaceAll("<<comma>>", ",").trim());
    for (const name of cells) {
      if (slug === "neutral" && name === "anything else") continue;
      if (result.has(name)) throw new Error(`duplicate name in §6.4: ${name}`);
      result.set(name, slug);
    }
  }
  return result;
}

function backfill(): string {
  const file = readFileSync(MIGRATION, "utf8");
  const start = file.search(/\bupdate public\.categories as c\b/i);
  if (start < 0) throw new Error("backfill UPDATE not found in migration");
  // This is the migration's final statement. Taking it to EOF avoids stopping
  // at a semicolon inside one of its comments.
  const statement = file.slice(start).trim();
  if (!statement.endsWith(";")) throw new Error("backfill UPDATE is not terminated");
  return statement;
}

type Category = { id: string; name: string; active: boolean; is_own_transfer: boolean; color_group: string };

async function insert(tx: TransactionSql, name: string, index: number, colorGroup?: string): Promise<Category> {
  const active = index % 2 === 0;
  // Job 4 AC8 (20261003110000_job4_categories.sql) makes an inactive own-transfer category
  // impossible; the flags still vary across the three combinations the database allows.
  const isOwnTransfer = index % 3 === 0 && active;
  const [row] = colorGroup === undefined
    ? await tx<Category[]>`insert into public.categories (name, active, is_own_transfer)
        values (${name}, ${active}, ${isOwnTransfer}) returning *`
    : await tx<Category[]>`insert into public.categories (name, active, is_own_transfer, color_group)
        values (${name}, ${active}, ${isOwnTransfer}, ${colorGroup}) returning *`;
  if (!row) throw new Error("category fixture insert failed");
  return row;
}

async function rowsById(tx: TransactionSql, rows: Category[]): Promise<Category[]> {
  return tx<Category[]>`select id, name, active, is_own_transfer, color_group
    from public.categories where id in ${tx(rows.map((row) => row.id))} order by name`;
}

let sql: Sql;
beforeAll(async () => { sql = await connect(); }, 30_000);
afterAll(async () => { if (sql) await sql.end({ timeout: 5 }); });

describe("§6.4 categories.color_group", () => {
  it("has a required text column defaulting to neutral and a check with exactly the 13 specified slugs", async () => {
    const [column] = await sql<{ data_type: string; is_nullable: string; column_default: string | null }[]>`
      select data_type, is_nullable, column_default from information_schema.columns
      where table_schema = 'public' and table_name = 'categories' and column_name = 'color_group'`;
    expect(column).toMatchObject({ data_type: "text", is_nullable: "NO", column_default: "'neutral'::text" });

    const constraints = await sql<{ definition: string }[]>`
      select pg_get_constraintdef(oid) as definition from pg_constraint
      where conrelid = 'public.categories'::regclass and contype = 'c'`;
    const groupChecks = constraints.filter((row) => row.definition.includes("color_group"));
    expect(groupChecks).toHaveLength(1);
    const allowed = [...groupChecks[0]!.definition.matchAll(/'([^']+)'/g)].map((match) => match[1]);
    expect(allowed.sort()).toEqual([...SLUGS].sort());

    await inRolledBackTransaction(sql, async (tx) => {
      for (const [i, slug] of SLUGS.entries()) {
        expect((await insert(tx, `Invented accepted ${i}-${crypto.randomUUID()}`, i, slug)).color_group).toBe(slug);
      }
      for (const [i, value] of [null, "", "AUTO", "Dom", "unknown", "neutral "].entries()) {
        const outcome = await attempt(tx, (sp) => sp`insert into public.categories (name, color_group)
          values (${`Invented refused ${i}-${crypto.randomUUID()}`}, ${value})`);
        expect(outcome.refused, `value ${JSON.stringify(value)} must be refused`).toBe(true);
        expect(["23502", "23514"]).toContain(outcome.code);
      }
    });
  });

  it("backfills every category in the spec table, preserving all other columns and leaving unknowns neutral", async () => {
    const expected = specMap();
    expect(new Set(expected.values())).toEqual(new Set(SLUGS));
    await inRolledBackTransaction(sql, async (tx) => {
      const seeded: Category[] = [];
      let i = 0;
      for (const name of expected.keys()) seeded.push(await insert(tx, name, i++));
      const before = await rowsById(tx, seeded);
      expect(before.every((row) => row.color_group === "neutral")).toBe(true);
      await tx.unsafe(backfill());
      const after = await rowsById(tx, seeded);
      expect(after).toHaveLength(expected.size);
      for (const row of after) {
        expect(row.color_group, row.name).toBe(expected.get(row.name));
        expect(row, row.name).toMatchObject({
          id: before.find((item) => item.name === row.name)?.id,
          name: row.name,
          active: before.find((item) => item.name === row.name)?.active,
          is_own_transfer: before.find((item) => item.name === row.name)?.is_own_transfer,
        });
      }
      expect(after.find((row) => row.name === "Przelew własny")?.color_group).toBe("nieistotne");
      expect(after.find((row) => row.name === "Alkohol")?.color_group).toBe("codzienne");
      expect(after.find((row) => row.name === "Pożyczka")?.color_group).toBe("neutral");
    });
  });

  it("matches the import's case fold and edge trimming, but not lookalike or punctuation-decoy names", async () => {
    const cases = new Map([
      ["paliwo", "auto"], ["STUDENT LOAN", "osobiste"], ["  Paliwo  ", "auto"],
      ["Paliwo - kopia", "neutral"], ["Dom - inne kopia", "neutral"],
      ["Inne - dom", "neutral"], ["Ubezpieczenie auta - kopia", "neutral"],
      ["Ubezpieczenia auta", "neutral"], ["Spłaty rat - kopia", "neutral"],
      ["Spłata karty kredytowej - kopia", "neutral"],
      ["Dzieci – zdrowie", "neutral"], ["Invented unnamed category", "neutral"],
    ]);
    // Job 4 AC2 (unique lower(btrim(name))) forbids "paliwo" and "  Paliwo  " from coexisting, so
    // each spelling is backfilled in its own rolled-back transaction; the mapping asserted is unchanged.
    //
    // Job 4 step 1.1 round 3 (G2, categories_name_trimmed_check) makes a stored "  Paliwo  "
    // impossible by every route, postgres included — asserted first. The backfill ran in the
    // migration chain before that check existed, when such a row could be stored, so the edge-
    // trimming half of the mapping is still tested in that state: the check is dropped inside the
    // rolled-back transaction, exactly as the log trigger is disabled in the test below.
    await inRolledBackTransaction(sql, async (tx) => {
      const refused = await attempt(tx, (sp) => sp`insert into public.categories (name) values ('  Paliwo  ')`);
      expect(refused.refused, "a padded name must be refused today").toBe(true);
      expect(refused.code).toBe("23514");
      expect(refused.message).toContain("categories_name_trimmed_check");
    });
    let i = 0;
    for (const [name, slug] of cases) {
      await inRolledBackTransaction(sql, async (tx) => {
        if (name !== name.trim()) {
          await tx.unsafe("alter table public.categories drop constraint categories_name_trimmed_check");
        }
        const seeded = [await insert(tx, name, i++)];
        await tx.unsafe(backfill());
        const after = await rowsById(tx, seeded);
        expect(after).toHaveLength(1);
        expect(after[0]!.color_group, name).toBe(slug);
      });
    }
  });

  // Job 4 §6 (20261003110000_job4_categories.sql) adds a log trigger on `categories` that records
  // `color_group` changes. The backfill ran, in the migration chain, before that trigger existed, so
  // "the backfill creates no log entry" is asserted in that state (trigger disabled inside this
  // rolled-back transaction, and the ordering of the two migrations checked); and that, with the
  // job 4 trigger present, the same change IS logged, as §6 of job 4 requires.
  it("gives a writer that omits the column neutral and creates no activity log entry on backfill", async () => {
    const migrations = readdirSync(fileURLToPath(new URL("../../supabase/migrations/", import.meta.url))).sort();
    const backfillAt = migrations.indexOf("20260930180000_categories_color_group.sql");
    const triggerAt = migrations.findIndex((file) => readFileSync(
      fileURLToPath(new URL(`../../supabase/migrations/${file}`, import.meta.url)), "utf8",
    ).includes("create trigger categories_activity_log"));
    expect(backfillAt).toBeGreaterThanOrEqual(0);
    expect(triggerAt, "the category log trigger must come after the backfill").toBeGreaterThan(backfillAt);

    await inRolledBackTransaction(sql, async (tx) => {
      await tx.unsafe("alter table public.categories disable trigger categories_activity_log");
      const rows = [await insert(tx, "Paliwo", 0), await insert(tx, "Invented unnamed category", 1)];
      expect(rows.map((row) => row.color_group)).toEqual(["neutral", "neutral"]);
      const ids = rows.map((row) => row.id);
      const logsBefore = await tx<{ id: string }[]>`select id from public.activity_log
        where entity_id in ${tx(ids)} order by id`;
      await tx.unsafe(backfill());
      const logsAfter = await tx<{ id: string }[]>`select id from public.activity_log
        where entity_id in ${tx(ids)} order by id`;
      expect(logsAfter).toEqual(logsBefore);
      expect((await rowsById(tx, rows)).map((row) => row.color_group).sort()).toEqual(["auto", "neutral"]);
    });

    await inRolledBackTransaction(sql, async (tx) => {
      const [row] = [await insert(tx, "Alkohol", 0)];
      await tx.unsafe(backfill());
      const entries = await tx<{ field: string | null; old_value: unknown; new_value: unknown }[]>`
        select field, old_value, new_value from public.activity_log
        where entity = 'category' and entity_id = ${row!.id} and action = 'update' order by id`;
      expect(entries).toEqual([{ field: "color_group", old_value: "neutral", new_value: "codzienne" }]);
    });
  });
});

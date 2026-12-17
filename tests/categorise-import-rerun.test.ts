/** AC65 boundary: an import re-run must not overwrite seeded title pairs. */
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, dbUrl, file, finish, oldOwnRows, root, row, run, serial, setup, sql, transaction } from "./import-history/integration-fixture.ts";

const merchantKey = "INVENTED IMPORT RERUN";
beforeEach(setup);
afterEach(async () => {
  await sql`delete from public.merchant_settings where merchant_key = ${merchantKey}`;
  await cleanup();
});
afterAll(finish);

describe("AC65 — import and seeded title pair coexist", () => {
  it("leaves title pairs untouched when the history import is applied a second time", async () => {
    await transaction("invented-alpha", "2026-05-01", 101, "DBIT", merchantKey);
    await transaction("invented-beta", "2026-06-01", 202, "DBIT", merchantKey);
    const workbook = file([...oldOwnRows(),
      row(serial("2026-05-01"), -1.01, "Invented alpha"),
      row(serial("2026-06-01"), -2.02, "Invented beta")]);
    const first = run(workbook, true);
    expect(first.status, first.stderr).toBe(0);
    await sql`update public.transactions set merchant_source = 'counterparty',
      merchant_display = ${merchantKey},
      description_raw = case entry_reference when 'invented-alpha' then 'Invented title 111'
        else 'Invented title 222' end
      where merchant_key = ${merchantKey}`;
    const seed = spawnSync(process.execPath,
      [join(root, "scripts/seed-mixed-merchants/index.ts"), "--apply"],
      { cwd: root, encoding: "utf8", timeout: 30_000, env: { ...process.env, FINHUB_SEED_MIXED_MERCHANTS_DB_URL: dbUrl } });
    expect(seed.status, seed.stderr).toBe(0);
    const before = await sql<{title_key:string;category_id:string;origin:string}[]>`
      select title_key,category_id,origin from public.merchant_categories
      where merchant_key = ${merchantKey} and title_key is not null order by title_key`;
    expect(before).toHaveLength(1);
    expect(before[0]?.title_key).toBe("INVENTED TITLE #");
    const again = run(workbook, true);
    expect(again.status, again.stderr).toBe(0);
    const after = await sql<{title_key:string;category_id:string;origin:string}[]>`
      select title_key,category_id,origin from public.merchant_categories
      where merchant_key = ${merchantKey} and title_key is not null order by title_key`;
    expect(after).toEqual(before);
  }, 60_000);
});

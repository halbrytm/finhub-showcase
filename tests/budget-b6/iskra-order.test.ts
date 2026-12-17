/** #160 / Iskra AC10, §4.2 and B6's header contract. Real CLI + disposable local Postgres.
 * Expectations are literal fixture counts, not calculated by the implementation's predicate.
 * Committed fixtures/imports are wiped after each case, then the original empty DB is restored.
 */
import { spawn, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connect, DB_URL, seedBank, bankRow, snapshotPublic, type Bank } from "../support/real-household.ts";
import { cat, wipe } from "../budget-b4b1/support.ts";

const sql = connect();
const script = resolve(process.env.FINHUB_B6_MUTATION_ROOT ?? process.cwd(), "scripts/budget-import-2026/index.ts");
const input = resolve(`tests/budget-b6/generated-iskra-${process.pid}.tsv`);
const trace = resolve(`tests/budget-b6/generated-iskra-${process.pid}.log`);
const loader = resolve("tests/budget-b6/trace-postgres.mjs");
const args = (apply: boolean) => ["--import", loader, script, "--file", input, ...(apply ? ["--apply"] : [])];
const env = () => ({ ...process.env, FINHUB_BUDGET_IMPORT_DB_URL: DB_URL, FINHUB_B6_SQL_TRACE: trace });
let restore: () => Promise<void>;
let iskra: Bank;
let expense: string;
let other: Bank;

function statements(): string[] {
  return readFileSync(trace, "utf8").trim().split("\n").filter(Boolean).map(s => JSON.parse(s).replace(/\s+/g, " ").trim().toLowerCase());
}
function run(apply = false, answer = "") {
  writeFileSync(trace, "");
  const child = spawnSync(process.execPath, args(apply), {
    encoding: "utf8", input: answer, timeout: 15000, env: env(),
  });
  if (child.error) throw child.error;
  return { status: child.status, output: child.stdout + child.stderr };
}
async function state() {
  const tables = await sql<{ tablename: string }[]>`select tablename from pg_tables where schemaname='public' order by tablename`;
  const result: Record<string, string> = {};
  for (const { tablename } of tables) {
    const [row] = await sql.unsafe(`select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text),'[]')::text as rows from public."${tablename}" t`);
    result[tablename] = row!.rows;
  }
  return result;
}
function expectCount(output: string, count: number) {
  expect(output.split("\n")[0]).toBe(`Iskra bez kategorii (2026): ${count}`);
  expect(output).not.toMatch(/PRIVATE_|Invented|876543|765432|65050/);
}
function expectReadOnlyCheck() {
  const queries = statements();
  const firstBegin = queries.findIndex(q => q.startsWith("begin"));
  expect(firstBegin).toBeGreaterThanOrEqual(0);
  expect(queries[firstBegin]).toBe("begin read only");
  const commit = queries.indexOf("commit");
  expect(commit).toBeGreaterThan(0);
  expect(queries.slice(0, commit).some(q => /\b(insert|update|delete|truncate)\b/.test(q))).toBe(false);
  return { queries, commit };
}

beforeAll(async () => { restore = await snapshotPublic(sql); });
beforeEach(async () => {
  await wipe(sql);
  iskra = await seedBank(sql, "Iskra Bank");
  other = await seedBank(sql, "Lazur");
  expense = await cat(sql, "PRIVATE_CATEGORY");
  writeFileSync(input, "nr\tdata\tkategoria\tkto\topis\tkomentarz\tzl\ttag\tnazwa\n");
});
afterEach(async () => {
  await wipe(sql);
  for (const file of [input, trace]) try { unlinkSync(file); } catch {}
});
afterAll(async () => { await restore(); await sql.end(); });

describe("Iskra AC10: booked 2026 scope and the Transakcje uncategorised rule", () => {
  it.each([
    ["first day of 2026", "2026-01-01", {}, 1],
    ["last day of 2026", "2026-12-31", {}, 1],
    ["2025 boundary", "2025-12-31", {}, 0],
    ["2027 boundary", "2027-01-01", {}, 0],
    ["credit as well as debit", "2026-03-10", { direction: "CRDT" as const }, 1],
    ["pending HOLD", "2026-03-10", { status: "HOLD" as const }, 0],
    ["expired HOLD", "2026-03-10", { status: "HOLD" as const, holdState: "expired" as const }, 0],
    ["manually excluded", "2026-03-10", { excluded: true }, 0],
  ])("%s", async (_label, date, options, expected) => {
    await bankRow(sql, iskra, "PRIVATE_MERCHANT", { date, amount: 876543, description: "PRIVATE_DESCRIPTION", ...options });
    const before = await state();
    const result = run();
    expect(result.status, result.output).toBe(0);
    expectCount(result.output, expected);
    if (expected > 0) expect(result.output).toContain("Import powinien poczekać");
    else expect(result.output).not.toContain("Import powinien poczekać");
    expect(result.output).not.toContain("Kontynuować");
    expect(await state()).toEqual(before);
    const { queries, commit } = expectReadOnlyCheck();
    expect(queries[commit + 1]).toBe("begin read only");
  });

  it("categorised and split rows do not count; Lazur and cash do not count", async () => {
    await bankRow(sql, iskra, "PRIVATE_CATEGORISED", { categoryId: expense });
    const split = await bankRow(sql, iskra, "PRIVATE_SPLIT", { categoryId: expense, amount: 876543 });
    const partCategory = await cat(sql, "PRIVATE_PART_CATEGORY");
    await sql`insert into public.transaction_split_parts(transaction_id, category_id, amount_minor, currency)
      values (${split}, ${partCategory}, 765432, 'PLN')`;
    await bankRow(sql, other, "PRIVATE_LAZUR", {});
    await sql`insert into public.transactions(origin, transaction_date_resolved, status, amount_minor, currency, direction,
      merchant_display,category_id,category_source) values ('manual', '2026-03-10', 'BOOK', 65050, 'PLN', 'DBIT', 'PRIVATE_CASH', ${expense}, 'manual')`;
    const result = run();
    expect(result.status, result.output).toBe(0);
    expectCount(result.output, 0);
  });

  it("uncategorised paired Iskra rows are excluded like the Transakcje filter", async () => {
    const debit = await bankRow(sql, other, "PRIVATE_DEBIT", { amount: 876543 });
    const credit = await bankRow(sql, iskra, "PRIVATE_CREDIT", { amount: 876543, direction: "CRDT" });
    // Use the actual pair guard's number evidence; both rows intentionally have no category.
    await sql`update public.pairing_settings set enabled=true, window_days=3`;
    await sql`update public.accounts set own_number='PL00000000000000000000000001' where id=${iskra.accountId}`;
    await sql`update public.transactions set counterparty_number='PL00000000000000000000000001' where id=${debit}`;
    await sql.begin(async t => {
      const [pair] = await t`insert into public.transaction_pairs(debit_id,credit_id,evidence)
        values (${debit},${credit},'number') returning id`;
      await t`insert into public.transaction_pair_members(transaction_id,pair_id) values (${debit},${pair!.id}),(${credit},${pair!.id})`;
    });
    expect(await sql`select category_id from public.transactions where id=${credit}`).toMatchObject([{ category_id: null }]);
    const result = run();
    expect(result.status, result.output).toBe(0);
    expectCount(result.output, 0);
  });

  it("more than 1000 uncategorised Iskra rows are not capped by a page limit", async () => {
    await sql`insert into public.transactions(account_id,entry_reference,booking_date,transaction_date_resolved,
      status,amount_minor,currency,direction,raw_payload_id,merchant_display)
      select ${iskra.accountId}, 'invented-' || i, '2026-03-10', '2026-03-10', 'BOOK', 876543, 'PLN', 'DBIT',
        ${iskra.rawPayloadId}, 'PRIVATE_BULK' from generate_series(1,1001) i`;
    const result = run();
    expect(result.status, result.output).toBe(0);
    expectCount(result.output, 1001);
  });

  it("counts all Iskra accounts/connections once per row, not per split part", async () => {
    await bankRow(sql, iskra, "PRIVATE_FIRST");
    const secondIng = await seedBank(sql, "Iskra Bank");
    await bankRow(sql, secondIng, "PRIVATE_SECOND");
    const [account] = await sql`insert into public.accounts(connection_id,eb_account_uid,name,currency)
      values (${iskra.connectionId}, 'invented-extra-account', 'PRIVATE_ACCOUNT', 'PLN') returning id`;
    await bankRow(sql, iskra, "PRIVATE_THIRD", { accountId: account!.id });
    const result = run();
    expect(result.status, result.output).toBe(0);
    expectCount(result.output, 3);
  });
});

describe("Iskra §4.2: confirmation, read-only ordering and count-only output", () => {
  it("missing Iskra dry run says so, asks nothing and changes no public row", async () => {
    await sql`update public.bank_connections set institution_name='Invented non-Iskra' where id=${iskra.connectionId}`;
    const before = await state();
    const result = run();
    expect(result.status, result.output).toBe(0);
    expect(result.output.split("\n")[0]).toMatch(/^Iskra bez kategorii \(2026\): brak połączenia z Iskra;/);
    expect(result.output).not.toContain("Kontynuować");
    expect(await state()).toEqual(before);
    expectReadOnlyCheck();
  });

  it.each(["missing Iskra", "uncategorised Iskra"])("%s: EOF, no and non-exact answers refuse before any import SQL", async condition => {
    if (condition === "missing Iskra") await sql`update public.bank_connections set institution_name='Invented non-Iskra' where id=${iskra.connectionId}`;
    else await bankRow(sql, iskra, "PRIVATE_MERCHANT", { amount: 876543, description: "PRIVATE_DESCRIPTION" });
    const before = await state();
    for (const answer of ["", "\n", "nie\n", "TAK\n", "yes\n", "tak!\n", "nie\ntak\n"]) {
      const result = run(true, answer);
      expect(result.status, `${JSON.stringify(answer)}: ${result.output}`).toBe(1);
      expect(result.output).toContain("brak potwierdzenia „tak”");
      expect(result.output).toContain("Nic nie zapisano");
      const { queries, commit } = expectReadOnlyCheck();
      expect(commit).toBe(queries.length - 1); // no second transaction, even one later rolled back
      expect(await state()).toEqual(before);
    }
  });

  it.each(["missing Iskra", "uncategorised Iskra"])("%s: explicit tak continues and commits the import", async condition => {
    if (condition === "missing Iskra") await sql`update public.bank_connections set institution_name='Invented non-Iskra' where id=${iskra.connectionId}`;
    else await bankRow(sql, iskra, "PRIVATE_MERCHANT", { amount: 876543 });
    const result = run(true, "tak\n");
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain("Kontynuować");
    expect(result.output).toContain("zapisano w jednej transakcji");
    expect(await sql`select year,status from public.budget_plans`).toMatchObject([{ year: 2026, status: "draft" }]);
    const { queries, commit } = expectReadOnlyCheck();
    expect(queries[commit + 1]).toBe("begin");
    expect(queries.findIndex(q => q.includes("insert into public.budget_plans"))).toBeGreaterThan(commit + 1);
  });

  it("Iskra present with zero uncategorised asks nothing, even with closed stdin", async () => {
    const result = run(true);
    expect(result.status, result.output).toBe(0);
    expectCount(result.output, 0);
    expect(result.output).not.toContain("Kontynuować");
    expect(await sql`select year from public.budget_plans`).toMatchObject([{ year: 2026 }]);
    const { queries, commit } = expectReadOnlyCheck();
    expect(queries[commit + 1]).toBe("begin");
  });

  it("while awaiting tak the read-only check is committed, no import has begun and no row changed", async () => {
    await bankRow(sql, iskra, "PRIVATE_MERCHANT");
    const before = await state();
    writeFileSync(trace, "");
    const child = spawn(process.execPath, args(true), { env: env(), stdio: ["pipe", "pipe", "pipe"] });
    let output = "";
    const finished = new Promise<number | null>((resolveExit, reject) => {
      child.once("error", reject); child.once("close", resolveExit);
    });
    try {
      await new Promise<void>((resolvePrompt, reject) => {
        const timer = setTimeout(() => reject(new Error(`No prompt: ${output}`)), 5000);
        child.stdout.on("data", data => {
          output += data.toString();
          if (output.includes("Kontynuować")) { clearTimeout(timer); resolvePrompt(); }
        });
        child.stderr.on("data", data => { output += data.toString(); });
        child.once("close", () => { clearTimeout(timer); reject(new Error(`Exited before prompt: ${output}`)); });
      });
      const { queries, commit } = expectReadOnlyCheck();
      expect(commit).toBe(queries.length - 1);
      expect(await state()).toEqual(before);
      const active = await sql`select state from pg_stat_activity where application_name='postgres.js'
        and pid <> pg_backend_pid() and state like 'idle in transaction%'`;
      expect(active).toHaveLength(0);
      child.stdin.end("nie\n");
      expect(await finished).toBe(1);
      expect(await state()).toEqual(before);
    } finally {
      child.kill();
      await finished;
    }
  });

  it("usage explains linking, first sync/pairing and categorisation before B6", () => {
    const child = spawnSync(process.execPath, [script], { encoding: "utf8", timeout: 15000, env: env() });
    expect(child.status).toBe(1);
    expect(child.stderr).toMatch(/połącz Iskra → pierwsza synchronizacja i parowanie → skategoryzuj ratę i ubezpieczenie na Iskra → dopiero wtedy ten import/);
  });
});

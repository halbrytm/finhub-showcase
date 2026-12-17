import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connect, DB_URL, seedBank, snapshotPublic, type Bank } from "../support/real-household.ts";
import { cat, tx, wipe, readBack } from "../budget-b4b1/support.ts";
import { budgetMonthView } from "../../supabase/functions/_shared/budget/month.ts";
import { prefillPlan } from "../../supabase/functions/_shared/budget/prefill.ts";
import type { PieceInput, Plan, PreviousPlan, Side } from "../../supabase/functions/_shared/budget/types.ts";
import type { ListRow } from "../../supabase/functions/_shared/transactions/filter.ts";

const sql = connect();
const root = process.env.FINHUB_B6_MUTATION_ROOT ?? process.cwd();
const script = resolve(root, "scripts/budget-import-2026/index.ts");
const fixture = resolve("tests/budget-b6/fixture.tsv");
const temporary = resolve(`tests/budget-b6/generated-${process.pid}.tsv`);
const markdown = resolve(`tests/budget-b6/generated-${process.pid}.md`);
const observations: string[] = [];
let restore: () => Promise<void>;
let bank: Bank;
let c: Record<string, string>;
let sourceRows: ListRow[];

function run(file = fixture, apply = false, denyConnect = false) {
  const child = spawnSync(process.execPath, [script, "--file", file, ...(apply ? ["--apply"] : [])], {
    cwd: process.cwd(), encoding: "utf8", timeout: 20000,
    env: { ...process.env, FINHUB_BUDGET_IMPORT_DB_URL: DB_URL,
      ...(denyConnect ? { NODE_OPTIONS: `--import=${resolve("tests/budget-b6/deny-connect.mjs")}` } : {}) },
  });
  if (child.error) throw child.error;
  return { status: child.status, output: child.stdout + child.stderr };
}

async function counts() {
  const tables = (await sql<{ tablename: string }[]>`select tablename from pg_tables where schemaname='public'
    and (tablename like 'budget_%' or tablename='activity_log') order by tablename`).map(r => r.tablename);
  const result: Record<string, number> = {};
  for (const table of tables) result[table] = (await sql.unsafe(`select count(*)::int as n from public."${table}"`))[0]!.n;
  return result;
}

async function add(key: string, date: string, amount: number, options: Parameters<typeof tx>[5] = {}) {
  const id = await tx(sql, bank, date, amount, c[key]!, options);
  sourceRows.push({ id, accountId: bank.accountId, resolvedDate: date, amountMinor: amount,
    direction: options.direction ?? "DBIT", currency: options.currency ?? "PLN", categoryId: c[key]!,
    categoryIsOwnTransfer: key === "own", excludedFromTotals: options.excluded ?? false,
    merchantDisplay: null, descriptionRaw: null });
  return id;
}

beforeAll(async () => { restore = await snapshotPublic(sql); });
beforeEach(async () => {
  await wipe(sql);
  bank = await seedBank(sql, "Invented B6 bank");
  sourceRows = [];
  c = {};
  for (const [key, name, opts] of [
    ["expense", "Invented expense", {}], ["split", "Invented split", {}],
    ["retired", "Invented retired", { active: false }], ["income", "Invented income", { group: "przychody" }],
    ["zus", "WPŁYWY - ZUS", {}], ["interest", "Oszczędności - odsetki", {}],
    ["outside", "Wypłata gotówki", {}], ["own", "Invented own", { own: true }],
    ["low", "Invented low", {}], ["high", "Invented high", {}], ["negative", "Invented negative", {}],
  ] as const) c[key] = await cat(sql, name, opts);
  await add("expense", "2026-01-05", 12345);
  await add("expense", "2026-01-06", 2345, { direction: "CRDT" });
  await add("expense", "2026-07-02", 60050);
  await add("expense", "2026-07-12", 70049);
  await add("expense", "2026-08-03", 80000);
  const split = await add("expense", "2026-09-04", 190050);
  await sql`insert into public.transaction_split_parts(transaction_id,category_id,amount_minor,currency)
    values (${split},${c.split!},90050,'PLN')`;
  sourceRows.at(-1)!.extraParts = [{ categoryId: c.split!, amountMinor: 90050 }];
  await add("expense", "2026-11-05", 999999);
  await add("retired", "2026-02-02", 50000);
  await add("income", "2026-02-02", 100000, { direction: "CRDT" });
  await add("low", "2026-01-02", 24999);
  await add("high", "2026-01-02", 25000);
  await add("negative", "2026-01-02", 5000, { direction: "CRDT" });
});
afterEach(async () => {
  await wipe(sql);
  for (const file of [temporary, markdown]) try { unlinkSync(file); } catch {}
});
afterAll(async () => {
  await restore(); await sql.end();
  for (const observation of observations) console.log(observation);
});

describe("B6 CLI and local Postgres acceptance", () => {
  it.each([fixture, resolve("tests/budget-b6/fixture.md")])("default dry run writes no budget table or activity_log: %s", async file => {
    const before = await counts();
    const result = run(file);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain("nic nie zapisano");
    expect(result.output).toContain("Dopasowane P: 3");
    expect(result.output).toContain("Dopasowane J: 1");
    expect(await counts()).toEqual(before);
  });

  it("Markdown with both outer pipes and empty cells applies with the same exact payments", async () => {
    await seedBank(sql, "Iskra Bank"); // Iskra ready: preserve this B6 scenario's original intent.
    const source = readFileSync("tests/budget-b6/fixture.md", "utf8");
    writeFileSync(markdown, source.split("\n").map(line => line.includes("|") ? `|${line}|` : line).join("\n"));
    const result = run(markdown, true);
    expect(result.status, result.output).toBe(0);
    expect((await sql`select amount_minor::float8 as amount from public.budget_item_payments order by amount_minor`).map(p => p.amount))
      .toEqual([60050, 70049, 90050]);
  });

  it("apply writes exact payments, split pins, a flag, seeded sides, independently computed months and import logs", async () => {
    await seedBank(sql, "Iskra Bank"); // Iskra ready: preserve this B6 scenario's original intent.
    const result = run(fixture, true);
    expect(result.status, result.output).toBe(0);
    const plans = await sql`select id,year,status from public.budget_plans`;
    expect(plans).toHaveLength(1);
    expect(plans[0]).toMatchObject({ year: 2026, status: "draft" });
    const data = await readBack(sql, plans[0]!.id);
    expect(data.sides.size).toBe(Object.keys(c).length);
    for (const key of ["income", "zus", "interest"]) expect(data.sides.get(c[key]!)).toBe("przychody");
    for (const key of ["outside", "own"]) { expect(data.sides.get(c[key]!)).toBe("poza_planem"); expect(data.lineOf(c[key]!)).toBeUndefined(); }
    expect(data.sides.get(c.retired!)).toBe("wydatki");
    expect(data.lineOf(c.expense!)?.amounts).toEqual([10000, 0, 0, 0, 0, 0, 0, 0, 100000, 0, 11000, 11000]);
    expect(data.lineOf(c.retired!)?.amounts).toEqual([0, 50000, 0, 0, 0, 0, 0, 0, 0, 0, 5000, 5000]);
    expect(data.lineOf(c.income!)?.amounts).toEqual([0, 100000, 0, 0, 0, 0, 0, 0, 0, 0, 10000, 10000]);
    expect(data.lineOf(c.high!)?.amounts).toEqual([25000, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3000, 3000]);
    expect(data.members).toEqual([c.split!, c.low!, c.negative!].sort());
    expect(data.lineOf(null)?.amounts).toEqual([19999, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1000, 1000]);
    for (const line of data.lines) expect(data.lineOf(line.category_id)?.monthNumbers).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(data.items).toEqual([
      { name: "Invented split · wrzesień", kind: "wydatek", categoryId: c.split, suggestion: false, payments: [{ month: 9, amount: 90050 }], refunds: [] },
      { name: "SECRET_ITEM", kind: "wydatek", categoryId: c.expense, suggestion: false, payments: [{ month: 7, amount: 60050 }, { month: 7, amount: 70049 }], refunds: [] },
    ]);
    const pins = await sql`select transaction_id,part,item_id from public.budget_pins`;
    expect(pins).toHaveLength(3);
    expect(pins.filter(p => p.part === c.split)).toHaveLength(1);
    expect((await sql`select transaction_id,part from public.budget_one_offs`).map(f => [f.transaction_id, f.part]))
      .toEqual([[sourceRows.find(r => r.resolvedDate === "2026-08-03")!.id, null]]);
    const logs = await sql`select distinct source from public.activity_log where entity like 'budget%'`;
    expect(logs.map(l => l.source)).toEqual(["import"]);
    expect(result.output).toContain("Brak kategorii z listy §4.3: Spłata karty kredytowej");
    expect(result.output).not.toMatch(/SECRET_|Invented|60050|70049|90050|601|901/);

    // Independently map the stored plan back into the readers' public input contracts.
    const items = await sql`select id,name,kind,category_id from public.budget_items`;
    const plan: Plan = { year: 2026, sides: data.sides as Map<string, Side>, drobneMembers: data.members,
      categories: Object.values(c).map(id => ({ id, active: id !== c.retired })),
      lines: data.lines.map(l => ({ kind: l.kind as "category" | "drobne", categoryId: l.category_id,
        months: data.lineOf(l.category_id)!.amounts.map((amountMinor, i) => ({ amountMinor, refundMinor: data.lineOf(l.category_id)!.refunds[i]! })) })),
      items: items.map(i => ({ id: i.id, categoryId: i.category_id, kind: i.kind, suggestion: false,
        payments: data.items.find(v => v.name === i.name)!.payments.map(p => ({ month: p.month, amountMinor: p.amount })), refunds: [] })),
    };
    const pieceInput: PieceInput = { rows: sourceRows, sides: plan.sides,
      pins: pins.map(p => ({ transactionId: p.transaction_id, part: p.part, itemId: p.item_id, itemKind: "wydatek" })),
      flags: (await sql`select transaction_id,part from public.budget_one_offs`).map(f => ({ transactionId: f.transaction_id, part: f.part })) };
    for (let month = 1; month <= 12; month++) expect(() => budgetMonthView({ ...pieceInput, plan, month })).not.toThrow();
    const previousPlan: PreviousPlan = { year: 2026, drobneMembers: plan.drobneMembers,
      lines: plan.lines.map(l => ({ ...l, mode: "average", refund: null })),
      items: plan.items.map(i => ({ ...i, name: items.find(v => v.id === i.id)!.name })) };
    const next = prefillPlan({ year: 2027, today: "2026-11-01", previousYear: pieceInput, previousPlan,
      categories: [...plan.sides].map(([id, side]) => ({ id, side })) });
    expect(next.kind).toBeUndefined();
    if (!next.kind) { expect(next.drobneMembers).toEqual(data.members); expect(next.items).toHaveLength(2); }
  });

  it("refuses a second apply without changing any count", async () => {
    await seedBank(sql, "Iskra Bank"); // Iskra ready: preserve this B6 scenario's original intent.
    expect(run(fixture, true).status).toBe(0);
    const before = await counts();
    const result = run(fixture, true);
    expect(result.status).toBe(1);
    expect(result.output).toContain("Plan 2026 już istnieje. Import jest jednorazowy");
    expect(await counts()).toEqual(before);
    observations.push(`Second apply: ${result.output.trim()}`);
  });

  it.each([
    ["header", (s: string) => s.replace("nr\t", "bad\t"), "Wiersz 1: nieprawidłowy nagłówek"],
    ["tag", (s: string) => s.replace("\tP\t", "\tX\t"), "Wiersz 2: nieprawidłowy tag"],
    ["date", (s: string) => s.replace("2026-07-02", "2026-02-30"), "Wiersz 2: nieprawidłowa data"],
    ["amount negative zero", (s: string) => s.replace("\t601\t", "\t-0\t"), "Wiersz 2: nieprawidłowa kwota"],
["amount repeated minus", (s: string) => s.replace("\t601\t", "\t--200\t"), "Wiersz 2: nieprawidłowa kwota"],
["amount negative decimal", (s: string) => s.replace("\t601\t", "\t-1.5\t"), "Wiersz 2: nieprawidłowa kwota"],
  ])("bad %s is refused before any database connection", async (_name, change, message) => {
    writeFileSync(temporary, change(readFileSync(fixture, "utf8")));
    const before = await counts();
    const result = run(temporary, true, true);
    expect(result.status).toBe(1);
    expect(result.output).toContain(message);
    expect(result.output).not.toContain("B6_DATABASE_CONNECTION_ATTEMPTED");
    expect(result.output).not.toMatch(/SECRET_|60050|-601/);
    expect(await counts()).toEqual(before);
    observations.push(`${_name}: ${result.output.trim()}`);
  });

  it("reports ambiguous, unmatched and duplicate rows by physical line and writes none of their marks", async () => {
    await seedBank(sql, "Iskra Bank"); // Iskra ready: preserve this B6 scenario's original intent.
    await add("expense", "2026-07-02", 60050); // first row now ambiguous
    const source = readFileSync(fixture, "utf8").replace(/\r?\n$/, "").split("\n");
    source.push(source[2]!, source[4]!.replace("2026-09-04", "2026-10-19"));
    writeFileSync(temporary, source.join("\n") + "\n");
    const result = run(temporary, true);
    expect(result.status, result.output).toBe(0);
    for (const [line, reason] of [[2, "więcej niż jeden"], [3, "kilka wierszy"], [6, "kilka wierszy"], [7, "brak pasującego"]])
      expect(result.output).toContain(`Wiersz ${line}: ${reason}`);
    expect((await sql`select * from public.budget_pins`)).toHaveLength(1); // only unambiguous split row
    observations.push(`Ambiguity/duplicates: ${result.output.trim()}`);
  });

  it("cannot match a pending hold, a paired hold, excluded pieces or an own transfer", async () => {
    await seedBank(sql, "Iskra Bank"); // Iskra ready: preserve this B6 scenario's original intent.
    const hold = await add("expense", "2026-10-01", 65050, { status: "HOLD" });
    await add("expense", "2026-10-02", 65050, { excluded: true });
    await add("own", "2026-10-03", 65050);
    const paired = await add("expense", "2026-10-04", 65050, { status: "HOLD" });
    const booked = await add("expense", "2026-10-04", 65050);
    await sql`select public.pair_hold(${paired},${booked})`;
    const header = readFileSync(fixture, "utf8").split("\n")[0];
    const lines = [1, 2, 3, 4].map(d => `${d}\t2026-10-0${d}\t${d === 3 ? "Invented own" : "Invented expense"}\tPRIVATE\tPRIVATE\tPRIVATE\t651\tP\tPRIVATE_ITEM`);
    writeFileSync(temporary, [header, ...lines].join("\n") + "\n");
    const result = run(temporary, true);
    expect(result.status, result.output).toBe(0);
    // The BOOK counterpart is a legitimate candidate; pairing must drop the HOLD, never the BOOK.
    expect(result.output).toContain("Dopasowane P: 1");
    for (const line of [2, 3, 4]) expect(result.output).toContain(`Wiersz ${line}: brak pasującego kawałka`);
    const pins = await sql`select transaction_id from public.budget_pins`;
    expect(pins.map(p => p.transaction_id)).toEqual([booked]);
    expect(pins.map(p => p.transaction_id)).not.toContain(hold);
  });

  it("late line-amount failure rolls back the draft, sides, items, payments, pins, flags and logs", async () => {
    await seedBank(sql, "Iskra Bank"); // Iskra ready: preserve this B6 scenario's original intent.
    await add("expense", "2026-01-20", 600000000000000);
    await add("expense", "2026-01-21", 600000000000000);
    const before = await counts();
    const result = run(fixture, true);
    expect(result.status).toBe(1);
    expect(result.output).toContain("Transakcja nie została zatwierdzona");
    expect(result.output).not.toMatch(/SECRET_|600000000000000/);
    expect(await counts()).toEqual(before);
    observations.push(`Late failure: ${result.output.trim()}`);
  });

  it("cross-category folded item names are all reported, with no partial item or pins", async () => {
    await seedBank(sql, "Iskra Bank"); // Iskra ready: preserve this B6 scenario's original intent.
    const source = readFileSync(fixture, "utf8").replace(/\r?\n$/, "").split("\n");
    source[4] += "secret_item";
    writeFileSync(temporary, source.join("\n") + "\n");
    const result = run(temporary, true);
    expect(result.status, result.output).toBe(0);
    for (const line of [2, 3, 5]) expect(result.output).toContain(`Wiersz ${line}: wspólna nazwa pozycji wskazuje różne kategorie`);
    expect(await sql`select * from public.budget_items`).toHaveLength(0);
    expect(await sql`select * from public.budget_pins`).toHaveLength(0);
    expect(await sql`select * from public.budget_one_offs`).toHaveLength(1);
    expect(result.output).not.toMatch(/SECRET_|secret_item|Invented|90050/);
  });

  it("mixed currency in a counted base month refuses and rolls back without exposing the amount", async () => {
    await seedBank(sql, "Iskra Bank"); // Iskra ready: preserve this B6 scenario's original intent.
    await add("expense", "2026-03-01", 54321, { currency: "EUR" });
    const before = await counts();
    const result = run(fixture, true);
    expect(result.status).toBe(1);
    expect(result.output).toContain("walutę inną niż PLN");
    expect(result.output).not.toMatch(/54321|SECRET_|Invented/);
    expect(await counts()).toEqual(before);
    observations.push(`Currency: ${result.output.trim()}`);
  });
});

// Round 2 uses the same isolated local fixture lifecycle above, not a second database.
function importText(rows: { date: string; zl: number; tag: string; name?: string; category?: string }[]) {
  return ["nr\tdata\tkategoria\tkto\topis\tkomentarz\tzl\ttag\tnazwa", ...rows.map((r, i) =>
    `${i + 1}\t${r.date}\t${r.category ?? "Invented expense"}\tPRIVATE_MERCHANT\tPRIVATE_DESCRIPTION\tPRIVATE_COMMENT\t${r.zl}\t${r.tag}\t${r.name ?? "SECRET_ITEM"}`)].join("\n") + "\n";
}
async function refundFixture() {
  const flag = await add("expense", "2026-10-07", 12049, { direction: "CRDT" });
  const pin = await add("expense", "2026-10-08", 23450, { direction: "CRDT" });
  const pin2 = await add("expense", "2026-10-09", 12550, { direction: "CRDT" });
  await add("expense", "2026-10-10", 6789, { direction: "CRDT" });
  await add("expense", "2026-10-11", 11111, { direction: "CRDT" });
  const split = await add("expense", "2026-09-05", 25050, { direction: "CRDT" });
  await sql`insert into public.transaction_split_parts(transaction_id, category_id, amount_minor, currency)
    values (${split}, ${c.split!}, 12350, 'PLN')`;
  const december = await add("expense", "2026-12-31", 5050, { direction: "CRDT" });
  const source = importText([
    { date: "2026-10-08", zl: -235, tag: "P", name: "SeCrEt_ItEm" }, // before the debit: first spelling wins
    { date: "2026-07-02", zl: 601, tag: "P" },
    { date: "2026-07-12", zl: 700, tag: "P" },
    { date: "2026-08-03", zl: 800, tag: "J" },
    { date: "2026-09-04", zl: 901, tag: "P", category: "Invented split", name: "Invented split · wrzesień" },
    { date: "2026-10-07", zl: -120, tag: "J" },
    { date: "2026-10-09", zl: -126, tag: "P" },
    { date: "2026-10-10", zl: -68, tag: "Z" },
    { date: "2026-10-11", zl: -111, tag: "P", name: "PRIVATE_ORPHAN" },
    { date: "2026-09-05", zl: -124, tag: "P", category: "Invented split", name: "Invented split · wrzesień" },
    { date: "2026-09-05", zl: -127, tag: "J" }, // remainder, not the 25050 parent
    { date: "2026-12-31", zl: -51, tag: "P" },
  ]);
  writeFileSync(temporary, source);
  return { flag, pin, pin2, split, december };
}
function expectPrivate(output: string) {
  expect(output).not.toMatch(/SECRET_|SeCrEt_|PRIVATE_|Invented|12049|23450|12550|12350|25050|11111|5050|-235|-126|-124|-127|-111/);
}

describe("B6 round 2 refunds against local Postgres", () => {
  it("refund J/P/Z: exact months and grosze, split part and remainder, first spelling and Jan-Oct base nets", async () => {
    await seedBank(sql, "Iskra Bank"); // Iskra ready: preserve this B6 scenario's original intent.
    const ids = await refundFixture();
    const result = run(temporary, true);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain("Zwroty J: 2");
    expect(result.output).toContain("Zwroty P: 4");
    expect(result.output).toContain("Z (bez zmian): 1");
    expect(result.output).toContain("Wiersz 10: zwrot bez wydatku o tej nazwie");
    expectPrivate(result.output);
    const [plan] = await sql`select id from public.budget_plans`;
    const data = await readBack(sql, plan!.id);
    expect(data.items).toEqual([
      { name: "Invented split · wrzesień", kind: "wydatek", categoryId: c.split, suggestion: false,
        payments: [{ month: 9, amount: 90050 }], refunds: [{ month: 9, amount: 12350 }] },
      { name: "SeCrEt_ItEm", kind: "wydatek", categoryId: c.expense, suggestion: false,
        payments: [{ month: 7, amount: 60050 }, { month: 7, amount: 70049 }],
        refunds: [{ month: 10, amount: 12550 }, { month: 10, amount: 23450 }, { month: 12, amount: 5050 }] },
    ]);
    const pins = await sql`select transaction_id, part, item_id from public.budget_pins`;
    expect(pins).toHaveLength(7);
    const [expenseItem] = await sql`select id from public.budget_items where category_id=${c.expense!}`;
    for (const transactionId of [ids.pin, ids.pin2, ids.december])
      expect(pins).toContainEqual({ transaction_id: transactionId, part: null, item_id: expenseItem!.id });
    expect(pins.find(p => p.transaction_id === ids.split)?.part).toBe(c.split);
    const flags = await sql`select transaction_id, part from public.budget_one_offs`;
    expect(flags).toHaveLength(3);
    expect(flags).toContainEqual({ transaction_id: ids.flag, part: null });
    expect(flags).toContainEqual({ transaction_id: ids.split, part: null });
    // Hand calculation: January 12345−2345; September remainder 190050−90050;
    // October only ordinary 6789 and orphan 11111 remain; flagged/pinned credits do not.
    expect(data.lineOf(c.expense!)?.amounts).toEqual([10000, 0, 0, 0, 0, 0, 0, 0, 100000, -17900, 9000, 9000]);
    expect(data.members).toContain(c.split);
    expect(data.lineOf(null)?.amounts).toEqual([19999, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1000, 1000]);
    expect((await sql`select distinct source from public.activity_log where entity like 'budget%'`).map(r => r.source)).toEqual(["import"]);
  });

  it("refund dry run reports all kinds but writes no table or log", async () => {
    await refundFixture();
    const before = await counts();
    const result = run(temporary);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain("nic nie zapisano");
    expect(result.output).toContain("Zwroty J: 2"); expect(result.output).toContain("Zwroty P: 4");
    expectPrivate(result.output);
    expect(await counts()).toEqual(before);
  });

  it("late failure rolls back refund rows and their pins along with every other import write", async () => {
    await seedBank(sql, "Iskra Bank"); // Iskra ready: preserve this B6 scenario's original intent.
    await refundFixture();
    await add("expense", "2026-01-20", 600000000000000);
    await add("expense", "2026-01-21", 600000000000000);
    const before = await counts();
    const result = run(temporary, true);
    expect(result.status, result.output).toBe(1);
    expect(result.output).toContain("Transakcja nie została zatwierdzona");
    expectPrivate(result.output);
    expect(result.output).not.toContain("600000000000000");
    expect(await counts()).toEqual(before);
  });

  it("refund ambiguity and duplicate J/P rows apply neither credit mark", async () => {
    await seedBank(sql, "Iskra Bank"); // Iskra ready: preserve this B6 scenario's original intent.
    await add("expense", "2026-10-01", 60050, { direction: "CRDT" });
    await add("expense", "2026-10-01", 60149, { direction: "CRDT" }); // same rounded amount
    await add("expense", "2026-10-02", 23450, { direction: "CRDT" });
    writeFileSync(temporary, importText([
      { date: "2026-10-01", zl: -601, tag: "J" },
      { date: "2026-10-02", zl: -235, tag: "P" },
      { date: "2026-10-02", zl: -235, tag: "J" },
      { date: "2026-07-02", zl: 601, tag: "P" },
    ]));
    const result = run(temporary, true);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain("Wiersz 2: więcej niż jeden pasujący kawałek");
    for (const line of [3, 4]) expect(result.output).toContain(`Wiersz ${line}: kilka wierszy wskazuje ten sam kawałek`);
    expect(await sql`select * from public.budget_item_refunds`).toHaveLength(0);
    expect(await sql`select * from public.budget_one_offs`).toHaveLength(0);
    expect(await sql`select * from public.budget_pins`).toHaveLength(1);
    expectPrivate(result.output);
  });

  it("refund P with only duplicated DBIT rows is skipped, not an unpaid item", async () => {
    await seedBank(sql, "Iskra Bank"); // Iskra ready: preserve this B6 scenario's original intent.
    await add("expense", "2026-10-03", 12049, { direction: "CRDT" });
    writeFileSync(temporary, importText([
      { date: "2026-10-03", zl: -120, tag: "P" },
      { date: "2026-07-02", zl: 601, tag: "P" },
      { date: "2026-07-02", zl: 601, tag: "P" },
    ]));
    const result = run(temporary, true);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain("Wiersz 2: zwrot bez wydatku o tej nazwie");
    expect(await sql`select * from public.budget_items`).toHaveLength(0);
    expect(await sql`select * from public.budget_pins`).toHaveLength(0);
    expect(await sql`select * from public.budget_item_refunds`).toHaveLength(0);
    expectPrivate(result.output);
  });

  it("cross-category refund/debit group rejects both with no partial writes", async () => {
    await seedBank(sql, "Iskra Bank"); // Iskra ready: preserve this B6 scenario's original intent.
    await add("split", "2026-10-04", 12049, { direction: "CRDT" });
    writeFileSync(temporary, importText([
      { date: "2026-10-04", zl: -120, tag: "P", category: "Invented split" },
      { date: "2026-07-02", zl: 601, tag: "P" },
    ]));
    const result = run(temporary, true);
    expect(result.status, result.output).toBe(0);
    for (const line of [2, 3]) expect(result.output).toContain(`Wiersz ${line}: wspólna nazwa pozycji wskazuje różne kategorie`);
    expect(await sql`select * from public.budget_items`).toHaveLength(0);
    expect(await sql`select * from public.budget_item_refunds`).toHaveLength(0);
    expect(await sql`select * from public.budget_pins`).toHaveLength(0);
    expectPrivate(result.output);
  });

  it("item refunds are allowed only on wydatek, even for a category on the income side", async () => {
    await seedBank(sql, "Iskra Bank"); // Iskra ready: preserve this B6 scenario's original intent.
    await add("income", "2026-10-05", 55050);
    await add("income", "2026-10-06", 150, { direction: "CRDT" });
    writeFileSync(temporary, importText([
      { date: "2026-10-05", zl: 551, tag: "P", category: "Invented income" },
      { date: "2026-10-06", zl: -2, tag: "P", category: "Invented income" },
    ]));
    const result = run(temporary, true);
    expect(result.status, result.output).toBe(0);
    const [item] = await sql`select id, kind from public.budget_items`;
    expect(item!.kind).toBe("wydatek");
    expect(await sql`select month, amount_minor::int as amount from public.budget_item_refunds`)
      .toMatchObject([{ month: 10, amount: 150 }]);
    await expect(sql`update public.budget_items set kind='wplyw' where id=${item!.id}`)
      .rejects.toMatchObject({ code: "BU008" });
    await expect(sql.begin(async t => {
      const [other] = await t`insert into public.budget_items(plan_id, name, kind, category_id)
        select plan_id, 'PRIVATE_INFLOW_ITEM', 'wplyw', category_id from public.budget_items where id=${item!.id}
        returning id`;
      await t`insert into public.budget_item_payments(item_id, month, amount_minor) values (${other!.id},10,150)`;
      await t`insert into public.budget_item_refunds(item_id, month, amount_minor) values (${other!.id},10,150)`;
    })).rejects.toMatchObject({ code: "BU007" });
  });

  it("refund matching refuses pending, excluded and own-transfer credits; BOOK wins over paired HOLD", async () => {
    await seedBank(sql, "Iskra Bank"); // Iskra ready: preserve this B6 scenario's original intent.
    await add("expense", "2026-10-01", 12049, { status: "HOLD", direction: "CRDT" });
    await add("expense", "2026-10-02", 12049, { excluded: true, direction: "CRDT" });
    await add("own", "2026-10-03", 12049, { direction: "CRDT" });
    const paired = await add("expense", "2026-10-04", 12049, { status: "HOLD", direction: "CRDT" });
    const booked = await add("expense", "2026-10-04", 12049, { direction: "CRDT" });
    await sql`select public.pair_hold(${paired},${booked})`;
    writeFileSync(temporary, importText([1, 2, 3, 4].map(day => ({ date: `2026-10-0${day}`, zl: -120,
      tag: "J", category: day === 3 ? "Invented own" : "Invented expense" }))));
    const result = run(temporary, true);
    expect(result.status, result.output).toBe(0);
    for (const line of [2, 3, 4]) expect(result.output).toContain(`Wiersz ${line}: brak pasującego kawałka`);
    expect(result.output).toContain("Zwroty J: 1");
    expect((await sql`select transaction_id from public.budget_one_offs`).map(r => r.transaction_id)).toEqual([booked]);
  });
});

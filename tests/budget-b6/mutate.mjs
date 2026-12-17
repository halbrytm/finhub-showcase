// Run with `node tests/budget-b6/mutate.mjs`. All implementation edits are in /tmp.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const source = process.cwd();
const scratch = mkdtempSync(join(tmpdir(), "finhub-b6-mutations-"));
const cases = [
  ["Markdown empty last cell stripped again", "plan", 'return trimmed.split("|")', 'return trimmed.replace(/\\|$/, "").split("|")', "pure", "accepts TSV and Markdown prose"],
  ["outer pipe row allowed without trailing pipe", "plan", '!trimmed.startsWith("|") || !trimmed.endsWith("|")', '!trimmed.startsWith("|")', "pure", "refuses data row/header pipe disagreement"],
  ["refund wrongly given 500 zł floor", "plan", 'piece.row.direction === "CRDT" ||', '(piece.row.direction === "CRDT" && piece.row.amountMinor >= 50000) ||', "pure", "partial refund"],
  ["credit sign dropped from match key", "plan", 'piece.row.direction === "CRDT" ? -zloty : zloty', 'zloty', "pure", "positive zl never matches CRDT"],
  ["refund allowed without applied DBIT P", "plan", 'if (group.some((m) => !isRefund(m.row) && !skipped.has(m.row.line))) continue;', 'if (true) continue;', "pure", "refund requires an applied DBIT P"],
  ["refund J never flagged", "plan", 'm.row.tag === "J" && !skipped.has(m.row.line)', 'm.row.tag === "J" && !isRefund(m.row) && !skipped.has(m.row.line)', "pure", "partial refund"],
  ["first skipped spelling discarded", "plan", 'name: group[0]!.row.name', 'name: accepted[0]!.row.name', "pure", "first spelling survives a skipped"],
  ["dry projection omits refund pins", "plan", '[...item.rows, ...item.refunds].map', 'item.rows.map', "pure", "projects credit pins and flags"],
  ["refund stored with wrong grosze", "index", '${Number(piece.row.resolvedDate.slice(5, 7))}, ${piece.row.amountMinor}', '${Number(piece.row.resolvedDate.slice(5, 7))}, ${piece.row.amountMinor + 1}', "import", "refund J/P/Z: exact months"],
  ["refund stored in January", "index", '${Number(piece.row.resolvedDate.slice(5, 7))}', '${1}', "import", "refund J/P/Z: exact months"],
  ["refund rows and pins omitted", "index", 'for (const { piece } of item.refunds) {', 'for (const { piece } of item.refunds) { continue;', "import", "refund J/P/Z: exact months"],
  ["refund dry run writes", "index", 'await sql.begin("read only", (tx) => importInTransaction(tx, rows, false))', 'await sql.begin((tx) => importInTransaction(tx, rows, true))', "import", "refund dry run reports all kinds"],
  ["refund apply autocommits", "index", 'await sql.begin((tx) => importInTransaction(tx, rows, true))', 'await importInTransaction(sql, rows, true)', "import", "late failure rolls back refund rows"],
  ["transaction committed after refund marks before lines", "index", 'const plan = planLines(categories, marked);', 'if (planId !== null) await tx.unsafe("commit"); const plan = planLines(categories, marked);', "import", "late failure rolls back refund rows"],
  ["refund report leaks an item name", "index", 'console.log(`Zwroty P:', 'console.log("SECRET_ITEM"); console.log(`Zwroty P:', "import", "refund dry run reports all kinds"],
  ["whole-zloty tie rounded down", "plan", "BigInt(amountMinor) + 50n", "BigInt(amountMinor) + 49n", "pure", "rounds 60050"],
  ["pending HOLD accepted as BOOK", "plan", "bookedTransactionIds.has(piece.transactionId) &&", "true &&", "pure", "never matches an unbooked"],
  ["duplicate input rows both accepted", "plan", "if (group.length > 1) for", "if (false) for", "pure", "reports both duplicates"],
  ["case-sensitive item grouping", "plan", '.replace(/^ +| +$/g, "").toLowerCase()', '.replace(/^ +| +$/g, "")', "pure", "groups folded names"],
  ["cross-category item group accepted", "plan", ".size > 1) {", ".size > 999) {", "pure", "rejects all rows sharing"],
  ["Nov-Dec average divided by twelve", "plan", "roundToStep(total, 10n)", "roundToStep(total, 12n)", "pure", "ten-month total 5000"],
  ["Drobne tests ten months instead of twelve", "plan", "exactSum(line.amounts) < DROBNE_THRESHOLD_MINOR", "exactSum(line.amounts.slice(0, 10)) < DROBNE_THRESHOLD_MINOR", "pure", "Drobne uses all twelve"],
  ["payment uses rounded złoty", "index", "${piece.row.amountMinor}", "${Number(row.zloty) * 100}", "import", "apply writes exact payments"],
  ["activity source is manual", "index", "set_config('finhub.source', 'import', true)", "set_config('finhub.source', 'manual', true)", "import", "apply writes exact payments"],
  ["apply uses autocommit instead of transaction", "index", "await sql.begin((tx) => importInTransaction(tx, rows, true))", "await importInTransaction(sql, rows, true)", "import", "late line-amount failure"],
];

try {
  mkdirSync(join(scratch, "scripts"));
  mkdirSync(join(scratch, "supabase/functions"), { recursive: true });
  cpSync("scripts/budget-import-2026", join(scratch, "scripts/budget-import-2026"), { recursive: true });
  cpSync("supabase/functions/_shared", join(scratch, "supabase/functions/_shared"), { recursive: true });
  writeFileSync(join(scratch, "package.json"), '{"type":"module"}\n');
  symlinkSync(resolve("node_modules"), join(scratch, "node_modules"));
  const originals = Object.fromEntries(["plan", "index"].map(name => [name, readFileSync(join(scratch, `scripts/budget-import-2026/${name}.ts`), "utf8")]));
  let failed = false;
  for (const [name, file, from, to, testFile, filter] of cases) {
    const path = join(scratch, `scripts/budget-import-2026/${file}.ts`);
    const original = originals[file];
    if (!original.includes(from)) throw new Error(`Mutation target missing: ${name}`);
    const args = ["vitest", "run", `tests/budget-b6/${testFile}.test.ts`, "-t", filter];
    const baseline = spawnSync("npx", args, { cwd: source, encoding: "utf8", timeout: 30000 });
    if (baseline.status !== 0) throw new Error(`Baseline not green for ${name}\n${baseline.stdout}${baseline.stderr}`);
    writeFileSync(path, original.replace(from, to));
    const result = spawnSync("npx", args, { cwd: source, encoding: "utf8", timeout: 30000,
      env: { ...process.env, FINHUB_B6_MUTATION_ROOT: scratch } });
    writeFileSync(path, original);
    const output = result.stdout + result.stderr;
    const caught = result.status !== 0 && /AssertionError/.test(output) && /[1-9]\d* failed/.test(output);
    console.log(`${caught ? "CAUGHT" : "SURVIVED/INVALID"}: ${name}; test: ${filter}`);
    console.log(output.slice(output.indexOf(" Test Files" )).trim());
    if (!caught) { console.log(output); failed = true; }
  }
  if (failed) process.exitCode = 1;
} finally { rmSync(scratch, { recursive: true, force: true }); }

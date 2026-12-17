/** Mutation copies only; implementation in the checkout is never edited. */
import { cpSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
import assert from "node:assert/strict";

const root = fileURLToPath(new URL("../..", import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), "finhub-ing2-mutations-"));
const shared = "supabase/functions/_shared";
try {
  mkdirSync(join(tmp, "supabase/functions"), { recursive: true });
  cpSync(join(root, shared), join(tmp, shared), { recursive: true });
  mkdirSync(join(tmp, "tests/iskra-2"), { recursive: true });
  for (const file of ["mapper.test.ts", "fixtures.ts"]) cpSync(join(root, "tests/iskra-2", file), join(tmp, "tests/iskra-2", file));
  symlinkSync(join(root, "node_modules"), join(tmp, "node_modules"));
  writeFileSync(join(tmp, "package.json"), '{"type":"module"}\n');
  writeFileSync(join(tmp, "vitest.config.mjs"), 'export default { test: { include: ["tests/iskra-2/mapper.test.ts"] } };\n');

  // Independent pre-change oracle for the explicit "byte-for-byte unchanged" requirement.
  const oldFile = join(tmp, shared, "normalise/lazur-before.ts");
  writeFileSync(oldFile, execFileSync("git", ["show", "07ef217^:supabase/functions/_shared/normalise/lazur.ts"], { cwd: root }));
  const before = (await import(pathToFileURL(oldFile).href)).normaliseLazurPage;
  const after = (await import(pathToFileURL(join(root, shared, "normalise/lazur.ts")).href)).normaliseLazurPage;
  const { ingRow } = await import(pathToFileURL(join(root, "tests/iskra-2/fixtures.ts")).href);
  const context = { accountId: "invented-account", rawPayloadId: "invented-page" };
  const outcome = (fn, rows) => {
    try { return JSON.stringify(fn({ transactions: rows }, context)); }
    catch (error) { return JSON.stringify({ error: error.message }); }
  };
  let comparisons = 0;
  for (const status of ["BOOK", "HOLD", "PDNG", null]) {
    for (const direction of ["DBIT", "CRDT", "OTHER"]) {
      for (const remittance of [undefined, [], [""], [" \t"], ["Invented 123", "Card"]]) {
        for (const parties of [{}, { creditor: { name: "Invented Creditor" } }, { debtor: { name: "Invented Debtor" } }, { creditor: { name: " " }, debtor: { name: " " } }]) {
          const row = ingRow({ status, credit_debit_indicator: direction, remittance_information: remittance, ...parties });
          assert.equal(outcome(after, [row, row]), outcome(before, [row, row])); comparisons++;
        }
      }
    }
  }
  for (const patch of [{ transaction_date: null }, { transaction_date: null, booking_date: null },
    { transaction_date: "2025-12-31" }, { transaction_date: "2026-01-01" }, { entry_reference: null },
    { transaction_amount: { amount: "-1.00", currency: "PLN" } }, { transaction_amount: null }]) {
    assert.equal(outcome(after, [ingRow(patch)]), outcome(before, [ingRow(patch)])); comparisons++;
  }
  console.log(`Lazur before/after: ${comparisons}/${comparisons} byte-identical JSON outcomes (including errors).`);

  const run = (pattern) => spawnSync(join(root, "node_modules/.bin/vitest"), ["run", "--config", join(tmp, "vitest.config.mjs"), "-t", pattern], {
    cwd: tmp, encoding: "utf8", env: { ...process.env, NO_COLOR: "1" },
  });
  const mutations = [
    ["Iskra accepts HOLD", "normalise/iskra.ts", 'acceptHold: false', 'acceptHold: true', "drops well-formed"],
    ["Iskra mislabeled Lazur", "normalise/iskra.ts", 'bankLabel: "iskra"', 'bankLabel: "lazur"', "malformed BOOK"],
    ["Digits no longer collapse", "normalise/transaction.ts", '.replace(/\\d+/g, "#")', '.replace(/\\d+/g, "X")', "three recurring"],
    ["Counterparty numbers discarded", "normalise/lazur.ts", 'counterpartyNumber: readCounterpartyNumber(', 'counterpartyNumber: null && readCounterpartyNumber(', "AC4:"],
    ["Lazur loses HOLD", "normalise/lazur.ts", 'bankLabel: "lazur", acceptHold: true', 'bankLabel: "lazur", acceptHold: false', "Lazur still accepts"],
    ["Null value_date becomes empty string", "normalise/lazur.ts", 'valueDate,\n    transactionDateResolved,', 'valueDate: valueDate ?? "",\n    transactionDateResolved,', "preserves the complete"],
  ];
  for (const [name, file, from, to, pattern] of mutations) {
    const path = join(tmp, shared, file), original = readFileSync(path, "utf8");
    assert.ok(original.includes(from), `mutation anchor missing: ${name}`);
    const baseline = run(pattern);
    assert.equal(baseline.status, 0, `baseline failed for ${name}: ${baseline.stdout}${baseline.stderr}`);
    writeFileSync(path, original.replace(from, to));
    const mutated = run(pattern);
    writeFileSync(path, original);
    assert.notEqual(mutated.status, 0, `mutation survived: ${name}`);
    assert.match(mutated.stdout + mutated.stderr, /AssertionError/, `mutation did not fail an assertion: ${name}`);
    console.log(`CAUGHT: ${name} — ${pattern}`);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

// Run manually: node tests/iskra-probe/mutations.mjs
// Mutation copies contain only source code and invented fixtures. Never edit
// the implementation under verification, and never invoke the database suite.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const cases = [
  { name: "round instead of floor", file: "summary.ts",
    from: "Math.floor((count * 100) / total)", to: "Math.round((count * 100) / total)",
    test: "floors 199/200" },
  { name: "log the application JWT", file: "index.ts",
    from: "callCount++;", to: "callCount++; console.error(token);",
    test: "performs exactly one fake catalogue call" },
  { name: "decode raw bytes as UTF-8", file: "index.ts",
    from: "Buffer.from(await response.arrayBuffer())", to: "Buffer.from(await response.text())",
    test: "never logs secrets on http failure" },
  { name: "world-readable raw files", file: "index.ts",
    from: /0o600/g, to: "0o644",
    test: "stores every response byte-for-byte" },
  { name: "allow IBANs through allowedCode", file: "summary.ts",
    from: 'return typeof value === "string" && allowed.includes(value) ? value : OTHER_VALUE;',
    to: 'return typeof value === "string" ? value : OTHER_VALUE;',
    test: "personal values smuggled into code fields: PL00112233445566778899001122" },
  { name: "print product text", file: "summary.ts",
    from: 'return `obecne (${[...trimmed].length} znaków)`;', to: 'return trimmed;',
    test: "does not print a customer-bearing product: Konto Zofia Fikcyjna" },
  { name: "allow uppercase JSON keys", file: "summary.ts",
    from: '/^[a-z][a-z_]{0,39}$/', to: '/^[A-Za-z][A-Za-z_]{0,39}$/',
    test: "does not print a personal value used as a JSON key: Zofia_Fikcyjna" },
  { name: "allow arbitrary redirect error text", file: "index.ts",
    from: '(OAUTH_ERROR_CODES as readonly string[]).includes(parsed.error)', to: 'Boolean(parsed.error)',
    test: "does not echo a session-shaped secret in a bank redirect error" },
  { name: "share valid codes between unrelated fields", file: "summary.ts",
    from: 'allowed.includes(value)',
    to: '[...CASH_ACCOUNT_TYPE_CODES, ...CREDIT_DEBIT_CODES, ...USAGE_CODES, ...BALANCE_TYPE_CODES, ...TRANSACTION_STATUS_CODES, ...SESSION_STATUS_CODES].includes(value as never)',
    test: "cash_account_type uses its own list, not a union" },
];

for (const mutation of cases) {
  const copy = mkdtempSync(join(tmpdir(), "finhub-iskra-mutant-"));
  try {
    mkdirSync(join(copy, "scripts/iskra-probe"), { recursive: true });
    cpSync(join(root, "scripts/iskra-probe"), join(copy, "scripts/iskra-probe"), { recursive: true });
    mkdirSync(join(copy, "supabase/functions/_shared/eb"), { recursive: true });
    for (const name of ["jwt", "redirect", "transactions", "consent"])
      cpSync(join(root, `supabase/functions/_shared/eb/${name}.ts`), join(copy, `supabase/functions/_shared/eb/${name}.ts`));
    mkdirSync(join(copy, "tests/iskra-probe"), { recursive: true });
    for (const name of ["index.test.ts", "summary.test.ts", "allowlists.test.ts", "fake-fetch.mjs"])
      cpSync(join(root, "tests/iskra-probe", name), join(copy, "tests/iskra-probe", name));
    for (const name of ["package.json", "vitest.config.ts"]) cpSync(join(root, name), join(copy, name));
    symlinkSync(join(root, "node_modules"), join(copy, "node_modules"));
    const run = () => {
      try {
        return { code: 0, output: execFileSync(process.execPath,
          [join(root, "node_modules/vitest/vitest.mjs"), "run", "tests/iskra-probe", "-t", mutation.test],
          { cwd: copy, encoding: "utf8", stdio: "pipe" }) };
      } catch (error) {
        return { code: error.status, output: String(error.stdout) + String(error.stderr) };
      }
    };
    const baseline = run();
    if (baseline.code !== 0 || !/1 passed/.test(baseline.output)) throw new Error(`Baseline failed: ${baseline.output}`);
    const file = join(copy, "scripts/iskra-probe", mutation.file);
    const before = readFileSync(file, "utf8");
    const after = before.replace(mutation.from, mutation.to);
    if (before === after) throw new Error("Mutation target not found");
    writeFileSync(file, after);
    const mutant = run();
    const caught = mutant.code === 1 && /AssertionError/.test(mutant.output);
    console.log(`${mutation.name}: baseline PASS; mutant ${caught ? "CAUGHT" : "SURVIVED"}; test: ${mutation.test}`);
    console.log(mutant.output.split("\n").filter((line) => /AssertionError:|Test Files|Tests  /.test(line)).join("\n"));
    if (!caught) { process.exitCode = 1; console.log(mutant.output); }
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}

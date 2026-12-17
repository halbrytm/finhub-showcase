/** Task 22: mutate an allowlisted temporary copy, never the repository implementation.
 * Run: node tests/usage/mutate-events-142-143.ts. The selected tests mock all network/server I/O.
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const copy = mkdtempSync(join(tmpdir(), "finhub-task22-mutants-"));
for (const relative of ["src", "supabase/functions/_shared", "package.json", "tsconfig.json", "vitest.config.ts",
  "tests/usage/contract.ts", "tests/usage/catalogue.test.ts", "tests/usage/events-142-143.test.ts"]) {
  const target = join(copy, relative);
  mkdirSync(dirname(target), { recursive: true });
  cpSync(join(root, relative), target, { recursive: true });
}
symlinkSync(join(root, "node_modules"), join(copy, "node_modules"), "dir");
const config = join(copy, "vitest.config.ts");
writeFileSync(config, readFileSync(config, "utf8").replace("export default defineConfig({", 'export default defineConfig({\n cacheDir: "./.vite-mutation-cache",'));

interface Results {
  numPassedTests: number; numFailedTests: number;
  testResults: { assertionResults: { fullName: string; status: string }[] }[];
}
function run(label: string): Set<string> {
  const result = spawnSync(join(root, "node_modules/.bin/vitest"), ["run", "tests/usage/catalogue.test.ts",
    "tests/usage/events-142-143.test.ts", "--reporter=json"], { cwd: copy, encoding: "utf8" });
  if (result.error) throw result.error;
  writeFileSync(join(copy, `${label}.json`), result.stdout);
  writeFileSync(join(copy, `${label}.stderr.txt`), result.stderr);
  const data = JSON.parse(result.stdout.slice(result.stdout.indexOf("{"))) as Results;
  console.log(`${label}: exit=${result.status}, passed=${data.numPassedTests}, failed=${data.numFailedTests}`);
  return new Set(data.testResults.flatMap((file) => file.assertionResults.filter((test) => test.status === "failed").map((test) => test.fullName)));
}
const baseline = run("baseline");
const mutations = [
  ["retap-wrong-via", "src/components/tab-bar.tsx", 'via: "tab_retap"', 'via: "tab"'],
  ["retap-reads-after-move", "src/components/tab-bar.tsx",
    'const scrolled = scrollBucket(Math.max(0, window.scrollY));\n                    if (!tabRetapTaken(href)) window.scrollTo({ top: 0, left: 0, behavior: "instant" });',
    'if (!tabRetapTaken(href)) window.scrollTo({ top: 0, left: 0, behavior: "instant" });\n                    const scrolled = scrollBucket(Math.max(0, window.scrollY));'],
  ["retap-always-zero", "src/components/tab-bar.tsx", 'scrollBucket(Math.max(0, window.scrollY))', 'scrollBucket(0)'],
  ["scroll-boundary-200", "supabase/functions/_shared/usage/buckets.ts", 'if (px <= 200)', 'if (px < 200)'],
  ["catalogue-drops-retap-scroll", "supabase/functions/_shared/usage/catalogue.ts", '    scrolled_before: SCROLL,', ''],
  ["catalogue-drops-rename", "supabase/functions/_shared/usage/catalogue.ts", '      "cash_rename",', ''],
  ["catalogue-drops-comment-flag", "supabase/functions/_shared/usage/catalogue.ts", '    with_comment: BOOL,', ''],
  ["comment-always-false", "src/components/cash-form/cash-form.tsx", '!editing && checkComment(comment).length > 0', 'false'],
  ["comment-always-true", "src/components/cash-form/cash-form.tsx", '!editing && checkComment(comment).length > 0', 'true'],
  ["partial-save-claims-comment", "src/components/cash-form/cash-form.tsx",
    'savedFlow(saveContext.current, true, { with_comment: false })', 'savedFlow(saveContext.current, true, { with_comment: true })'],
  ["abandon-omits-comment-flag", "src/lib/usage/actions.ts",
    '...(flow === "cash_new" || flow === "cash_edit" ? { with_comment: false } : {})', ''],
  ["saved-omits-properties", "src/lib/usage/actions.ts", '...saved }, context)', '}, context)'],
  ["rename-event-before-success", "src/app/(app)/transakcje/[id]/cash-name.tsx",
    '    if (outcome.ok) {\n      trackAction("detail_action", { action: "cash_rename" }, context);',
    '    trackAction("detail_action", { action: "cash_rename" }, context);\n    if (outcome.ok) {'],
  ["rename-event-missing", "src/app/(app)/transakcje/[id]/cash-name.tsx", '      trackAction("detail_action", { action: "cash_rename" }, context);', ''],
] as const;
for (const [label, relative, old, replacement] of mutations) {
  const target = join(copy, relative);
  const original = readFileSync(target, "utf8");
  if (original.split(old).length !== 2) throw new Error(`Mutation must match once: ${label}`);
  try {
    writeFileSync(target, original.replace(old, replacement));
    const caught = [...run(label)].filter((name) => !baseline.has(name));
    if (caught.length === 0) throw new Error(`Mutation survived: ${label}`);
    for (const name of caught.sort()) console.log(`  CAUGHT: ${name}`);
  } finally {
    writeFileSync(target, original);
  }
}
const restored = run("restored");
if (restored.size !== baseline.size || [...restored].some((name) => !baseline.has(name))) throw new Error("Restored copy differs from baseline");
console.log(`All ${mutations.length} mutants caught. Artifacts: ${copy}`);

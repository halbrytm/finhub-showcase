// Explicit verifier probe: node tests/budget-b5b1/mutate.mjs
// Only a throwaway source copy OUTSIDE the repository is changed. No DB/network is used.
import { cpSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const root = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const copy = mkdtempSync(join(tmpdir(), "finhub-b5b1-mutations-"));
const mutations = [
  ["completion-exclusive", "items.ts", "realisedMinor >= progress.plannedMinor", "realisedMinor > progress.plannedMinor"],
  ["refund-reverses-completion", "items.ts", "? progress.spentMinor : progress.receivedMinor", "? progress.spentMinor - progress.refundedMinor : progress.receivedMinor"],
  ["refund-sums-debits", "items.ts", '.filter((piece) => piece.row.direction === "CRDT")', '.filter((piece) => piece.row.direction === "DBIT")'],
  ["inflow-reversed", "items.ts", "receivedMinor: exactSum(pieces.map((piece) => signedAmount(piece.row)))", "receivedMinor: exactSum(pieces.map((piece) => -signedAmount(piece.row)))"],
  ["current-month-already-due", "items.ts", "month < today.month", "month <= today.month"],
  ["ignore-plan-year-in-due", "items.ts", "return planYear < today.year || (planYear === today.year && month < today.month);", "return month < today.month;"],
  ["all-payments-due", "items.ts", ".filter((payment) => isBefore(planYear, payment.month, today))", ".filter(() => true)"],
  ["overdue-inclusive", "items.ts", "realisedMinor < dueMinor", "realisedMinor <= dueMinor"],
  ["refund-overdue-inclusive", "items.ts", "progress.refundedMinor < refundsDueMinor", "progress.refundedMinor <= refundsDueMinor"],
  ["completed-hides-refund-overdue", "items.ts", "refundOverdue = progress.refundedMinor < refundsDueMinor;", 'refundOverdue = status !== "zrealizowana" && progress.refundedMinor < refundsDueMinor;'],
  ["no-in-progress-status", "items.ts", ": pieces.length > 0", ": false"],
  ["outside-totals-still-count", "items.ts", "if (isOutsideTotals(row)) continue;", "if (false && isOutsideTotals(row)) continue;"],
  ["vanished-part-falls-back-to-remainder", "items.ts", "const piece = counted.get(key);", "const piece = counted.get(key) ?? counted.get(pin.transactionId);"],
  ["do-not-expand-splits", "items.ts", "for (const row of expandSplits(rows))", "for (const row of rows)"],
  ["ignore-part-identity", "items.ts", "const part = partOf(row);", "const part = null;"],
  ["no-stable-piece-sort", "items.ts", "for (const list of result.values()) list.sort(comparePieces);", "// Deliberately leave input-dependent order."],
  ["sum-foreign-currencies", "items.ts", "if (pieces.some((piece) => piece.row.currency !== PLAN_CURRENCY))", "if (false && pieces.some((piece) => piece.row.currency !== PLAN_CURRENCY))"],
  ["allow-duplicate-pins", "items.ts", "if (seen.has(key)) throw new Error(`budget: piece ${key} is pinned twice`);", "// Deliberately allow two pins."],
  ["allow-kind-mismatch", "items.ts", "if (entry.item.kind !== pin.itemKind)", "if (false && entry.item.kind !== pin.itemKind)"],
  ["show-item-suggestion", "items.ts", "if (entry.item.suggestion) return null;", "// Deliberately show suggestion."],
  ["list-month-suggestions", "items.ts", "if (item.suggestion) continue;", "// Deliberately list suggestions."],
  ["ignore-planned-year", "items.ts", "planYear === input.year &&", "true &&"],
  ["omit-refund-month-membership", "items.ts", "item.refunds.some((refund) => refund.month === input.month)", "false"],
  ["omit-cross-year-pins", "items.ts", "const pinnedInMonth = pieces.some", "const pinnedInMonth = planYear === input.year && pieces.some"],
  ["pin-date-ignores-year", "items.ts", "piece.row.resolvedDate.slice(0, 7) === monthKey", "Number(piece.row.resolvedDate.slice(5, 7)) === input.month"],
  ["omit-overdue-month-items", "items.ts", "const overdue = isCurrent &&", "const overdue = false && isCurrent &&"],
  ["omit-refund-overdue-month-items", "items.ts", '(view.status === "zalegla" || view.refundOverdue === true)', '(view.status === "zalegla")'],
  ["overdue-in-every-shown-month", "items.ts", "const overdue = isCurrent &&", "const overdue ="],
  ["current-month-ignores-year", "items.ts", "const isCurrent = input.year === today.year && input.month === today.month;", "const isCurrent = input.month === today.month;"],
  ["statuses-as-of-viewed-month", "items.ts", "const view = viewOf(entry, pieces, today);", "const view = viewOf(entry, pieces, { year: input.year, month: input.month });"],
  ["floating-money-accumulation", "pieces.ts", "total += BigInt(value);", "total = BigInt(Number(total) + value);"],
];

try {
  mkdirSync(join(copy, "supabase/functions"), { recursive: true });
  cpSync(join(root, "supabase/functions/_shared"), join(copy, "supabase/functions/_shared"), { recursive: true });
  cpSync(join(root, "tests/budget-b5b1"), join(copy, "tests/budget-b5b1"), { recursive: true });
  cpSync(join(root, "vitest.config.ts"), join(copy, "vitest.config.ts"));
  writeFileSync(join(copy, "package.json"), '{"type":"module"}');
  symlinkSync(join(root, "node_modules"), join(copy, "node_modules"), "dir");
  const run = () => spawnSync(join(root, "node_modules/.bin/vitest"),
    ["run", "tests/budget-b5b1", "--reporter=verbose"], { cwd: copy, encoding: "utf8", timeout: 30000 });
  const baseline = run();
  if (baseline.status !== 0) throw new Error(`Copy baseline failed:\n${baseline.stdout}\n${baseline.stderr}`);
  console.log(`Temporary-copy baseline: ${baseline.stdout.split("\n").find(line => /^\s*Tests\s/.test(line))?.trim()}`);
  let caught = 0;
  for (const [name, file, from, to] of mutations) {
    const path = join(copy, "supabase/functions/_shared/budget", file);
    const original = readFileSync(path, "utf8");
    if (original.split(from).length !== 2) throw new Error(`Mutation target not unique: ${name}`);
    let result;
    try {
      writeFileSync(path, original.replace(from, to));
      result = run();
    } finally {
      writeFileSync(path, original);
    }
    const output = `${result.stdout}\n${result.stderr}`;
    const failures = output.split("\n").filter(line => line.trim().startsWith("FAIL "));
    const detected = result.status !== 0 && failures.some(line => line.includes(".test.ts >"));
    if (detected) caught++;
    console.log(`${name}: ${detected ? "CAUGHT" : "SURVIVED/ERROR"} | ${failures[0]?.trim() ?? output}`);
  }
  console.log(`Mutations caught: ${caught}/${mutations.length}`);
  if (caught !== mutations.length) process.exitCode = 1;
} finally {
  rmSync(copy, { recursive: true, force: true });
}

// Run explicitly with `node tests/budget-b4a/mutate.mjs`. Never edits production source.
import { cpSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const copy = mkdtempSync(join(tmpdir(), 'finhub-b4a-mutations-'));
const mutations = [
  ['refund-float', 'refund.ts', 'return Number(rounded);', 'return Math.round(percent * amountMinor / 100);'],
  ['refund-negative-ties-away', 'refund.ts', 'return Number(rounded);', 'return product < 0n && product % 100n === -50n ? Number(rounded - 1n) : Number(rounded);'],
  ['wrong-prior-month', 'refund.ts', 'previousAmounts[12 + source - 1]', 'previousAmounts[12 + source - 2]'],
  ['overwrite-edited-refund', 'refund.ts', 'm > lastMonth || month.refundEdited', 'm > lastMonth'],
  ['next-year-recompute-too-far', 'refund.ts', 'resolveRows(input, input.refund.delay)', 'resolveRows(input, 12)'],
  ['drobne-subtract-on-entry', 'drobne.ts', 'exactSum([value, categoryAmounts[i] as number])', 'exactSum([value, -(categoryAmounts[i] as number)])'],
  ['drobne-clear-on-exit', 'drobne.ts', 'drobneAmounts: [...drobneAmounts]', 'drobneAmounts: Array(12).fill(0)'],
  ['current-month-complete', 'prefill.ts', '< todayMonth', '<= todayMonth'],
  ['include-pinned-and-flagged', 'pieces.ts', 'if (piece.pin !== null || piece.flagged) continue;', 'if (false) continue;'],
  ['refund-prefill-from-debits', 'prefill.ts', 'kind === "debit" ? flow.debitMinor : flow.creditMinor', 'flow.debitMinor'],
  ['average-eleven-months', 'prefill.ts', 'series.denominator * 12n', 'series.denominator * 11n'],
  ['prefill-ties-toward-zero', 'prefill.ts', '2n * magnitude + divisor', '2n * magnitude + divisor - 1n'],
  ['round-before-average', 'prefill.ts', 'const net = checkSafe(base.netMinor);', 'const net = checkSafe(roundToStep(BigInt(base.netMinor), 1n));'],
  ['ignore-new-side', 'prefill.ts', 'base.side === side ? net : -net', 'net'],
  ['omit-low-total-members', 'prefill.ts', 'total < DROBNE_THRESHOLD_MINOR', 'total < 0'],
  ['items-not-suggestions', 'prefill.ts', 'suggestion: true,', 'suggestion: false,'],
  ['count-grid-suggestions', 'grid.ts', 'if (item.suggestion) continue;', 'if (false) continue;'],
  ['reverse-month-net', 'grid.ts', 'exactSum([inflows, -(plannedExpenses[i] as number)])', 'exactSum([-inflows, plannedExpenses[i] as number])'],
  ['omit-december-total', 'grid.ts', 'totalMinor: exactSum(months)', 'totalMinor: exactSum(months.slice(0, 11))'],
  ['reset-cumulative-each-month', 'grid.ts', 'cumulativeNet[cumulativeNet.length - 1] ?? 0', '0'],
  // Unreachable equality with valid no-prior-plan inputs: average rounded to 1000 * 12.
  ['threshold-inclusive-equivalent', 'prefill.ts', 'total < DROBNE_THRESHOLD_MINOR', 'total <= DROBNE_THRESHOLD_MINOR'],
];
try {
  mkdirSync(join(copy, 'supabase/functions'), { recursive: true });
  cpSync(join(root, 'supabase/functions/_shared'), join(copy, 'supabase/functions/_shared'), { recursive: true });
  cpSync(join(root, 'tests/budget-b4a'), join(copy, 'tests/budget-b4a'), { recursive: true });
  cpSync(join(root, 'vitest.config.ts'), join(copy, 'vitest.config.ts'));
  writeFileSync(join(copy, 'package.json'), '{"type":"module"}');
  symlinkSync(join(root, 'node_modules'), join(copy, 'node_modules'), 'dir');
  const run = () => spawnSync(join(root, 'node_modules/.bin/vitest'), ['run', 'tests/budget-b4a', '--reporter=verbose'], { cwd: copy, encoding: 'utf8' });
  const baseline = run();
  const failedNames = output => new Set(output.split('\n').filter(line => line.trim().startsWith('FAIL ')).map(line => line.trim()));
  const baselineOutput = `${baseline.stdout}\n${baseline.stderr}`;
  const baselineFailures = failedNames(baselineOutput);
  if (baselineFailures.size !== 2 || [...baselineFailures].some(name => !name.includes('inherited Drobne in'))) {
    throw new Error(`Unexpected copy baseline:\n${baselineOutput}`);
  }
  console.log(`Temporary-copy baseline: ${baselineOutput.split('\n').find(line => /^\s*Tests\s/.test(line))?.trim()}`);
  console.log('CAUGHT means additional failing test(s), not the two existing Drobne failures.');
  for (const [name, file, from, to] of mutations) {
    const path = join(copy, 'supabase/functions/_shared/budget', file);
    const original = readFileSync(path, 'utf8');
    if (original.split(from).length !== 2) throw new Error(`Mutation target not unique: ${name}`);
    writeFileSync(path, original.replace(from, to));
    const result = run();
    writeFileSync(path, original);
    const output = `${result.stdout}\n${result.stderr}`;
    const additional = [...failedNames(output)].filter(name => !baselineFailures.has(name));
    const failure = additional[0];
    const summary = output.split('\n').find(line => /^\s*Tests\s/.test(line))?.trim();
    console.log(`${name}: ${additional.length > 0 ? 'CAUGHT' : 'SURVIVED'} | ${summary} | ${failure ?? ''}`);
  }
} finally {
  rmSync(copy, { recursive: true, force: true });
}

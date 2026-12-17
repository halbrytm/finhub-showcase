// Mutation sensitivity, round 2 (cff1d25). Every mutation is made in an external copy
// (OCTOBER_SCRATCH, else the OS temp dir); repository implementation is never changed.
// Each case first runs its selected test GREEN on the unmutated copy, then mutates and reruns.
// CAUGHT = the rerun fails with an AssertionError. Run: node tests/budget-b6-october/mutate.mjs
import { cpSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const scratch = mkdtempSync(join(process.env.OCTOBER_SCRATCH ?? tmpdir(), 'finhub-october-mutations-'));
const pure = 'supabase/functions/_shared/budget/october.ts', cli = 'scripts/budget-import-2026/index.ts';
const REPORT = 'tests/budget-b6-october/MUTANT-REPORT.txt';

const moveEditedLast = (s) => {
  const start = s.indexOf('  const edited = result.lines.filter((l) => l.wasEdited).sort(byName);');
  const end = s.indexOf('  for (const [side, label] of sides) {\n    const list');
  if (start < 0 || end < 0) return null;
  const block = s.slice(start, end);
  return (s.slice(0, start) + s.slice(end)).replace('  const ownRefunds =', block + '  const ownRefunds =');
};
const reportFile = (s) => s.includes('const { result, names, retired } = report;')
  ? s.replace('#!/usr/bin/env node\n', "#!/usr/bin/env node\nimport { writeFileSync as mutationWrite } from 'node:fs';\n")
     .replace('const { result, names, retired } = report;',
       `mutationWrite('${REPORT}', 'Invented report'); const { result, names, retired } = report;`)
  : null;

// [criterion, mutation, file, edits ([from,to][] or fn), test file, -t filter]
const cases = [
  ['§7 separate mode, no re-import', 'October mode accepts --file', cli, [['if (file !== undefined) {', 'if (false) {']], 'october', 'refuses missing plan and never re-imports'],
  ['refuses before 1 Nov Warsaw', 'first Warsaw instant of 1 Nov rejected (>= → >)', pure, [['warsawDate(now) >=', 'warsawDate(now) >']], 'pure', 'refuses no plan/approved'],
  ['dry run by default', 'dry run writes (read-only dropped, writer unconditional)', cli, [['await sql.begin("read only", ', 'await sql.begin('], ['if (apply) {\n    await writeOctober(tx, result.cells);', '{\n    await writeOctober(tx, result.cells);']], 'october', 'dry preview independently'],
  ['October = base net', 'October base net +1 grosz', pure, [['amount = netOf(line.categoryId);', 'amount = netOf(line.categoryId) + 1;']], 'october', 'dry run and apply list identical'],
  ['hand edits overwritten', 'hand-edited October preserved', pure, [['amountMinor: amount, edited: false', 'amountMinor: month.edited ? month.amountMinor : amount, edited: false']], 'october', 'dry run and apply list identical'],
  ['hand edits listed first', 'hand-edited section printed after the refund sections', cli, moveEditedLast, 'october', 'hand-edited October cells are listed separately FIRST'],
  ['Drobne = Σ members', 'Drobne +7 grosze', pure, [['amount = exactSum(input.drobneMembers.map', 'amount = 7 + exactSum(input.drobneMembers.map']], 'october', 'dry run and apply list identical'],
  ['refunds follow (AC17–AC19)', '2026 line refunds not recomputed', pure, [['if (line.refund !== null) {', 'if (false) {']], 'october', 'dry run and apply list identical'],
  ['2027 dependent refunds follow (B7)', '2027 refunds not recomputed', pure, [['if (line.next !== null && line.next.refund !== null) {', 'if (false) {']], 'october', 'dry run and apply list identical'],
  ['changes nothing else; repeat is a no-op', 'empty apply sets October edited flags', cli, [['if (cells.length === 0) return;', "if (cells.length === 0) { await tx`update public.budget_line_months set edited=true where month=10`; return; }"]], 'october', 'dry run and apply list identical'],
  ['apply is one transaction', 'commit, then one cell per statement', cli, [['    await writeOctober(tx, result.cells);\n', '    await tx.unsafe("commit"); for (const cell of result.cells) await writeOctober(tx, [cell]);\n']], 'october', 'late write failure'],
  ['refuses on an approved plan', 'approved plan allowed', pure, [['if (input.plan.status !== "draft")', 'if (false)']], 'october', 'refuses an approved plan'],
  ['approval during apply', 'plan row not locked by apply', cli, [['where year = ${YEAR} ${apply ? tx`for no key update` : none}', 'where year = ${YEAR}']], 'october', 'approval requested after apply has locked the plan'],
  ['member edit between dry run and apply refuses', 'fingerprint comparison removed', cli, [['if (apply && fingerprint !== previewed) {', 'if (false) {']], 'october', 'member October edit between dry run and apply'],
  ['fingerprint covers stored state', 'fingerprint omits the stored (before) month', pure, [['    c.before.amountMinor, c.before.edited, c.before.refundMinor, c.before.refundEdited,\n', '']], 'october', 'a hand-edited October re-typed between runs'],
  ['stored-row guard inside apply', 'stored-month comparison removed from the UPDATE', cli, [['and m.amount_minor = x.old_amount_minor and m.edited = x.old_edited\n       and m.refund_minor = x.old_refund_minor and m.refund_edited = x.old_refund_edited', '']], 'october', 'stored October row edited after apply reads it'],
  ['activity log source import', "finhub.source 'manual'", cli, [["set_config('finhub.source', 'import', true)", "set_config('finhub.source', 'manual', true)"]], 'october', 'dry run and apply list identical'],
  ['no member identity', 'invented member uuid stamped on the run', cli, [["await tx`select set_config('finhub.source', 'import', true)`;", "await tx`select set_config('finhub.source', 'import', true)`; await tx`select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000131', true)`;"]], 'october', 'dry run and apply list identical'],
  ['no report file in the repository', 'CLI writes a report file', cli, reportFile, 'october', 'reports names and amounts only to stdout'],
  ['finding 1: apply writes', 'jsonb parameter back to JSON.stringify', cli, [['${tx.json(rows)}::jsonb', '${JSON.stringify(rows)}::jsonb']], 'october', 'dry run and apply list identical'],
  ['money bound before writing', 'pre-write bound check removed', cli, [['if (refusedBefore !== null) throw', 'if (false) throw']], 'october', 'plan 2026 at MAX with payments filler, over by 1n'],
  ['money bound: post-write re-check', 'post-write re-check removed', cli, [['const refusedAfter = octoberMoneyRefusal(after, []);', 'const refusedAfter = null as OctoberMoneyRefusal | null;']], 'october', 'member raise committed after the pre-check'],
  ['money bound: I12 advisory lock', "advisory lock on a different key ('budget_plan_totl:')", cli, [["'budget_plan_total:' || p.id::text", "'budget_plan_totl:' || p.id::text"]], 'october', 'member raise committing while the run holds the 2026 advisory lock'],
  ['money bound counts suggestions (as I12)', 'suggestion items skipped in the total', pure, [['  for (const item of plan.items) {\n', '  for (const item of plan.items) {\n    if (item.suggestion) continue;\n']], 'october', 'plan 2026 at MAX with suggestion filler, over by 1n'],
  ['money bound counts previous-year refunds (as I12)', 'previous-year offset-1 refunds skipped in the total', pure, [['if (refundYearOffset(refund) === 1) values.push', 'if (false) values.push']], 'october', 'plan 2026 at MAX with previous-year refunds filler, over by 1n'],
  ['money bound checks 2027', '2027 plan never checked', pure, [['return cells.some((c) => c.year === year + 1) ? [year, year + 1] : [year];', 'return [year];']], 'october', 'plan 2027 at MAX with payments filler, over by 1n'],
  ['money bound: planGrid as second line', 'I12 sum check removed (planGrid alone)', pure, [['planTotal(applied, plan.previousPlanItems);', 'void 0;']], 'october', 'money bound: October cannot commit'],
];

try {
  for (const [src, dst] of [['scripts/budget-import-2026', 'scripts/budget-import-2026'], ['supabase/functions/_shared', 'supabase/functions/_shared'], ['src/lib/transakcje/accounts.ts', 'src/lib/transakcje/accounts.ts']]) {
    mkdirSync(join(scratch, dst, '..'), { recursive: true }); cpSync(src, join(scratch, dst), { recursive: true });
  }
  symlinkSync(resolve('node_modules'), join(scratch, 'node_modules')); writeFileSync(join(scratch, 'package.json'), '{"type":"module"}');
  const original = { [pure]: readFileSync(join(scratch, pure), 'utf8'), [cli]: readFileSync(join(scratch, cli), 'utf8') };
  const restore = () => { for (const f of [pure, cli]) writeFileSync(join(scratch, f), original[f]); };
  const run = (file, filter) => {
    const r = spawnSync('npx', ['vitest', 'run', `tests/budget-b6-october/${file}.test.ts`, '-t', filter],
      { encoding: 'utf8', timeout: 120000, env: { ...process.env, OCTOBER_MUTATION_ROOT: scratch } });
    return { status: r.status, out: (r.stdout ?? '') + (r.stderr ?? '') };
  };
  for (const [criterion, name, file, edits, test, filter] of cases) {
    const only = process.argv[2] ?? process.env.OCTOBER_MUTATION_NAME;
    if (only && !name.includes(only)) continue;
    restore();
    const baseline = run(test, filter);
    const ran = baseline.out.match(/Tests\s+[^\n]*/)?.[0] ?? '';
    if (baseline.status !== 0 || !/passed/.test(ran)) { console.log(`INVALID BASELINE: ${name}; ${ran}\n${baseline.out.slice(-800)}`); continue; }
    let source = original[file];
    if (typeof edits === 'function') source = edits(source);
    else for (const [from, to] of edits) { if (!source.includes(from)) { source = null; break; } source = source.replaceAll(from, to); }
    if (source === null) { console.log(`MISSING TARGET: ${name}`); continue; }
    writeFileSync(join(scratch, file), source);
    const r = run(test, filter);
    const caught = r.status !== 0 && r.out.includes('AssertionError');
    console.log(`${caught ? 'CAUGHT' : 'SURVIVED/INVALID'} [${criterion}] ${name}; test="${filter}"; baseline ${ran.trim()}`);
    console.log('  ' + (r.out.match(/AssertionError:[^\n]*/)?.[0] ?? r.out.match(/(?:Error):[^\n]*/)?.[0] ?? r.out.slice(-300)));
    if (r.out.includes('nie mógłby policzyć')) console.log('  (planGrid refusal text present in the mutated run)');
    console.log('  ' + (r.out.match(/Tests\s+[^\n]*/)?.[0] ?? ''));
    rmSync(REPORT, { force: true });
  }
} finally { rmSync(scratch, { recursive: true, force: true }); rmSync(REPORT, { force: true }); }

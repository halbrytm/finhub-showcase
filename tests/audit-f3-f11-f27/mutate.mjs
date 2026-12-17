/** Break source copies outside the repository, never the checked implementation. No DB I/O. */
import { mkdtempSync, readFileSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
const root = process.cwd(), dir = mkdtempSync('/private/tmp/finhub-audit-amount-mutations-');
symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'));
const cases = [
  ['R1 data', 'MODEL', 'src/lib/budget/item-screen.ts', 'pending: input.pendingIds?.has(row.id) ?? false', 'pending: false', 'pending data follows'],
  ['R1 item', 'ITEM', 'src/components/budget-item/item-screen.tsx', 'pending={piece.pending}', 'pending={false}', 'item pieces:'],
  ['R1 outside', 'PAGE', 'src/app/(app)/miesiac/budzet/page.tsx', 'pending={row.pending}', 'pending={false}', 'outside-plan pending'],
  ['R1 pin', 'PIN', 'src/app/(app)/transakcje/[id]/przypnij/pin-picker.tsx', 'pending={row.pending}', 'pending={false}', 'pin picker top'],
  ['R1 pair', 'PAIR', 'src/app/(app)/transakcje/[id]/polacz/pair-picker.tsx', 'pending={picker.row.pending}', 'pending={false}', 'pair picker top'],
  ['R2 item', 'ITEM', 'src/components/budget-item/item-screen.tsx', 'className="text-[13px] font-semibold" />', 'className="text-[13px] font-semibold text-accent" />', 'item pieces:'],
  ['R2 pair candidate', 'PAIR', 'src/app/(app)/transakcje/[id]/polacz/pair-picker.tsx', 'className="text-[15px] font-semibold" />', 'className="text-[15px] font-semibold text-accent" />', 'pair picker top'],
];
let caught = 0;
try {
  for (const [label, key, file, from, to, filter] of cases) {
    const source = readFileSync(file, 'utf8').replace(/from "(\.\.?\/[^\"]+)"/g, (_, p) => `from "${resolve(root, dirname(file), p)}"`);
    if (!source.includes(from)) throw Error(`Missing mutation target: ${label}`);
    const copy = join(dir, key + (file.endsWith('tsx') ? '.tsx' : '.ts'));
    const run = () => spawnSync(join(root, 'node_modules/.bin/vitest'), ['run', 'tests/audit-f3-f11-f27', '-t', filter], { cwd: root, env: { ...process.env, [`FINHUB_AUDIT_${key}_COPY`]: copy }, encoding: 'utf8', timeout: 60000 });
    writeFileSync(copy, source);
    const base = run();
    if (base.status !== 0) throw Error(`${label} copy baseline failed:\n${base.stdout}\n${base.stderr}`);
    writeFileSync(copy, source.replace(from, to));
    const result = run();
    const output = result.stdout + result.stderr;
    const hit = result.status === 1 && /AssertionError:/.test(output) && /FAIL.*tests\/audit-f3-f11-f27/.test(output);
    if (hit) caught++;
    console.log(`${label}: ${hit ? 'CAUGHT' : 'SURVIVED/ERROR'}`);
    console.log(output.split('\n').filter(l => /FAIL |AssertionError:|Tests  /.test(l)).join('\n'));
  }
  console.log(`Mutations caught: ${caught}/${cases.length}`);
  if (caught !== cases.length) process.exitCode = 1;
} finally { rmSync(dir, { recursive: true, force: true }); }

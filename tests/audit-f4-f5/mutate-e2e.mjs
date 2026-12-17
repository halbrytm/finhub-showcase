/** #186/#187 browser mutations: copy the checkout (tracked and untracked, not ignored files) outside the repository,
 * break one thing per copy, build it and run `miesiac.spec.ts -g audit-f4-f5` there. The copy's `.env.local` is
 * written fresh for the LOCAL stack only (127.0.0.1, `supabase status`'s publishable key); the checkout's own env file
 * is neither read nor copied, and no key is printed. `node tests/audit-f4-f5/mutate-e2e.mjs [label…]` */
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, copyFileSync, symlinkSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
const root = process.cwd();
const header = 'src/app/(app)/miesiac/budzet/header.tsx', miesiac = 'src/app/(app)/miesiac/page.tsx';
const cases = [
  ['title padlock removed', header, '{closed && (\n            <span role="img" aria-label="Miesiąc zamknięty"', '{false && (\n            <span role="img" aria-label="Miesiąc zamknięty"'],
  ['title padlock after the chevron', header, `          {closed && (
            <span role="img" aria-label="Miesiąc zamknięty" className="flex text-ink-muted">
              <LockIcon size={18} />
            </span>
          )}
          <Icon name="chevron-down" size={20} className="text-ink-muted" />`, `          <Icon name="chevron-down" size={20} className="text-ink-muted" />
          {closed && (
            <span role="img" aria-label="Miesiąc zamknięty" className="flex text-ink-muted">
              <LockIcon size={18} />
            </span>
          )}`],
  ['pinned bar not told', header, '          closed={closed}\n', ''],
  ['sheet padlock 6 px after the label', header, 'ml-[3px]', 'ml-[6px]'],
  ['sheet padlock in ink, not ink2', header, '${selected ? "" : "text-ink-muted"}', '${selected ? "" : "text-ink"}'],
  ['sheet marks no month', header, 'const locked = closedMonths.includes(key);', 'const locked = false;'],
  ['Miesiąc closed month without the list', miesiac, '(view.kind === "past-open" || view.kind === "past-closed")', 'view.kind === "past-open"'],
];
const only = process.argv.slice(2);
const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(f => f && !f.startsWith('.claude/worktrees/') && !f.startsWith('spike/') && !f.startsWith('docs/') && !f.startsWith('.ai/') && !/\.(xlsx|csv|pdf)$/i.test(f)); // never carry real records along
const status = execFileSync('npx', ['supabase', 'status', '-o', 'env'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const publishable = /^PUBLISHABLE_KEY="?([^"\n]+)"?$/m.exec(status)?.[1];
if (!publishable) throw Error('local stack not running');
let caught = 0, total = 0;
for (const [label, file, from, to] of cases) {
  if (only.length && !only.includes(label)) continue;
  const dir = mkdtempSync('/private/tmp/finhub-f4-e2e-');
  try {
    for (const f of files) { try { mkdirSync(dirname(join(dir, f)), { recursive: true }); copyFileSync(join(root, f), join(dir, f)); } catch { /* deleted in the tree */ } }
    symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'));
    writeFileSync(join(dir, '.env.local'), `SUPABASE_URL=http://127.0.0.1:54321\nSUPABASE_PUBLISHABLE_KEY=${publishable}\n`);
    // Turbopack resolves only inside its root; the copy's node_modules is a link to the checkout's, so the copy's
    // root is the common ancestor. The copy's config only.
    const config = readFileSync(join(dir, 'next.config.ts'), 'utf8');
    writeFileSync(join(dir, 'next.config.ts'), config.replace('skipTrailingSlashRedirect: true,', 'skipTrailingSlashRedirect: true,\n  turbopack: { root: "/" },\n  outputFileTracingRoot: "/",'));
    const source = readFileSync(join(dir, file), 'utf8');
    if (!source.includes(from)) throw Error(`Missing mutation target: ${label}`);
    writeFileSync(join(dir, file), source.replace(from, to));
    total++;
    const result = spawnSync(join(root, 'node_modules/.bin/playwright'), ['test', 'tests/e2e/miesiac.spec.ts', '-g', 'audit-f4-f5', '--project', 'webkit-iphone'], { cwd: dir, encoding: 'utf8', timeout: 540000 });
    const output = result.stdout + result.stderr;
    const failed = [...output.matchAll(/✘\s+\d+ .*?› audit-f4-f5 › (audit-f4-f5 [^(]*)/g)].map(m => m[1].trim());
    const error = /Error: (.*)/.exec(output)?.[1] ?? '';
    const hit = result.status !== 0 && failed.length > 0;
    if (hit) caught++;
    console.log(`${hit ? 'CAUGHT' : 'MISSED'}: ${label}${failed.length ? ` — ${failed.map(f => f.slice(0, 60)).join(' | ')} — ${error.slice(0, 140)}` : `\n${output.slice(-1500)}`}`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
console.log(`${caught}/${total} browser mutations caught`);
if (caught !== total) process.exit(1);

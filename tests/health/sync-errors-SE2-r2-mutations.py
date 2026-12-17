"""Round-2 fault injection, implementation copies outside repository; pure tests only (no shared DB)."""
from pathlib import Path
import shutil, subprocess, tempfile
root = Path(__file__).resolve().parents[2]
copy = Path(tempfile.mkdtemp(prefix='finhub-se2-r2-mutations-', dir='/tmp'))
for path in ['src', 'supabase/functions/_shared']:
    shutil.copytree(root/path, copy/path)
for path in ['tests/home/home-view.test.ts', 'tests/usage/sync-errors-SE2.test.ts', 'package.json', 'vitest.config.ts', 'tsconfig.json']:
    (copy/path).parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(root/path, copy/path)
(copy/'node_modules').symlink_to(root/'node_modules', target_is_directory=True)
evidence = root/'tests/health/sync-errors-SE2-r2-evidence'
pattern = 'stored reference date|summed bank chooses|Pozostałe keeps|failure banner, including|limit sends|retains sync_stale|empty and consent-only|catalogue accepts exactly'
cmd = [str(root/'node_modules/.bin/vitest'), 'run', '--root', str(copy), 'tests/home/home-view.test.ts', 'tests/usage/sync-errors-SE2.test.ts', '-t', pattern]
def run(name):
    result = subprocess.run(cmd, cwd=copy, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    (evidence/(name+'.log')).write_text(result.stdout)
    return result
baseline=run('mutation-baseline')
assert baseline.returncode==0, baseline.stdout
print('baseline PASS (selected pure cases; known no-figure failures not selected)',flush=True)
mutations = [
 ('remove-old-date', 'src/lib/home/view.ts', 'return { whenMs: Date.parse(`${storedDay}T00:00:00Z`), note: expiredNote(storedDay) };', 'return { whenMs: null, note: null };'),
 ('ignore-reference-date', 'src/lib/home/view.ts', 'if (balance.reference_date != null) return [balance.reference_date];', 'if (false) return [balance.reference_date!];'),
 ('drop-failure-event', 'src/components/banner/home-banners.tsx', 'banner.kind === "failure"), "sync_failed"', 'false), "sync_failed"'),
 ('drop-limit-event', 'src/components/banner/home-banners.tsx', 'banner.kind === "limit"), "sync_limit"', 'false), "sync_limit"'),
 ('act-not-error', 'src/components/banner/home-banners.tsx', 'banner.kind === "failure"), "sync_failed"', 'banner.kind === "failure" && !banner.act), "sync_failed"'),
 ('stale-new-kind', 'src/components/banner/home-banners.tsx', 'banner.kind === "schedule"), "sync_stale"', 'banner.kind === "schedule"), "sync_failed"'),
 ('catalogue-old-kinds', 'supabase/functions/_shared/usage/catalogue.ts', 'enumOf("load", "save", "sync_stale", "sync_failed", "sync_limit", "offline")', 'enumOf("load", "save", "sync_stale", "offline")'),
]
for name,path,old,new in mutations:
    p=copy/path; original=p.read_text(); assert original.count(old)==1,(name,original.count(old))
    p.write_text(original.replace(old,new)); result=run(name); p.write_text(original)
    assert result.returncode!=0 and 'AssertionError:' in result.stdout, (name,result.stdout)
    print(name,'CAUGHT (assertion failure)',flush=True)
print('Copy:',copy)

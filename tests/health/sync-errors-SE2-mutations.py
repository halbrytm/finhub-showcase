"""Mutation audit: copy only application/shared code and invented tests OUTSIDE the repository.
Run serially, never at the same time as Playwright (one local test database).
"""
from pathlib import Path
import shutil, subprocess, tempfile
root = Path(__file__).resolve().parents[2]
copy = Path(tempfile.mkdtemp(prefix='finhub-se2-mutations-',dir='/tmp'))
for path in ['src','supabase/functions/_shared','tests/support']:
    shutil.copytree(root/path,copy/path)
for path in ['tests/health/sync-errors-SE2.test.ts','tests/home/home-view.test.ts','package.json','vitest.config.ts','tsconfig.json','supabase/config.toml']:
    (copy/path).parent.mkdir(parents=True,exist_ok=True)
    shutil.copyfile(root/path,copy/path)
(copy/'node_modules').symlink_to(root/'node_modules',target_is_directory=True)
evidence = root/'tests/health/sync-errors-SE2-evidence'
mutations = [
 ('runs61','src/lib/health/data.ts','const RUNS_READ = 60;','const RUNS_READ = 61;'),
 ('ignore-access-budget','src/lib/health/data.ts','.map((access) => access.accessed_at)','.map(() => "2000-01-01T00:00:00Z")'),
 ('cap-connections','supabase/functions/_shared/health/syncScreens.ts','    target,','    "home",'),
 ('split-tier-sentence','supabase/functions/_shared/health/syncScreens.ts','banner.whatToDo.replaceAll(" ", NBSP)','banner.whatToDo'),
 ('amber-failure','supabase/functions/_shared/health/syncScreens.ts','return { tone: "red", text: "Ostatnia próba nieudana" };','return { tone: "amber", text: "Ostatnia próba nieudana" };'),
 ('exclude-muted-sum','src/lib/home/view.ts','if (row.value === null) continue;','if (row.value === null || row.muted) continue;'),
 ('lose-header-day','src/lib/home/view.ts','headerSyncTime(facts.oldestMs, home.now)','facts.oldest'),
 ('dead-p6-check','supabase/functions/_shared/health/syncBanner.ts','input.scheduleDead && args.partTier !== "act"','input.scheduleDead'),
]
for name, path, old, new in mutations:
    p = copy/path; original = p.read_text()
    assert original.count(old)==1,(name, original.count(old))
    p.write_text(original.replace(old,new))
    run = subprocess.run([str(root/'node_modules/.bin/vitest'),'run','--root',str(copy),'tests/health/sync-errors-SE2.test.ts','tests/home/home-view.test.ts'],cwd=copy,text=True,stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
    (evidence/(name+'.log')).write_text(run.stdout)
    p.write_text(original)
    # Failed assertions, not harness/import errors, are the evidence.
    if run.returncode==0 or 'AssertionError:' not in run.stdout: raise SystemExit('Mutation not proven: '+name)
    print(name, 'CAUGHT (assertion failure)', flush=True)
print('Copy:',copy)

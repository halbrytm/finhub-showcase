"""Mutate only a disposable copy outside the checkout; never implementation in this repo."""
from pathlib import Path
import json, os, shutil, subprocess, tempfile
root = Path(__file__).resolve().parents[2]
copy = Path(tempfile.mkdtemp(prefix='finhub-ac24a-mutations-', dir='/private/tmp'))
shutil.copytree(root / 'supabase/functions/_shared', copy / 'supabase/functions/_shared')
(copy / 'tests/pairs-ac24a').mkdir(parents=True)
shutil.copy2(root / 'tests/pairs-ac24a/planner.test.ts', copy / 'tests/pairs-ac24a/planner.test.ts')
for f in ['package.json', 'vitest.config.ts']:
    shutil.copy2(root / f, copy / f)
os.symlink(root / 'node_modules', copy / 'node_modules')
p = copy / 'supabase/functions/_shared/pairs/match.ts'
original = p.read_text()
start = original.index('  // AC24a: a unique named fit pairs before')
end = original.index('  const seen = new Set<Node>(removed);', start)
cases = [
    ('remove AC24a', original[:start] + '  const removed = new Set<Node>();\n' + original[end:], '11.09|09.10|Friday|symmetric'),
    ('require same day', original.replace('if (named.length === 1)', 'if (named.length === 1 && named[0].day === x.day)'), 'Friday'),
    ('accept multiple named fits', original.replace('if (named.length === 1)', 'if (named.length >= 1)'), 'two named DBITs'),
    ('allow outside totals', original.replace('!isOutsideTotalsCategory(row)', 'true'), 'excluded'),
    ('allow member-broken', original.replace('!row.brokenByMember', 'true'), 'excluded'),
    ('allow expired holds', original.replace('isPairableStatus(row) &&', '(row.status === "BOOK" || row.status === "HOLD") &&'), 'excluded'),
    ('remove number restriction', original.replace('if (aCp !== null && !aNamesB) return null;', '').replace('if (bCp !== null && !bNamesA) return null;', ''), 'excluded claimant'),
]
try:
    for label, source, select in cases:
        # The identical selected tests must pass on the original before a mutant is credited.
        p.write_text(original)
        cmd = [str(root / 'node_modules/.bin/vitest'), 'run', 'tests/pairs-ac24a/planner.test.ts', '-t', select, '--reporter=json']
        baseline = subprocess.run(cmd, cwd=copy, capture_output=True, text=True)
        p.write_text(source)
        mutant = subprocess.run(cmd, cwd=copy, capture_output=True, text=True)
        data = json.loads(mutant.stdout)
        caught = [a['fullName'] for r in data['testResults'] for a in r['assertionResults'] if a['status'] == 'failed']
        print(json.dumps({'mutation': label, 'baseline_exit': baseline.returncode, 'mutant_exit': mutant.returncode, 'caught_by': caught}))
        if baseline.returncode != 0 or mutant.returncode == 0 or not caught:
            raise RuntimeError('Invalid mutation evidence')
finally:
    shutil.rmtree(copy)

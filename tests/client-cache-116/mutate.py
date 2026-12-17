"""Run #116's four requested mutants on copies outside the repository. No stack."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
CASES = [
    ('remove-action-purge', 'src/app/(app)/transakcje/actions.ts',
     'if (outcome.ok) purgeClientCache();', 'if (outcome.ok) { /* mutation */ }', 'pickCategory'),
    ('refresh-alone', 'src/lib/cache/purge.ts',
     '  revalidatePath("/", "layout");', '  /* mutation: refresh only */', 'partial item success'),
    ('large-cache-threshold', 'src/components/navigation-provider.tsx',
     'const CACHED_BELOW_MS = 120;', 'const CACHED_BELOW_MS = 12000;', 'ready 500'),
    ('drop-staleTimes', 'next.config.ts',
     ', staleTimes: { dynamic: 300 }', '', 'runtime config'),
]
for name, filename, old, new, selector in CASES:
    with tempfile.TemporaryDirectory(prefix='finhub-116-') as tmp:
        copy = Path(tmp)
        shutil.copytree(ROOT / 'src', copy / 'src')
        shutil.copy2(ROOT / 'next.config.ts', copy / 'next.config.ts')
        target = copy / filename
        source = target.read_text()
        assert old in source, f'{name}: mutation target missing'
        target.write_text(source.replace(old, new, 1))
        env = dict(os.environ, FINHUB_116_ROOT=str(copy))
        result = subprocess.run([
            str(ROOT / 'node_modules/.bin/vitest'), 'run',
            'tests/client-cache-116/independent.test.ts', '-t', selector,
        ], cwd=ROOT, env=env, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        print(f'\n=== {name}; exit {result.returncode} ===\n{result.stdout}', flush=True)
        if result.returncode != 1 or 'AssertionError' not in result.stdout:
            raise SystemExit(f'{name}: NOT caught by an assertion')
print('\nAll four requested mutations were caught. Original tree unchanged.')

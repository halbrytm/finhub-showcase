"""Round-2 privacy regression mutations, on a narrow /private/tmp copy only.
Run: python3 tests/usage/mutate-round2.py. SDK and network remain mocked.
"""
import json
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
COPY = Path(tempfile.mkdtemp(prefix='finhub-120a-r2-mutations-', dir='/private/tmp'))
for relative in ['supabase/functions/_shared/usage', 'src/lib/usage']:
    shutil.copytree(ROOT / relative, COPY / relative)
for relative in ['package.json', 'vitest.config.ts', 'tests/usage/contract.ts',
                 'tests/usage/catalogue.test.ts', 'tests/usage/client.test.ts', 'tests/usage/scrub.test.ts']:
    target = COPY / relative
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(ROOT / relative, target)
(COPY / 'node_modules').symlink_to(ROOT / 'node_modules', target_is_directory=True)
config = COPY / 'vitest.config.ts'
config.write_text(config.read_text().replace('export default defineConfig({',
                                          'export default defineConfig({\n cacheDir: "./.vite-mutation-cache",'))

def run(label):
    result = subprocess.run([str(ROOT / 'node_modules/.bin/vitest'), 'run', 'tests/usage/', '--reporter=json'],
                            cwd=COPY, capture_output=True, text=True)
    (COPY / (label + '.json')).write_text(result.stdout)
    (COPY / (label + '.stderr.txt')).write_text(result.stderr)
    data = json.loads(result.stdout[result.stdout.index('{'):])
    failed = [test['fullName'] for file in data['testResults'] for test in file['assertionResults']
              if test['status'] == 'failed']
    print(f'{label}: exit={result.returncode}, passed={data["numPassedTests"]}, failed={data["numFailedTests"]}', flush=True)
    for name in failed:
        print('  ' + name, flush=True)
    return result.returncode, failed

baseline_code, baseline_failed = run('baseline')
assert baseline_code == 1 and len(baseline_failed) == 2
assert all('even without double slash:' in name for name in baseline_failed)
mutations = [
    ('active-after-raw-count', 'supabase/functions/_shared/usage/catalogue.ts', 'active_after: COUNT', 'active_after: INT'),
    ('filters-active-raw-count', 'supabase/functions/_shared/usage/catalogue.ts', 'filters_active: COUNT', 'filters_active: INT'),
    ('url-retains-origin', 'supabase/functions/_shared/usage/scrub.ts', 'return routeTemplate(url.pathname);',
     'const template = routeTemplate(url.pathname); return template === OTHER_ROUTE ? OTHER_ROUTE : `${url.origin}${template}`;'),
    ('url-path-not-templated', 'supabase/functions/_shared/usage/scrub.ts',
     'return routeTemplate(url.pathname);', 'return url.pathname;'),
    ('unnamed-reset-removed', 'src/lib/usage/client.ts',
     '    posthog.reset();\n    identified = null;', '    identified = null;'),
    ('reload-memory-assumed-anonymous', 'src/lib/usage/client.ts',
     'let identified: string | null | undefined = undefined;', 'let identified: string | null | undefined = null;'),
    ('queued-events-before-identity-reset', 'src/lib/usage/client.ts',
     '    identify(posthog, person);', ''),
]
for label, relative, old, new in mutations:
    target = COPY / relative
    original = target.read_text()
    assert original.count(old) == 1, label
    mutated = original.replace(old, new)
    if label == 'queued-events-before-identity-reset':
        mutated = mutated.replace('    library = posthog;', '    identify(posthog, person);\n    library = posthog;')
    try:
        target.write_text(mutated)
        code, failed = run(label)
        caught = set(failed) - set(baseline_failed)
        assert code != 0 and caught, 'Mutation survived: ' + label
        print(f'  Newly failing baseline-passing tests: {len(caught)}', flush=True)
    finally:
        target.write_text(original)
restored_code, restored_failed = run('restored')
assert restored_code == baseline_code and restored_failed == baseline_failed
print('All 7 mutants caught; implementation copy restored. Artifacts: ' + str(COPY))

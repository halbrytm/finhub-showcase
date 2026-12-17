"""Mutation checks on an allowlisted /tmp copy, never the implementation in the repository.
Run: python3 tests/usage/mutate.py. No database/network; posthog-js and fetch remain mocked.
"""
import json
import pathlib
import shutil
import subprocess
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
OUT = ROOT / 'tests/usage/mutations'
OUT.mkdir(exist_ok=True)
COPY = pathlib.Path(tempfile.mkdtemp(prefix='finhub-120a-mutations-', dir='/private/tmp'))
PATHS = ['supabase/functions/_shared/usage', 'src/lib/usage', 'src/lib/comments/read.ts', 'src/lib/supabase/server.ts', 'src/lib/supabase/proxy.ts', 'src/proxy.ts', 'src/app/ingest', 'tests/usage', 'vitest.config.ts', 'next.config.ts', 'package.json']
for relative in PATHS:
    src, dest = ROOT / relative, COPY / relative
    dest.parent.mkdir(parents=True, exist_ok=True)
    if src.is_dir():
        shutil.copytree(src, dest, ignore=shutil.ignore_patterns('mutations', '*output.txt', '*.md', '*.py', '__pycache__'))
    else:
        shutil.copy2(src, dest)
(COPY / 'node_modules').symlink_to(ROOT / 'node_modules', target_is_directory=True)
# Route coverage test inspects page filenames only: create empty files, never copy screen data.
for page in (ROOT / 'src/app/(app)').rglob('page.tsx'):
    dest = COPY / page.relative_to(ROOT)
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.touch()
CONFIG = COPY / 'vitest.config.ts'
CONFIG.write_text(CONFIG.read_text().replace('export default defineConfig({', 'export default defineConfig({\n  cacheDir: "./.vite-mutation-cache",'))

def run(label):
    result = subprocess.run([str(ROOT / 'node_modules/.bin/vitest'), 'run', 'tests/usage/', '--reporter=json'], cwd=COPY, text=True, capture_output=True)
    (OUT / f'{label}.json').write_text(result.stdout)
    (OUT / f'{label}.stderr.txt').write_text(result.stderr)
    data = json.loads(result.stdout[result.stdout.index('{'):])
    tests = {t['fullName']: t for f in data['testResults'] for t in f['assertionResults']}
    return result.returncode, tests

code, baseline = run('baseline')
passing = {name for name, test in baseline.items() if test['status'] == 'passed'}
killed = set()
rows = []
# Each entry is restored before the next mutation. These are deliberate broken behaviours,
# not attempted repairs of baseline failures.
mutations = [
 ('build-sha-not-shortened', 'next.config.ts', '.slice(0, 7)', '.slice(0, 8)'),
 ('catalogue-empty', 'supabase/functions/_shared/usage/catalogue.ts', 'app_opened: navigation({', 'not_approved: navigation({'),
 ('sanitize-drop-valid', 'supabase/functions/_shared/usage/sanitize.ts', '  const source =', '  return null;\n  const source ='),
 ('sanitize-accept-unknown', 'supabase/functions/_shared/usage/sanitize.ts', 'if (!isEventName(name)) return null;', 'if (!isEventName(name)) return {};'),
 ('sanitize-pass-all', 'supabase/functions/_shared/usage/sanitize.ts', '  const source =', '  return (props ?? {}) as UsagePayload;\n  const source ='),
 ('route-return-raw', 'supabase/functions/_shared/usage/routes.ts', '  if (typeof path !==', '  return path as RouteTemplate;\n  if (typeof path !=='),
 ('route-omit-home', 'supabase/functions/_shared/usage/routes.ts', '  "/", //', '  "/not-a-page", //'),
 ('count-off-by-one', 'supabase/functions/_shared/usage/buckets.ts', 'if (count <= 5)', 'if (count < 5)'),
 ('scroll-off-by-one', 'supabase/functions/_shared/usage/buckets.ts', 'if (px <= 200)', 'if (px < 200)'),
 ('search-off-by-one', 'supabase/functions/_shared/usage/buckets.ts', 'if (length <= 3)', 'if (length < 3)'),
 ('hours-off-by-one', 'supabase/functions/_shared/usage/buckets.ts', 'if (hours < 1)', 'if (hours <= 1)'),
 ('negative-hours-accepted', 'supabase/functions/_shared/usage/buckets.ts', '|| hours < 0', '|| hours < -100'),
 ('version-pass-all', 'supabase/functions/_shared/usage/sanitize.ts', 'return typeof raw ===', 'return raw as string;\n  return typeof raw ==='),
 ('scrub-disabled', 'supabase/functions/_shared/usage/scrub.ts', '  if (value.includes', '  return value;\n  if (value.includes'),
 ('scrub-allow-all-events', 'supabase/functions/_shared/usage/scrub.ts', 'if (!isEventName(captured.event) && captured.event !== IDENTIFY_EVENT) return null;', 'if (false) return null;'),
 ('autocapture-on', 'src/lib/usage/client.ts', 'autocapture: false', 'autocapture: true'),
 ('queue-51', 'src/lib/usage/client.ts', 'QUEUE_LIMIT = 50', 'QUEUE_LIMIT = 51'),
 ('identify-without-reset', 'src/lib/usage/client.ts', '  posthog.reset();', '  // deliberately omit reset'),
 ('track-without-sanitize', 'src/lib/usage/client.ts', 'sanitize(name, props);', 'props as UsagePayload;'),
 ('standalone-always-false', 'src/lib/usage/client.ts', '  if (typeof window ===', '  return false;\n  if (typeof window ==='),
 ('person-wrong-member', 'src/lib/usage/person.ts', '    return name || null;', '    return "Wrong Person";'),
 ('mount-starts-before-load', 'src/lib/usage/mount.tsx', '    if (document.readyState === "complete") schedule();', '    schedule();\n    if (document.readyState === "complete") schedule();'),
 ('mount-timeout-synchronous', 'src/lib/usage/mount.tsx', 'else timer = setTimeout(begin, 0);', 'else begin();'),
 ('relay-leak-headers', 'src/app/ingest/[...path]/route.ts', 'headers: pickHeaders(request.headers, FORWARDED_REQUEST_HEADERS)', 'headers: request.headers'),
 ('relay-wrong-host', 'supabase/functions/_shared/usage/relay.ts', '"https://eu-assets.i.posthog.com"', '"https://eu.i.posthog.com"'),
 ('relay-open-proxy', 'supabase/functions/_shared/usage/relay.ts', '  const target =', '  return rest.startsWith("//") ? `https:${rest}` : `https://evil.example.invalid${rest}`;\n  const target ='),
 ('relay-failure-200', 'src/app/ingest/[...path]/route.ts', 'return failed(502)', 'return failed(200)'),
 ('matcher-includes-ingest', 'src/proxy.ts', '|ingest(?:/|$)', ''),
 ('no-key-imports', 'src/lib/usage/client.ts', 'if (key === null) return Promise.resolve();', 'if (key === null) { await import("posthog-js"); return; }'),
]
# startUsage must be async only in the no-key-import mutation.
for label, relative, old, new in mutations:
    path = COPY / relative
    original = path.read_text()
    assert old in original, (label, old)
    mutated = original.replace(old, new, 1)
    if label == 'no-key-imports':
        mutated = mutated.replace('export function startUsage(', 'export async function startUsage(')
    path.write_text(mutated)
    try:
        code, results = run(label)
        caught = sorted(name for name in passing if name in results and results[name]['status'] == 'failed')
        killed.update(caught)
        rows.append({'mutation': label, 'file': relative, 'old': old, 'new': new, 'exit': code, 'caught_by': caught})
        print(f'{label}: exit={code}, caught by {len(caught)} baseline-passing tests', flush=True)
    finally:
        path.write_text(original)
summary = {'copy': str(COPY), 'baseline_passing': sorted(passing), 'baseline_failing': sorted(set(baseline) - passing), 'mutations': rows, 'not_killed': sorted(passing - killed)}
(OUT / 'summary.json').write_text(json.dumps(summary, indent=2))
print(f'Passing tests killed at least once: {len(killed)}/{len(passing)}')
print('Not killed:', sorted(passing - killed))

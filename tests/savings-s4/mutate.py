"""#163 verifier mutation evidence. Only mutates an existing COPY under /tmp; never the repository.
Usage: python3 tests/savings-s4/mutate.py /tmp/savings-s4-mutation pure|ui
Logs stay in /tmp/savings-s4-mutation-logs/. No production/network credentials are read.
"""
import os
import pathlib
import subprocess
import sys

root = pathlib.Path(sys.argv[1]).resolve()
assert str(root).startswith('/private/tmp/') or str(root).startswith('/tmp/')
assert root != pathlib.Path.cwd().resolve()
logs = pathlib.Path('/tmp/savings-s4-mutation-logs')
logs.mkdir(exist_ok=True)
shared = 'supabase/functions/_shared/savings/'
mutations = [
    ('AC12a', shared+'window.ts', 'at + delta', 'at', 'pans six back'),
    ('AC12b', shared+'screen.ts', 'isCurrentWindow(months, windowEnd) ? CHART_TITLE : windowRange(windowMonths(months, windowEnd))', 'CHART_TITLE', 'pans six back'),
    ('AC12c', shared+'screen.ts', 'return { bars, scale: scaleOf(bars, mode, plotHeight) };', 'return { bars, scale: scaleOf(savingsBars(view, mode, view.months), mode, plotHeight) };', 'ignores arbitrarily'),
    ('AC12d', shared+'window.ts', 'index, before: previous.slice(0, 4), after: month.slice(0, 4)', 'index, before: "1999", after: month.slice(0, 4)', 'marks only'),
    ('section7', 'src/lib/savings/data.ts', 'const months = savingsHistoryMonths(today, manualItems, withHistory);', 'const months = savingsMonths(today);', 'reads every uploaded account'),
    ('section8', shared+'window.ts', 'months.length > SAVINGS_MONTH_COUNT;', 'months.length >= SAVINGS_MONTH_COUNT;', 'months of history: twelve'),
    ('year-rule', shared+'screen.ts', 'month.slice(0, 4) === current.slice(0, 4) ? "" : ` ${month.slice(0, 4)}`', '""', 'names an older'),
    ('rolling-12', shared+'screen.ts', 'const at = months.indexOf(shown);', 'const at = months.length - 1;', 'twelve changes ENDING'),
    ('detail-history', shared+'screen.ts', '[...series.months].reverse()', '[...series.months].reverse().slice(0, 12)', 'detail rows cover'),
    ('usage-bucket', 'supabase/functions/_shared/usage/buckets.ts', 'return "12+";', 'return null;', 'usage bucket boundaries'),
    ('section8-window', shared+'series.ts', 'SAVINGS_MONTH_COUNT = 12;', 'SAVINGS_MONTH_COUNT = 11;', 'months of history: twelve'),
]
ui = [
    ('AC12d-layout', 'src/app/(app)/oszczednosci/chart.tsx', 'style={{ top: yearsTop, right:', 'style={{ top: 0, right:', 'S4 AC12d:'),
    ('AC13', 'src/app/(app)/oszczednosci/savings-screen.tsx', 'if (selected === month) {', 'if (selected === month) { setWindowEnd(null);', 'S4 AC12a/b/13'),
    ('AC17', 'src/app/(app)/oszczednosci/[id]/position-screen.tsx', 'href={`/oszczednosci${opened.query}`}', 'href={`/oszczednosci${savingsQuery(opened.mode, opened.selected)}`}', 'S4 AC17:'),
    ('AC22e', 'src/app/globals.css', '.savings-pan {\n  transition: transform 250ms ease-out;', '.savings-pan {\n  transition: transform 0ms ease-out;', 'S4 AC22e/AC23:'),
    ('AC23', 'src/app/globals.css', '  .savings-thumb,\n  .savings-pan {\n    transition-duration: 0s;', '  .savings-thumb {\n    transition-duration: 0s;', 'S4 AC22e/AC23:'),
]
if sys.argv[2] == 'ui':
    # The copy has no .env.local. Read public local-project settings without printing keys.
    status = subprocess.check_output(['npx','supabase','status','-o','env'], cwd=root, stderr=subprocess.DEVNULL, text=True)
    values = dict(line.split('=', 1) for line in status.splitlines() if '=' in line)
    os.environ['SUPABASE_URL'] = 'http://127.0.0.1:54321'
    os.environ['SUPABASE_PUBLISHABLE_KEY'] = values['PUBLISHABLE_KEY'].strip('"')
chosen = mutations if sys.argv[2] == 'pure' else ui
if len(sys.argv) > 3:
    chosen = [m for m in chosen if m[0] in sys.argv[3].split(',')]
for name, filename, old, new, selector in chosen:
    path = root / filename
    original = path.read_text()
    assert old in original, name
    try:
        path.write_text(original.replace(old, new, 1))
        command = ['npx','vitest','run', 'tests/savings-s1/loader.test.ts' if name == 'section7' else 'tests/savings-s4/history.test.ts', '-t',selector] if sys.argv[2] == 'pure' else ['npx','playwright','test','tests/e2e/savings.spec.ts','--grep',selector]
        with (logs/(name+'.log')).open('w') as output:
            result = subprocess.run(command, cwd=root, stdout=output, stderr=subprocess.STDOUT)
        caught = result.returncode != 0
        # Nonzero alone is NOT enough. Report a test failure, not a build/config/infrastructure error.
        text = (logs/(name+'.log')).read_text()
        assertion = 'AssertionError' in text or 'Error: expect(' in text
        print(f'{name}: exit={result.returncode}; assertion caught={caught and assertion}; log={logs/(name+".log")}', flush=True)
    finally:
        path.write_text(original)

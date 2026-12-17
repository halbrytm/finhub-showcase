#!/usr/bin/env python3
"""Iskra-4 verifier: mutate only a disposable source copy outside the repository. No DB/network."""
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

repo = Path(__file__).resolve().parents[2]
with tempfile.TemporaryDirectory(prefix="finhub-ing4-mutants-", dir="/private/tmp") as directory:
    root = Path(directory)
    (root / "supabase/functions").mkdir(parents=True)
    shutil.copytree(repo / "supabase/functions/_shared", root / "supabase/functions/_shared")
    (root / "tests/iskra-4").mkdir(parents=True)
    for name in ("gaps.test.ts", "notify.test.ts"):
        shutil.copy2(repo / "tests/iskra-4" / name, root / "tests/iskra-4" / name)
    for name in ("package.json", "vitest.config.ts"):
        shutil.copy2(repo / name, root / name)
    (root / "node_modules").symlink_to(repo / "node_modules", target_is_directory=True)
    command = ["node", str(repo / "node_modules/vitest/vitest.mjs"), "run", "tests/iskra-4"]
    def run():
        return subprocess.run(command, cwd=root, env={**os.environ, "NO_COLOR": "1"}, capture_output=True, text=True)
    baseline = run()
    print("BASELINE", baseline.returncode)
    print(baseline.stdout)
    if baseline.returncode:
        raise SystemExit(baseline.stderr)
    gaps = "supabase/functions/_shared/pairs/gaps.ts"
    checks = "supabase/functions/_shared/notify/checks.ts"
    lower = "day - windowDays >= dayNumber(other.coverage.from)"
    upper = "day + windowDays <= dayNumber(other.coverage.to)"
    mutants = [
        ("old day+window lower bound", gaps, lower, "day + windowDays >= dayNumber(other.coverage.from)"),
        ("ignore lower bound", gaps, lower, "true"),
        ("exclusive lower equality", gaps, lower, "day - windowDays > dayNumber(other.coverage.from)"),
        ("exclusive upper equality", gaps, upper, "day + windowDays < dayNumber(other.coverage.to)"),
        ("ignore upper bound", gaps, upper, "true"),
        ("either margin instead of both", gaps, lower + " && " + upper, lower + " || " + upper),
        ("outside-totals becomes gap", gaps, "if (isOutsideTotalsCategory(row)) continue;", "// missing exclusion"),
        ("paired rows become gaps", gaps, 'row.status !== "BOOK" || row.paired || row.brokenByMember', 'row.status !== "BOOK" || row.brokenByMember'),
        ("split rows become gaps", gaps, "input.rows.filter((row) => !isSplit(row))", "input.rows"),
        ("synced endpoint uses newest booked", gaps, "warsawDate(new Date(input.lastSuccessfulSyncAt))", "input.newestBookedDay"),
        ("uploaded endpoint uses sync", gaps, "? input.newestBookedDay", '? input.lastSuccessfulSyncAt?.slice(0, 10) ?? null'),
        ("sync day uses UTC", gaps, "warsawDate(new Date(input.lastSuccessfulSyncAt))", 'input.lastSuccessfulSyncAt.slice(0, 10)'),
        ("notify ignores gaps", checks, "gapCount: monthRows.filter((row) => gapIds.has(row.id)).length", "gapCount: 0"),
    ]
    survived = 0
    for name, filename, old, new in mutants:
        path = root / filename
        source = path.read_text()
        if source.count(old) != 1:
            raise SystemExit(f"{name}: anchor count {source.count(old)}, expected 1")
        path.write_text(source.replace(old, new))
        result = run()
        path.write_text(source)
        output = result.stdout + result.stderr
        summary = re.search(r"Tests\s+[^\n]+", output)
        first = re.search(r"FAIL\s+[^\n]+", output)
        if result.returncode == 0:
            survived += 1
            print(name + ": SURVIVED")
        elif "AssertionError" not in output:
            raise SystemExit(f"{name}: non-assertion failure, not a kill\n{output}")
        else:
            print(f"{name}: CAUGHT (exit {result.returncode}); {summary.group(0) if summary else ''}")
            print("  " + (first.group(0) if first else output[-1000:]))
    print(f"SURVIVED: {survived}/{len(mutants)}")
    raise SystemExit(1 if survived else 0)

"""#145 round 2 mutation evidence: each mutation breaks one round-2 fix on a disposable copy of the
source outside the repository and runs the pure round-2 tests that should notice. No database I/O.
Run: python3 tests/outside-totals-145/round2-mutations.py"""
import json
from pathlib import Path
import shutil
import subprocess
import tempfile

root = Path(__file__).resolve().parents[2]
# (name, file, anchor, replacement, -t pattern of the tests expected to catch it)
mutations = [
    ("split-part-inherits-remainder-flag", "supabase/functions/_shared/transactions/split.ts",
     "...(partOutside || row.categoryOutsideTotals !== undefined ? { categoryOutsideTotals: partOutside } : {}),", "",
     "month totals, day header"),
    ("loader-drops-part-flag", "src/lib/transakcje/data.ts",
     "...(categoryFlags.get(part.category_id)?.outsideTotals === true ? { categoryOutsideTotals: true } : {}),", "",
     "month totals, day header"),
    ("day-header-whole-rows", "src/lib/transakcje/view.ts",
     "return dayNetView(dayNet(expandSplits(rows), BASE_CURRENCY));", "return dayNetView(dayNet(rows, BASE_CURRENCY));",
     "month totals, day header"),
    ("day-nets-whole-rows", "src/lib/transakcje/view.ts",
     "for (const [date, rows] of byDate) nets[date] = dayNetView(dayNet(expandSplits(rows), BASE_CURRENCY));",
     "for (const [date, rows] of byDate) nets[date] = dayNetView(dayNet(rows, BASE_CURRENCY));",
     "month totals, day header"),
    ("search-sum-whole-rows", "src/lib/transakcje/view.ts",
     "const { net } = sumOfResult(expandSplits(rows), BASE_CURRENCY);", "const { net } = sumOfResult(rows, BASE_CURRENCY);",
     "month totals, day header"),
    ("search-count-of-parts", "src/lib/transakcje/view.ts",
     "const count = rows.length;", "const count = expandSplits(rows).length;",
     "unchanged meaning"),
    ("marker-ignores-parts", "src/lib/transakcje/view.ts",
     "return (row.extraParts ?? []).every((part) => part.categoryOutsideTotals === true);", "return true;",
     "drawn whole: no marker"),
    ("marker-not-rendered", "src/app/(app)/transakcje/transaction-row.tsx",
     "{shown.outsideTotals === true && (", "{false && (",
     "W2 round 2"),
    ("planner-accepts-withdrawal", "supabase/functions/_shared/pairs/match.ts",
     "    !isOutsideTotalsCategory(row) &&\n", "",
     "W6 round 2"),
    ("link-candidate-other-side", "supabase/functions/_shared/pairs/candidates.ts",
     "if (!isPairableStatus(o) || o.paired || isOutsideTotalsCategory(o)) return false;",
     "if (!isPairableStatus(o) || o.paired) return false;",
     "Połącz"),
    ("gap-accepts-withdrawal", "supabase/functions/_shared/pairs/gaps.ts",
     "if (isOutsideTotalsCategory(row)) continue;", "",
     "W7 round 2"),
    ("toCandidates-ignores-set", "supabase/functions/_shared/pairs/run.ts",
     "categoryOutsideTotals: row.category_id !== null && outsideTotalsCategoryIds.has(row.category_id),",
     "categoryOutsideTotals: false,",
     "W6 round 2|W7 round 2"),
]
# Tests that pass on the unchanged copy (the two-category-filter tests fail on HEAD and are excluded).
BASELINE = "month totals, day header|unchanged meaning|drawn whole: no marker|W2 round 2|W6 round 2|W7 round 2|Połącz"

with tempfile.TemporaryDirectory(prefix="finhub-145-r2-mutations-") as directory:
    copy = Path(directory)
    for path in ["src", "supabase/functions/_shared"]:
        shutil.copytree(root / path, copy / path)
    (copy / "tests/outside-totals-145").mkdir(parents=True)
    shutil.copy2(root / "tests/outside-totals-145/round2.test.ts", copy / "tests/outside-totals-145/round2.test.ts")
    shutil.copy2(root / "tsconfig.json", copy / "tsconfig.json")
    (copy / "node_modules").symlink_to(root / "node_modules", target_is_directory=True)
    config = {"resolve": {"alias": {"@shared": str(copy / "supabase/functions/_shared"), "@": str(copy / "src")}},
              "test": {"include": ["tests/outside-totals-145/round2.test.ts"], "environment": "node", "fileParallelism": False}}
    (copy / "vitest.config.mjs").write_text("export default " + json.dumps(config))

    def run(pattern):
        return subprocess.run([str(root / "node_modules/.bin/vitest"), "run", "--config", str(copy / "vitest.config.mjs"),
                               "--root", str(copy), "-t", pattern], cwd=copy,
                              text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=120)

    baseline = run(BASELINE)
    tail = [line for line in baseline.stdout.splitlines() if "Tests" in line or "Test Files" in line]
    print("BASELINE (unchanged copy): " + " / ".join(t.strip() for t in tail), flush=True)
    if baseline.returncode:
        print(baseline.stdout)
        raise SystemExit("The unchanged copy did not pass the selected tests")
    caught = 0
    for name, filename, before, after, pattern in mutations:
        target = copy / filename
        original = target.read_text()
        if original.count(before) != 1:
            raise SystemExit("Mutation anchor must be unique: " + name)
        try:
            target.write_text(original.replace(before, after))
            result = run(pattern)
        finally:
            target.write_text(original)
        detected = result.returncode != 0 and "AssertionError" in result.stdout
        caught += int(detected)
        failed = [line.strip() for line in result.stdout.splitlines() if line.strip().startswith("×")]
        print(f"{name}: {'CAUGHT' if detected else 'SURVIVED/ERROR'}" + (f" by {failed[0]}" if failed else ""), flush=True)
        if not detected:
            print(result.stdout[-3000:], flush=True)
    print(f"Mutations caught: {caught}/{len(mutations)}", flush=True)
    if caught != len(mutations):
        raise SystemExit(1)

"""Mutation evidence on disposable source copies outside the repository; no database I/O."""
import json
from pathlib import Path
import shutil
import subprocess
import tempfile

root = Path(__file__).resolve().parents[2]
mutations = [
    ("ignore-category-in-net", "supabase/functions/_shared/month/net.ts",
     " || row.categoryOutsideTotals === true", "", "W1/W3: debit"),
    ("drop-category-flag-in-loader", "src/lib/transakcje/data.ts",
     "outsideTotals: category.countsInTotals === false", "outsideTotals: false", "W1 loader mapping"),
    ("drop-category-flag-in-month-view", "src/lib/miesiac/view.ts",
     "categoryOutsideTotals: row.categoryOutsideTotals,", "", "W4: past month"),
]
with tempfile.TemporaryDirectory(prefix="finhub-145-mutations-") as directory:
    copy = Path(directory)
    for path in ["src", "supabase/functions/_shared"]:
        shutil.copytree(root / path, copy / path)
    (copy / "tests/outside-totals-145").mkdir(parents=True)
    shutil.copy2(root / "tests/outside-totals-145/acceptance.test.ts", copy / "tests/outside-totals-145/acceptance.test.ts")
    shutil.copy2(root / "tsconfig.json", copy / "tsconfig.json")
    (copy / "node_modules").symlink_to(root / "node_modules", target_is_directory=True)
    config = {"resolve": {"alias": {"@shared": str(copy / "supabase/functions/_shared"), "@": str(copy / "src")}},
              "test": {"include": ["tests/outside-totals-145/acceptance.test.ts"], "environment": "node", "fileParallelism": False}}
    (copy / "vitest.config.mjs").write_text("export default " + json.dumps(config))

    def run(pattern):
        return subprocess.run([str(root / "node_modules/.bin/vitest"), "run", "--config", str(copy / "vitest.config.mjs"),
                               "--root", str(copy), "--reporter=verbose", "-t", pattern], cwd=copy,
                              text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=60)

    baseline = run("W1/W3: debit|W1 loader mapping|W4: past month")
    print("EXTERNAL COPY BASELINE\n" + baseline.stdout, flush=True)
    if baseline.returncode:
        raise SystemExit("The unchanged copy did not pass the selected positive tests")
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
        detected = result.returncode != 0 and "AssertionError:" in result.stdout
        caught += int(detected)
        print(name + ": " + ("CAUGHT" if detected else "SURVIVED/ERROR"), flush=True)
        print(result.stdout, flush=True)
    print(f"Mutations caught: {caught}/{len(mutations)}", flush=True)
    if caught != len(mutations):
        raise SystemExit(1)

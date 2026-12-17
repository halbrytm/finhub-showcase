"""Mutation check on an isolated /tmp copy; never changes repository implementation or database."""
from pathlib import Path
import shutil
import subprocess
import tempfile

root = Path(__file__).resolve().parents[2]
copy = Path(tempfile.mkdtemp(prefix="finhub-se3-mutations-"))
shutil.copytree(root / "supabase/functions/_shared", copy / "supabase/functions/_shared")
(copy / "supabase/functions/sync").mkdir()
shutil.copy(root / "supabase/functions/sync/index.ts", copy / "supabase/functions/sync/index.ts")
for name in ["package.json", "vitest.config.ts"]:
    shutil.copy(root / name, copy / name)
(copy / "node_modules").symlink_to(root / "node_modules", target_is_directory=True)
for name in ["decide.test.ts", "delivery.test.ts", "wrapper.test.ts"]:
    dest = copy / "tests/sync-errors-SE3" / name
    dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy(root / "tests/sync-errors-SE3" / name, dest)
(copy / "tests/push-p1").mkdir(parents=True)
shutil.copy(root / "tests/push-p1/decrypt.ts", copy / "tests/push-p1/decrypt.ts")

S = "supabase/functions/_shared/"
mutations = [
    ("key-ignores-run", S+"notify/syncFailure.ts", 'return `${runId}:${connectionId}`;', 'return connectionId;'),
    ("ignore-member-switch", S+"notify/syncFailure.ts", 'input.members.filter((member) => isKindOn(member.settings, "broken"))', 'input.members'),
    ("push-unworked-run", S+"notify/syncFailure.ts", 'if (newestWorkedRun(input.runs, connection, accounts)?.id !== input.runId) continue;', ''),
    ("allow-stale-beside-banner", S+"notify/decide.ts", 'if (bannered.has(bank.connectionId)) continue;', ''),
    ("include-next-attempt", S+"notify/syncFailure.ts", 'banner.streak, null, banner.whatToDo', 'banner.streak, "jutro o 7:00", banner.whatToDo'),
    ("ignore-once-claim", S+"notify/deliver.ts", 'if (!(await ports.claimOccurrence(notification))) {', 'if (false) {'),
    ("ignore-preconnection-failure", S+"health/syncRunParts.ts", 'run.connectionOutcomes.length === 0 &&', 'false &&'),
    ("omit-catch-push", "supabase/functions/sync/index.ts", 'if (recordedRunId !== null) await sendFailurePushes(recordedRunId);', ''),
    ("ignore-time-guard", "supabase/functions/sync/index.ts", 'if (!postRunStepMayStartNow("sync_failure_notifications")) return;', ''),
    ("ignore-step-once", "supabase/functions/sync/index.ts", "if (failurePushesTried) return;", ""),
    ("omit-failure-step", "supabase/functions/sync/index.ts", 'await sendFailurePushes(result.runId);', ''),
]
cmd = [str(root / "node_modules/.bin/vitest"), "run", "sync-errors-SE3"]
baseline = subprocess.run(cmd, cwd=copy, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
(copy / "baseline.log").write_text(baseline.stdout)
print(f"isolated baseline: exit {baseline.returncode}", flush=True)
if baseline.returncode:
    print(baseline.stdout)
    raise SystemExit(1)
survived = []
for label, path, old, new in mutations:
    target = copy / path
    pristine = target.read_text()
    if pristine.count(old) != 1:
        raise RuntimeError(f"{label}: mutation target count {pristine.count(old)}")
    try:
        target.write_text(pristine.replace(old, new))
        result = subprocess.run(cmd, cwd=copy, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        (copy / f"{label}.log").write_text(result.stdout)
        failures = [line.strip() for line in result.stdout.splitlines() if "FAIL " in line or "Tests " in line]
        caught = result.returncode != 0 and any("FAIL " in line for line in failures)
        print(f"{label}: {'CAUGHT' if caught else 'SURVIVED'} (exit {result.returncode})", flush=True)
        print("\n".join(failures), flush=True)
        if not caught:
            survived.append(label)
    finally:
        target.write_text(pristine)
print(f"Mutations caught: {len(mutations)-len(survived)}/{len(mutations)}; survived: {survived}", flush=True)
print(f"Full mutation outputs: {copy}", flush=True)
raise SystemExit(bool(survived))

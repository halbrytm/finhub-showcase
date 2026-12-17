#!/bin/bash
# #150 P4 verifier: source mutants on a temporary copy of _shared and these tests (never the repo).
# Unit tests only (decide.test.ts, checks.test.ts); the database mutants are in the verdict.
#
# NOT RUN BY THE VERIFIER: the session refused to execute scripts. The mutants that were actually
# run (by hand, on scratch copies) and their results are in the verdict. Running this is /cto's
# choice; until then it is a plan, not evidence.
set -eu
repo="$(cd "$(dirname "$0")/../.." && pwd)"
root="$(mktemp -d /private/tmp/finhub-p4-mutants.XXXXXX)"
trap 'rm -rf "$root"' EXIT
mkdir -p "$root/tests/push-p1" "$root/tests/rls" "$root/supabase/functions"
cp -R "$repo/tests/push-p4" "$root/tests/"
cp "$repo/tests/push-p1/decrypt.ts" "$root/tests/push-p1/"
cp "$repo/tests/rls/support.ts" "$root/tests/rls/"
cp -R "$repo/supabase/functions/_shared" "$root/supabase/functions/"
cp "$repo/package.json" "$repo/vitest.config.ts" "$root/"
ln -s "$repo/node_modules" "$root/node_modules"
cd "$root"
tests="tests/push-p4/decide.test.ts tests/push-p4/checks.test.ts"
node "$repo/node_modules/vitest/vitest.mjs" run $tests > "$root/baseline.log" 2>&1
echo "baseline: exit 0"
survived=0
S=supabase/functions/_shared
mutate() {
  local name="$1" source="$2" old="$3" new="$4"
  if ! grep -qF -- "$old" "$source"; then echo "$name: PATTERN NOT FOUND"; survived=$((survived+1)); return; fi
  cp "$source" "$root/orig"
  OLD="$old" NEW="$new" perl -0pi -e 's/\Q$ENV{OLD}\E/$ENV{NEW}/' "$source"
  set +e
  node "$repo/node_modules/vitest/vitest.mjs" run $tests > "$root/m.log" 2>&1
  local code=$?
  set -e
  cp "$root/orig" "$source"
  if [ "$code" -eq 0 ]; then echo "$name: SURVIVED"; survived=$((survived+1));
  else echo "$name: caught — $(grep -E '^ +Tests ' "$root/m.log" | tr -s ' ') — first: $(grep -m1 -E '^ +×' "$root/m.log" | sed 's/^ *//')"; fi
}
d=$S/notify/deliver.ts; c=$S/notify/checks.ts; k=$S/notify/decide.ts; l=$S/month/checklist.ts
mutate ignore-once-guard "$d" 'if (!(await ports.claimOccurrence(notification)))' 'if (!((await ports.claimOccurrence(notification)) || true))'
mutate no-switch-reread-before-send "$d" '// Read again just before the send: the switch (AC21) and the row (AC5a).
        if (!(await ports.notificationsEnabled()))' '// mutated
        if (false)'
mutate no-row-reread-before-send "$d" 'if (!(await ports.subscriptionExists(subscription.id))) continue;' '// no re-read'
mutate no-delete-on-gone "$d" 'if (shouldDeleteSubscription(outcome))' 'if (false)'
mutate delete-on-any-failure "$d" 'if (shouldDeleteSubscription(outcome))' 'if (outcome !== "sent")'
mutate ttl-4-weeks "$d" 'SEND_TTL_SECONDS = 86_400' 'SEND_TTL_SECONDS = 2_419_200'
mutate no-allowlist "$d" 'if (!isAllowedPushEndpoint(subscription.endpoint, config.extraOrigins))' 'if (false)'
mutate switch-not-first "$c" 'if (!(await ports.notificationsEnabled())) {
      ports.log("notify-checks: switched off");' 'if (false) {
      ports.log("notify-checks: switched off");'
mutate evening-always "$c" 'request.evening ? readEveningInputs(ports, now) : Promise.resolve(null)' 'readEveningInputs(ports, now)'
mutate throws-on-read-failure "$c" 'ports.log("notify-checks: read failed");' 'throw new Error("read");'
mutate uncategorised-not-wired "$c" 'uncategorisedCount: countUncategorisedRows(monthRows)' 'uncategorisedCount: 0'
mutate pending-not-wired "$c" 'pendingHoldCount: monthRows.filter((row) => row.pending).length' 'pendingHoldCount: 0'
mutate parse-truthy-evening "$c" 'if (typeof evening !== "boolean") return { ok: false };' 'if (typeof evening !== "boolean") return { ok: true, evening: Boolean(evening) };'
mutate daily-from-19 "$k" 'DAILY_FROM_HOUR = 20' 'DAILY_FROM_HOUR = 19'
mutate daily-from-21 "$k" 'DAILY_FROM_HOUR = 20' 'DAILY_FROM_HOUR = 21'
mutate daily-utc-day "$k" 'const day = warsawDate(new Date(insertedMs));' 'const day = new Date(insertedMs).toISOString().slice(0, 10);'
mutate daily-ignores-mode "$k" 'newRowsPath(uncategorisedCount(rows)),
    "daily",' 'newRowsPath(uncategorisedCount(rows)),'
mutate daily-ignores-takeovers "$k" 'const rows = newRowsOf(inWindow, input.takeOvers);' 'const rows = inWindow;'
mutate renewal-notified "$k" 'if (lastSync === null) continue;
    const key = `${bank.connectionId}:${instantKey(lastSync, "last_successful_sync_at")}`;' 'const key = `${bank.connectionId}:${lastSync}`;'
mutate renewal-notified-2 "$k" 'if (!bank.stale || bank.ageMs === null) continue;' 'if (!bank.stale) continue;'
mutate stale-key-without-sync-time "$k" 'const key = `${bank.connectionId}:${instantKey(lastSync, "last_successful_sync_at")}`;' 'const key = bank.connectionId;'
mutate stale-key-raw-text "$k" 'const key = `${bank.connectionId}:${instantKey(lastSync, "last_successful_sync_at")}`;' 'const key = `${bank.connectionId}:${lastSync}`;'
mutate backup-at-8-days "$k" 'if (days > BACKUP_AMBER_AFTER_DAYS)' 'if (days >= BACKUP_AMBER_AFTER_DAYS)'
mutate backup-oldest-not-newest "$k" 'toMillis(backup.ranAt, "ran_at") > toMillis(newestBackup.ranAt, "ran_at")' 'toMillis(backup.ranAt, "ran_at") < toMillis(newestBackup.ranAt, "ran_at")'
mutate deadline-key-without-level "$k" 'const key = `${bank.connectionId}:${bank.consentLevel}`;' 'const key = bank.connectionId;'
mutate month-ready-ignores-checklist "$k" 'if (!monthChecklist({ ...checklist, month }).every((item) => item.complete)) return [];' '// ignored'
mutate month-ready-two-items-only "$k" 'if (!monthChecklist({ ...checklist, month }).every((item) => item.complete)) return [];' 'if (!monthChecklist({ ...checklist, month }).slice(0, 2).every((item) => item.complete)) return [];'
mutate month-ready-ignores-closed "$k" 'monthKind({ month, now: input.now, closed })' 'monthKind({ month, now: input.now, closed: false })'
mutate payload-without-kind "$k" 'const payload = notificationPayload(body, path, kind);' 'const payload = notificationPayload(body, path);'
mutate checklist-drops-uploads "$l" '...input.uploadedAccounts.map(' '...[].map('
mutate checklist-gaps-always-ok "$l" '{ key: "gaps", complete: gaps === 0, count: gaps }' '{ key: "gaps", complete: true, count: gaps }'
mutate checklist-pending-always-ok "$l" '{ key: "pending-holds", complete: pending === 0, count: pending }' '{ key: "pending-holds", complete: true, count: pending }'
mutate kind-switch-ignored "$S/notify/settings.ts" 'return settings.enabled[kind];' 'return true;'
echo "survived: $survived"

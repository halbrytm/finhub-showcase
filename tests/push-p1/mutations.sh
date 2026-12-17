#!/bin/bash
# Run only against throwaway source copies. DB mutants are transaction-local DDL, always rolled
# back by the existing test helper. Run separately from npm test (one shared local database).
set -eu
repo="$(cd "$(dirname "$0")/../.." && pwd)"
root="$(mktemp -d /private/tmp/finhub-push-mutants.XXXXXX)"
trap 'rm -rf "$root"' EXIT
mkdir -p "$root/tests/rls" "$root/supabase/functions" "$root/scripts"
cp -R "$repo/tests/push-p1" "$root/tests/"
cp "$repo/tests/rls/support.ts" "$root/tests/rls/"
cp -R "$repo/supabase/functions/_shared" "$root/supabase/functions/"
cp -R "$repo/scripts/notify-test" "$repo/scripts/vapid-keys" "$root/scripts/"
cp "$repo/package.json" "$repo/vitest.config.ts" "$root/"
ln -s "$repo/node_modules" "$root/node_modules"
cd "$root"
run() {
  local name="$1" file="$2" filter="$3"
  set +e
  node "$repo/node_modules/vitest/vitest.mjs" run "$file" -t "$filter" > "/private/tmp/push-mutant-$name.log" 2>&1
  local code=$?
  set -e
  echo "$name: exit $code"
  grep -E ' (FAIL |Test Files |     Tests )|AssertionError:|Error: invalid final delimiter' "/private/tmp/push-mutant-$name.log" || true
  if [ "$code" -ne 1 ]; then echo 'ERROR: mutant survived or runner failed'; exit 1; fi
}
# Positive control: every target must first pass unmutated. The two known AC5a/AC21 reds are not
# selected; a mutant must introduce a new red, not inherit a pre-existing failure.
node "$repo/node_modules/vitest/vitest.mjs" run tests/push-p1/crypto.test.ts > /private/tmp/push-mutant-baseline.log 2>&1
node "$repo/node_modules/vitest/vitest.mjs" run tests/push-p1/scripts.test.ts -t 'key generation|AC6 / AC5a' >> /private/tmp/push-mutant-baseline.log 2>&1
node "$repo/node_modules/vitest/vitest.mjs" run tests/push-p1/database.test.ts -t 'AC7 push_subscriptions × memberA × select|§6 once guard' >> /private/tmp/push-mutant-baseline.log 2>&1
echo 'Unmutated targets: exit 0'
python3 - <<'PY'
p='supabase/functions/_shared/notify/webpush.ts'
s=open(p).read(); assert 'new Uint8Array([2])' in s
open(p,'w').write(s.replace('new Uint8Array([2])','new Uint8Array([1])'))
PY
run delimiter tests/push-p1/crypto.test.ts 'independently decrypts'
cp "$repo/supabase/functions/_shared/notify/webpush.ts" supabase/functions/_shared/notify/webpush.ts
python3 - <<'PY'
p='supabase/functions/_shared/notify/webpush.ts';s=open(p).read()
assert 'crypto.getRandomValues(new Uint8Array(16))' in s
open(p,'w').write(s.replace('crypto.getRandomValues(new Uint8Array(16))','new Uint8Array(16)'))
PY
run fixed-salt tests/push-p1/crypto.test.ts 'fresh salt'
cp "$repo/supabase/functions/_shared/notify/webpush.ts" supabase/functions/_shared/notify/webpush.ts
python3 - <<'PY'
p='supabase/functions/_shared/notify/webpush.ts';s=open(p).read();assert 'parseEndpoint(endpoint).origin' in s
open(p,'w').write(s.replace('parseEndpoint(endpoint).origin','parseEndpoint(endpoint).href'))
PY
run jwt-aud tests/push-p1/crypto.test.ts 'RFC 8292'
cp "$repo/supabase/functions/_shared/notify/webpush.ts" supabase/functions/_shared/notify/webpush.ts
python3 - <<'PY'
p='supabase/functions/_shared/notify/outcome.ts';s=open(p).read();assert 'status === 404 || status === 410' in s
open(p,'w').write(s.replace('status === 404 || status === 410','status === 410'))
PY
run gone-404 tests/push-p1/scripts.test.ts 'AC6 / AC5a'
cp "$repo/supabase/functions/_shared/notify/outcome.ts" supabase/functions/_shared/notify/outcome.ts
python3 - <<'PY'
p='scripts/vapid-keys/index.ts';s=open(p).read();assert '0o600' in s
open(p,'w').write(s.replace('0o600','0o644'))
PY
run key-mode tests/push-p1/scripts.test.ts 'key generation'
cp "$repo/scripts/vapid-keys/index.ts" scripts/vapid-keys/index.ts
# Database mutant: loosen the SELECT policy in this transaction only. Every fixture and DDL
# change rolls back even when the test assertion throws.
python3 - <<'PY'
p='tests/rls/support.ts';s=open(p).read();needle='captured = { value: await body(tx) };';assert needle in s
s=s.replace(needle,'''await tx.unsafe("alter policy push_subscriptions_select_own on public.push_subscriptions using (public.is_household_member())");
      ''' + needle)
open(p,'w').write(s)
PY
run cross-member tests/push-p1/database.test.ts 'AC7 push_subscriptions × memberA × select'
cp "$repo/tests/rls/support.ts" tests/rls/support.ts
python3 - <<'PY'
p='tests/rls/support.ts';s=open(p).read();needle='captured = { value: await body(tx) };';assert needle in s
s=s.replace(needle,'''await tx.unsafe("alter table public.notification_sent drop constraint notification_sent_once");
      ''' + needle)
open(p,'w').write(s)
PY
run once tests/push-p1/database.test.ts '§6 once guard'
echo 'All 7 mutants caught; source copy removed on exit; DB mutations rolled back.'

#!/bin/bash
# Only temporary source copies; database fixtures use the original suite's explicit cleanup.
set -eu
repo="$(cd "$(dirname "$0")/../.." && pwd)"
root="$(mktemp -d /private/tmp/finhub-push-r2-mutants.XXXXXX)"
trap 'rm -rf "$root"' EXIT
mkdir -p "$root/tests/rls" "$root/supabase/functions" "$root/scripts"
cp -R "$repo/tests/push-p1" "$root/tests/"
cp "$repo/tests/rls/support.ts" "$root/tests/rls/"
cp -R "$repo/supabase/functions/_shared" "$root/supabase/functions/"
cp -R "$repo/scripts/notify-test" "$repo/scripts/vapid-keys" "$root/scripts/"
cp "$repo/package.json" "$repo/vitest.config.ts" "$root/"
ln -s "$repo/node_modules" "$root/node_modules"
cd "$root"
node "$repo/node_modules/vitest/vitest.mjs" run tests/push-p1 -t '^(?!.*whitespace)' > /private/tmp/push-r2-mutant-baseline.log 2>&1
echo 'Unmutated targets (known whitespace reds excluded): exit 0'
mutate() {
  local name="$1" source="$2" old="$3" new="$4" test="$5" filter="$6"
  python3 - "$source" "$old" "$new" <<'PY'
import sys
p,old,new=sys.argv[1:]
s=open(p).read(); assert old in s, (p,old)
open(p,'w').write(s.replace(old,new,1))
PY
  set +e
  node "$repo/node_modules/vitest/vitest.mjs" run "$test" -t "$filter" > "/private/tmp/push-r2-mutant-$name.log" 2>&1
  local code=$?
  set -e
  echo "$name: exit $code"
  grep -E ' (FAIL |Test Files |     Tests )|AssertionError:' "/private/tmp/push-r2-mutant-$name.log" || true
  cp "$repo/$source" "$source"
  if [ "$code" -ne 1 ] || ! grep -q 'AssertionError:' "/private/tmp/push-r2-mutant-$name.log"; then
    echo 'ERROR: mutant survived or failed without an assertion'; exit 1
  fi
}
cli=scripts/notify-test/index.ts
hosts=supabase/functions/_shared/notify/hosts.ts
mutate stale-switch "$cli" 'if (state?.enabled !== true && !args.forceTest)' 'if (false && !args.forceTest)' tests/push-p1/scripts.test.ts 'AC21: switching off'
mutate stale-subscription "$cli" 'if (state?.present !== true) break;' 'if (false) break;' tests/push-p1/scripts.test.ts 'AC5a: deletion confirmed'
mutate skip-allowlist "$cli" 'if (!isAllowedPushEndpoint(subscription.endpoint, allowedExtra))' 'if (false)' tests/push-p1/scripts.test.ts 'unlisted loopback'
mutate allow-http "$hosts" 'url.protocol === "https:" && url.port' 'true && url.port' tests/push-p1/hosts.test.ts 'non-service/malformed'
mutate allow-port "$hosts" 'url.port === "" && isListedHost' 'true && isListedHost' tests/push-p1/hosts.test.ts 'non-service/malformed'
mutate allow-credentials "$hosts" 'if (url.username !== "" || url.password !== "") return false;' '// no credential check' tests/push-p1/hosts.test.ts 'non-service/malformed|cannot widen'
mutate allow-apex "$hosts" 'if (!hostname.endsWith(suffix)) return false;' 'if (hostname === "push.apple.com") return true; if (!hostname.endsWith(suffix)) return false;' tests/push-p1/hosts.test.ts 'non-service/malformed'
mutate widen-extra-port "$hosts" 'parseOrigin(entry) === url.origin' 'new URL(entry).hostname === url.hostname' tests/push-p1/hosts.test.ts 'cannot widen'
mutate env-after-db "$cli" 'const allowedExtra = extraOrigins();' 'const allowedExtra: string[] = [];' tests/push-p1/hosts-cli.test.ts 'malformed extras'
echo 'All 9 round-2 mutants caught; temporary source copy removed on exit.'

#!/usr/bin/env bash
# `npm run ship-check [-- <commit>]` (#217, owner 2026-10-30): the whole suite — every unit test and every
# Playwright run (the main one, the standard's demo pages, analytics), each on a freshly reset local database — on
# exactly one commit, then a stamp for it that the pre-push hook (scripts/git-hooks/pre-push) requires before
# anything reaches main. Without a commit it checks HEAD; with one (a prefix you mean to push) it checks that commit out detached and returns afterwards.
# The rule it enforces was in /cto's instructions and was broken twice on 2026-10-30; a mechanism, not a sentence.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

dirty=$(git status --porcelain -- . ':(exclude).ai')
if [ -n "$dirty" ]; then
  printf 'ship-check: drzewo ma zmiany poza .ai/ — najpierw commit albo stash:\n%s\n' "$dirty" >&2
  exit 1
fi

sha=$(git rev-parse --verify "${1:-HEAD}^{commit}")
if [ "$sha" != "$(git rev-parse HEAD)" ]; then
  back=$(git symbolic-ref -q --short HEAD || git rev-parse HEAD)
  git checkout -q --detach "$sha"
  trap 'git checkout -q "$back"' EXIT
fi

# The suite reads the files on disk, and the stamp vouches for $sha. A change made while it runs (an agent, an editor, a
# checkout, a commit) would be tested in part and stamped as that commit, so the tree is checked again after every stage
# and the stamp is withheld if anything outside .ai/ moved (2026-11-20). An edit made and undone inside one stage, or in an ignored file, is not seen.
unchanged() {
  local now
  now=$(git status --porcelain -- . ':(exclude).ai')
  # A commit on top is fine while it touches only .ai/ (/pm-cpo's notes): what is on disk outside .ai/ is still $sha.
  if [ -n "$now" ] || ! git diff --quiet "$sha" HEAD -- . ':(exclude).ai'; then
    printf 'ship-check: drzewo zmieniło się w trakcie przebiegu (po etapie: %s) — bez stempla; uruchom ponownie na niezmienionym drzewie:\n%s\n' "$1" "$now" >&2
    exit 1
  fi
}

printf 'ship-check: %s — testy jednostkowe\n' "$sha"
# Docker on demand (2026-11-13): brings up OrbStack and the stack if they are stopped, before db:reset needs them.
node scripts/test-env/index.ts
npm run db:reset
npm test
unchanged "testy jednostkowe"
printf 'ship-check: %s — całe e2e\n' "$sha"
npm run db:reset
npx playwright test
unchanged "całe e2e"
printf 'ship-check: %s — strony pokazowe standardu\n' "$sha"
npm run db:reset
npx playwright test --config tests/e2e/standard-demo.playwright.config.ts
unchanged "strony pokazowe standardu"
# Analytics events too (owner, 2026-12-14): this config is outside the two runs above, so two of its tests stayed red unnoticed.
printf 'ship-check: %s — testy analityki\n' "$sha"
npm run db:reset
npx playwright test --config tests/e2e/usage.playwright.config.ts
unchanged "testy analityki"

dir="$(git rev-parse --git-common-dir)/ship-check"
mkdir -p "$dir"
printf '%s tree %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$(git rev-parse "$sha^{tree}")" > "$dir/$sha"
printf 'ship-check: OK — %s może iść na main\n' "$sha"

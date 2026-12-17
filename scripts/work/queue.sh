#!/bin/bash
# Queues one task for the second machine (docs/second-machine.md), from the owner's Mac.
# Usage: scripts/work/queue.sh <slug>   — the brief must exist at .ai/work/<slug>.md.
#
# The task branch is cut from the current local `main`, and `main` is pushed to the exchange
# repository in the same push, so the machine always works on the code /cto has. Only the `work`
# remote is ever pushed to: it is not deployed, `origin` is.
set -euo pipefail

slug=${1:?usage: scripts/work/queue.sh <slug>}
brief=".ai/work/$slug.md"
cd "$(git rev-parse --show-toplevel)"

[ "$(git branch --show-current)" = main ] || { echo "queue: check out main first" >&2; exit 1; }
[ -f "$brief" ] || { echo "queue: no brief at $brief" >&2; exit 1; }
case "$(git remote get-url work)" in
  *owner/finhub-work.git|*owner/finhub-work) ;;
  *) echo "queue: remote 'work' is not owner/finhub-work" >&2; exit 1 ;;
esac
if git ls-remote --exit-code work "refs/heads/queue/$slug" >/dev/null 2>&1; then
  echo "queue: queue/$slug already exists on work" >&2; exit 1
fi

# The brief is committed on main (it is project history), then the branch points at that commit.
if ! git diff --quiet HEAD -- "$brief" 2>/dev/null || ! git ls-files --error-unmatch "$brief" >/dev/null 2>&1; then
  git add -- "$brief"
  # Pathspec: commit only the brief; anything else already staged stays staged and uncommitted.
  git commit -q -m "Second machine: queue task $slug" -- "$brief"
fi
git branch -f "queue/$slug" HEAD
git push -q work main "queue/$slug"
echo "queued: queue/$slug at $(git rev-parse --short HEAD) (work/main updated too)"

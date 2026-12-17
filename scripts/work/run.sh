#!/bin/bash
# Manually started worker for the isolated finhub-work clone (Bash 3.2).
set -euo pipefail

# The whole script is one block, so bash has read all of it before the first line runs. A task's
# `git checkout` puts that branch's run.sh on disk — an older one when the task was queued before
# a change here — and bash reads a plain script as it goes, so it would carry on in the middle of
# the other file.
{

fail() {
  printf 'Odmowa: %s\n' "$1" >&2
  exit 1
}

repo_root=$(git rev-parse --show-toplevel 2>/dev/null) || fail 'brak repozytorium Git.'
cd "$repo_root"

# Inspect fetch and push URLs, including multiple URLs configured on one remote.
remotes=$(git remote) || fail 'nie można odczytać remote Git.'
[ -n "$remotes" ] || fail 'brak remote origin.'
while IFS= read -r remote; do
  for direction in fetch push; do
    if [ "$direction" = push ]; then
      urls=$(git remote get-url --push --all "$remote") || fail 'adres remote Git.'
    else
      urls=$(git remote get-url --all "$remote") || fail 'adres remote Git.'
    fi
    while IFS= read -r url; do
      url=${url%/}
      repository=${url##*/}
      repository=${repository##*:}
      repository=${repository%.git}
      [ "$repository" = finhub-work ] || fail 'remote musi wskazywać finhub-work.'
    done <<< "$urls"
  done
done <<< "$remotes"
git remote get-url origin >/dev/null 2>&1 || fail 'brak remote origin.'

config_dir="$HOME/.config/finhub"
shopt -s nullglob dotglob
config_entries=("$config_dir"/*)
shopt -u nullglob dotglob
[ "${#config_entries[@]}" -eq 1 ] &&
  [ "${config_entries[0]}" = "$config_dir/redact.txt" ] &&
  [ -f "$config_dir/redact.txt" ] &&
  cmp -s "$config_dir/redact.txt" <(printf 'NEVER_MATCHES_zzz\n') ||
  fail 'konfiguracja finhub musi zawierać wyłącznie atrapę redact.txt.'
[ ! -e "$HOME/.local/share/finhub" ] && [ ! -L "$HOME/.local/share/finhub" ] ||
  fail 'istnieje lokalne archiwum finhub.'
[ "${SUPABASE_ACCESS_TOKEN+x}" != x ] &&
  [ ! -e "$HOME/.supabase/access-token" ] && [ ! -L "$HOME/.supabase/access-token" ] ||
  fail 'istnieje login Supabase CLI.'
tree_status=$(git status --porcelain) || fail 'nie można odczytać stanu drzewa.'
[ -z "$tree_status" ] || fail 'drzewo robocze nie jest czyste.'

git_dir=$(git rev-parse --git-common-dir) || fail 'nie można ustalić katalogu Git.'
lock_dir="$git_dir/finhub-work-run.lock"
mkdir "$lock_dir" 2>/dev/null || fail 'blokada runnera: inna instancja lub pozostawiony lock.'
temp_dir=
# The local stack (OrbStack and the Supabase containers) holds several GB of memory even when idle, and the
# second machine is Ewa's laptop (owner, 2026-10-30: it slowed down while Devid ran and while OrbStack was
# left on). It runs only while there is a task: up before one, down as soon as the queue is empty, and down on
# any exit.
stack_up=0
stack_start() {
  if [ "$(orbctl status 2>/dev/null || true)" != Running ]; then
    printf 'Start OrbStack.\n'
    orbctl start
  fi
  printf 'Start lokalnej bazy.\n'
  npm run db:start
  stack_up=1
}
stack_stop() {
  [ "$stack_up" = 1 ] || return 0
  printf 'Zatrzymuję lokalną bazę i OrbStack, żeby nie obciążały komputera.\n'
  npm run db:stop || true
  orbctl stop || true
  stack_up=0
}
cleanup() {
  stack_stop
  if [ -n "$temp_dir" ]; then
    rm -rf "$temp_dir"
  fi
  rmdir "$lock_dir"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

MODEL=${FINHUB_WORK_MODEL:-gpt-6.1-sol}
# With the queue empty the runner waits this long for a new task, checking every
# FINHUB_WORK_POLL_SECONDS, before it stops (owner, 2026-10-19: tasks queued in the evening sat
# until someone started it again). The wait starts over after each task. 0 stops at once.
WAIT_MINUTES=${FINHUB_WORK_WAIT_MINUTES:-120}
POLL_SECONDS=${FINHUB_WORK_POLL_SECONDS:-300}
case "$WAIT_MINUTES$POLL_SECONDS" in *[!0-9]*) fail 'FINHUB_WORK_WAIT_MINUTES i FINHUB_WORK_POLL_SECONDS muszą być liczbami.' ;; esac
idle_since=
EFFORT=${FINHUB_WORK_EFFORT:-medium}
temp_dir=$(mktemp -d "${TMPDIR:-/tmp}/finhub-work.XXXXXX")
logs_dir="$HOME/finhub-work-logs"
mkdir -p "$logs_dir"

while :; do
  printf 'Pobieranie kolejki.\n'
  git fetch --prune origin
  candidates=$(git for-each-ref --sort=refname --format='%(refname)' refs/remotes/origin/queue/)
  slug=
  while IFS= read -r candidate; do
    [ -n "$candidate" ] || continue
    candidate_slug=${candidate#refs/remotes/origin/queue/}
    if ! git show-ref --verify --quiet "refs/remotes/origin/done/$candidate_slug"; then
      slug=$candidate_slug
      break
    fi
  done <<< "$candidates"
  if [ -z "$slug" ]; then
    stack_stop
    now=$(date +%s)
    [ -n "$idle_since" ] || idle_since=$now
    if [ $((now - idle_since)) -ge $((WAIT_MINUTES * 60)) ]; then
      printf 'Brak zadań w kolejce.\n'
      exit 0
    fi
    printf 'Kolejka pusta — czekam na nowe zadania do %s (zamknięcie okna kończy).\n' \
      "$(date -r $((idle_since + WAIT_MINUTES * 60)) '+%H:%M')"
    caffeinate -i sleep "$POLL_SECONDS"
    continue
  fi
  idle_since=

  printf 'Wybrano zadanie: %s\n' "$slug"
  git checkout -B "work/$slug" "origin/queue/$slug"
  # After a pause the stack comes up fresh; between tasks it stays up.
  [ "$stack_up" = 1 ] || stack_start
  brief=".ai/work/$slug.md"
  [ -f "$brief" ] || fail 'brak briefu zadania.'
  # `Role: verifier` in the brief makes this a verification: the verifier contract (as
  # scripts/verify/verify.sh prepends it) instead of the implementer's, and only tests/ may change.
  role=implementer
  role_line=$(grep -m1 '^Role:' "$brief" || true)
  case "$(printf '%s' "$role_line" | sed 's/^Role:[[:space:]]*//; s/[[:space:]]*$//')" in
    ''|implementer) role=implementer ;;
    verifier) role=verifier ;;
    *) role=invalid ;;
  esac
  prompt_file="$temp_dir/prompt.md"
  report_file="$temp_dir/report.md"
  rm -f "$report_file"
  if [ "$role" = verifier ]; then
    contract=.ai/review/verifier-contract.md
    [ -f "$contract" ] || fail 'brak kontraktu weryfikatora.'
    cat "$contract" > "$prompt_file"
  else
    contract=.claude/agents/finhub-implementer.md
    [ -f "$contract" ] || fail 'brak kontraktu implementera.'
    # The contract begins with YAML delimited by two exact --- lines.
    awk '
      NR == 1 && $0 != "---" { exit 1 }
      $0 == "---" && delimiters < 2 { delimiters++; next }
      delimiters == 2 { print }
      END { if (delimiters < 2) exit 1 }
    ' "$contract" > "$prompt_file" || fail 'nieprawidłowy frontmatter kontraktu.'
  fi
  printf '\n---\n' >> "$prompt_file"
  cat "$brief" >> "$prompt_file"

  log_file="$logs_dir/$slug.log"
  mkdir -p "$(dirname "$log_file")"
  started_at=$(date -u '+%Y-%m-%dT%H:%M:%SZ')

  # The brief may name its own model and effort: lines `Model: <id>` and `Effort: <level>` (the first
  # of each). A line that is there but malformed fails the task instead of falling back silently.
  task_model=$MODEL
  task_effort=$EFFORT
  bad_line=
  model_line=$(grep -m1 '^Model:' "$brief" || true)
  effort_line=$(grep -m1 '^Effort:' "$brief" || true)
  if [ -n "$model_line" ]; then
    value=$(printf '%s' "$model_line" | sed 's/^Model:[[:space:]]*//; s/[[:space:]]*$//')
    if printf '%s' "$value" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9._-]*$'; then task_model=$value; else bad_line=$model_line; fi
  fi
  if [ -n "$effort_line" ]; then
    value=$(printf '%s' "$effort_line" | sed 's/^Effort:[[:space:]]*//; s/[[:space:]]*$//')
    case "$value" in
      low|medium|high|xhigh) task_effort=$value ;;
      *) bad_line=$effort_line ;;
    esac
  fi

  [ "$role" = invalid ] && bad_line=$role_line
  # #178 (review O10): a verification starts as verify.sh starts one here — an empty database and an edge
  # runtime newer than every function file (preflight.sh restarts a stale one itself). A refused preflight
  # fails the task with its own words instead of letting a verifier test stale code or leftover rows.
  preflight_failed=0
  if [ -z "$bad_line" ] && [ "$role" = verifier ]; then
    if ! { npm run db:reset && scripts/verify/preflight.sh; } > "$log_file" 2>&1; then
      preflight_failed=1
    fi
  fi
  if [ -n "$bad_line" ]; then
    printf 'Nieprawidłowa linia w briefie: %s\n' "$bad_line" > "$log_file"
    codex_status=2
  elif [ "$preflight_failed" = 1 ]; then
    printf 'Preflight weryfikatora odmówił; zadanie nie zostało uruchomione.\n' >> "$log_file"
    codex_status=3
  else
    printf 'Codex rozpoczął zadanie: %s (%s, %s)\n' "$slug" "$task_model" "$task_effort"
    # `nice`: Ewa's own apps win the processor whenever both want it; with the laptop otherwise idle Devid runs
    # at full speed (not `taskpolicy -b`, which would keep him on the slower cores all the time).
    if nice -n 10 caffeinate -i codex exec --strict-config --dangerously-bypass-approvals-and-sandbox \
      -m "$task_model" -c "model_reasoning_effort=\"$task_effort\"" \
      -o "$report_file" - < "$prompt_file" > "$log_file" 2>&1; then
      codex_status=0
    else
      codex_status=$?
    fi
  fi
  ended_at=$(date -u '+%Y-%m-%dT%H:%M:%SZ')
  printf 'Codex zakończył zadanie: %s (status %s)\n' "$slug" "$codex_status"

  task_report=".ai/work/$slug.report.md"
  mkdir -p "$(dirname "$task_report")"
  if [ -s "$report_file" ]; then
    cat "$report_file" > "$task_report"
  elif [ -s "$task_report" ]; then
    # Codex was cut off (out of credits, 2026-12-06 and 12-07) before its final message, but the task wrote its
    # report into the tree as it went. Keep it: overwriting it with 'no report' erased every finished stage.
    printf '\n(Codex left no final message; the report above is what the task wrote into the tree.)\n' >> "$task_report"
  else
    printf 'no report\n' > "$task_report"
  fi
  {
    printf '\n## Runner execution\n\n'
    printf 'Codex exit status: %s\n\nRole: %s. Model: %s, effort: %s\n\n' "$codex_status" "$role" "$task_model" "$task_effort"
    if [ "$role" = verifier ]; then
      # The verifier changes files under tests/ only (verifier contract); anything else is listed for /cto.
      outside=$(git status --porcelain | sed 's/^...//' | grep -v -e '^tests/' -e "^\.ai/work/" || true)
      if [ -n "$outside" ]; then
        printf 'VERIFIER CHANGED FILES OUTSIDE tests/:\n\n````text\n%s\n````\n\n' "$outside"
      else
        printf 'Verifier changed files under tests/ only.\n\n'
      fi
    fi
    printf 'Started at: %s\n\nEnded at: %s\n\n' "$started_at" "$ended_at"
    printf 'Last 80 log lines:\n\n````text\n'
    tail -n 80 "$log_file"
    printf '\n````\n'
  } >> "$task_report"

  # This isolated tree contains only this task's output; keep the usual hooks.
  git add -A
  git commit -m "work: $slug (exit $codex_status)"
  git push origin "HEAD:refs/heads/done/$slug"
  printf 'Wysłano wynik: done/%s\n' "$slug"
done
exit
}

#!/usr/bin/env bash
#
# Runs a fresh Codex or Claude verifier against a brief and captures its
# verdict beside it. The preferred verifier is the vendor opposite `/cto`.
#
#   npm run verify -- .ai/review/1.3-access-budget.md
#
# Different vendors are preferred, not mandatory. Using the same vendor for
# `/cto` and verification requires the owner's explicit per-run override.
#
# Changing vendor must not mean a weaker verification. The Claude verifier
# carried its contract as a system prompt it could not skip
# (.claude/agents/finhub-verifier.md), with the per-step brief as the user
# message. This script reproduces exactly that shape:
#
#   system channel  ->  .ai/review/verifier-contract.md, via -c instructions=
#   user message    ->  the brief for this step
#
# Verified 2026-09-19 on codex-cli 0.154.0: `-c instructions=` is accepted by
# --strict-config, a control rule placed there is obeyed, and file-reading tools
# still work with the full contract loaded, so the key augments Codex's own base
# instructions rather than replacing them. Four other key names
# (experimental_instructions_file, instructions_file, system_prompt,
# base_instructions) are rejected by this build.
#
# AGENTS.md also points at the contract, so a bare `codex exec` run by hand
# without this wrapper still finds the rules.
#
# The verdict is evidence, not a decision. /cto reads the diff and runs the
# validation commands afterwards either way.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
contract="$repo_root/.ai/review/verifier-contract.md"

if [ $# -lt 1 ]; then
  echo "Usage: npm run verify -- <path-to-brief.md>" >&2
  exit 1
fi

brief="$1"
[ -f "$brief" ] || { echo "No such brief: $brief" >&2; exit 1; }
[ -f "$contract" ] || { echo "Missing verifier contract: $contract" >&2; exit 1; }

verdict="${brief%.md}.verdict.md"
verdict_tmp="$verdict.tmp"

cto_vendor="${FINHUB_CTO_VENDOR:-}"
if [ -z "$cto_vendor" ]; then
  echo "FINHUB_CTO_VENDOR must be set to codex or claude for every verification run." >&2
  exit 1
fi

case "$cto_vendor" in
  codex) preferred_verifier="claude" ;;
  claude) preferred_verifier="codex" ;;
  *) echo "Unsupported FINHUB_CTO_VENDOR: $cto_vendor (expected codex or claude)" >&2; exit 1 ;;
esac

verifier_vendor="${FINHUB_VERIFIER_VENDOR:-$preferred_verifier}"
claude_verifier_model="${FINHUB_CLAUDE_VERIFIER_MODEL:-claude-opus-5-5}"
claude_verifier_effort="${FINHUB_CLAUDE_VERIFIER_EFFORT:-high}"
codex_verifier_model="${FINHUB_CODEX_VERIFIER_MODEL:-gpt-6.1-sol}"
# Pinned here, not inherited from ~/.codex/config.toml, so the verifier's effort
# does not change when the owner changes his own CLI default.
codex_verifier_effort="${FINHUB_CODEX_VERIFIER_EFFORT:-high}"
case "$verifier_vendor" in
  codex|claude) ;;
  *) echo "Unsupported FINHUB_VERIFIER_VENDOR: $verifier_vendor (expected codex or claude)" >&2; exit 1 ;;
esac

case "$codex_verifier_model" in
  gpt-6-luna|gpt-6-sol|gpt-6.1-sol) ;;
  *) echo "Unsupported FINHUB_CODEX_VERIFIER_MODEL: $codex_verifier_model" >&2; exit 1 ;;
esac

case "$claude_verifier_effort" in
  low|medium|high|xhigh|max) ;;
  *) echo "Unsupported FINHUB_CLAUDE_VERIFIER_EFFORT: $claude_verifier_effort" >&2; exit 1 ;;
esac

case "$codex_verifier_effort" in
  low|medium|high|xhigh|max) ;;
  *) echo "Unsupported FINHUB_CODEX_VERIFIER_EFFORT: $codex_verifier_effort" >&2; exit 1 ;;
esac

if [ "$cto_vendor" = "$verifier_vendor" ] && [ "${FINHUB_ALLOW_SAME_MODEL_ROLES:-0}" != "1" ]; then
  echo "CTO and verifier both resolve to $cto_vendor." >&2
  echo "Set FINHUB_ALLOW_SAME_MODEL_ROLES=1 only after the owner explicitly chooses that exception." >&2
  exit 1
fi

trap 'rm -f "$verdict_tmp"' EXIT

echo "CTO vendor:        $cto_vendor"
echo "Verifier vendor:   $verifier_vendor (fresh session)"
[ "$verifier_vendor" != "claude" ] || echo "Verifier model:    $claude_verifier_model"
[ "$verifier_vendor" != "claude" ] || echo "Verifier effort:   $claude_verifier_effort"
[ "$verifier_vendor" != "codex" ] || echo "Verifier model:    $codex_verifier_model"
[ "$verifier_vendor" != "codex" ] || echo "Verifier effort:   $codex_verifier_effort"
echo "Contract (system): $contract ($(wc -l < "$contract" | tr -d ' ') lines)"
echo "Brief    (prompt): $brief ($(wc -l < "$brief" | tr -d ' ') lines)"
echo "Verdict:           $verdict"
echo

# --strict-config so an unknown key fails loudly instead of being ignored, which
# would silently send the verifier out with no contract at all.
#
# workspace-write, not full access: the verifier writes tests, nothing outside
# the repository. "tests/ only" is a contract, not a sandbox boundary — /cto
# checks `git status` afterwards and reverts anything that strayed.
#
# Last check before a verifier starts, after every argument is validated.
# FINHUB_SKIP_PREFLIGHT=1 is for tests/verify-vendor-wrapper.test.ts only, which runs this script
# against fake verifier binaries while the suite itself fills the database.
if [ "${FINHUB_SKIP_PREFLIGHT:-0}" != "1" ]; then
  "$(dirname "$0")/preflight.sh"
fi

# The verifier runs `npm run check`, whose tests/verify-vendor-wrapper.test.ts spawns this script with
# the caller's environment: the routing variables must not reach it (2026-10-23, B4b part 1 run 2:
# four wrapper tests failed on the inherited same-vendor exception).
child_env=(env -u FINHUB_CTO_VENDOR -u FINHUB_VERIFIER_VENDOR -u FINHUB_ALLOW_SAME_MODEL_ROLES
  -u FINHUB_CLAUDE_VERIFIER_MODEL -u FINHUB_CLAUDE_VERIFIER_EFFORT
  -u FINHUB_CODEX_VERIFIER_MODEL -u FINHUB_CODEX_VERIFIER_EFFORT)

case "$verifier_vendor" in
  codex)
    # The selected model is explicit, independent of the user's CLI default.
    # `codex exec` starts a new thread because this wrapper never resumes one.
    codex_args=(exec --strict-config -c "instructions=$(cat "$contract")" -s workspace-write -o "$verdict_tmp" -m "$codex_verifier_model" -c "model_reasoning_effort=\"$codex_verifier_effort\"")
    "${child_env[@]}" codex "${codex_args[@]}" - < "$brief"
    ;;
  claude)
    # Safe mode prevents memories, CLAUDE.md, hooks, plugins and MCP servers
    # from leaking context into this role. No session is persisted or resumed.
    #
    # --restricted (claude --help, 2.1.289): removes the built-in tools that run
    # commands or code, and WebFetch, unless --tools names them; ignores user,
    # project and local settings files; confines the file tools to the working
    # directories; refuses bypassPermissions; and lets only a person or the
    # configured permission handler approve writes to settings, git and
    # tool-configuration files. --tools names Bash, so Bash stays — which is
    # why the allow list below matters.
    #
    # Bash is limited to what .ai/review/verifier-contract.md makes a verifier
    # run (card #64, review O8), not granted whole. Syntax per
    # code.claude.com/docs/en/permissions: `Bash(cmd *)` matches `cmd` and
    # `cmd <anything>` (the space before `*` is a word boundary); compound
    # commands (&&, ||, ;, |, &) must match a rule in every part; deny rules
    # win over allow rules. With --permission-prompts none, anything no rule
    # allows is denied rather than asked. Claude Code's built-in read-only set
    # (ls, cat, head, tail, grep, find, wc, diff, stat, read-only git, ...)
    # runs without a rule in every mode; the read-only rules below only make
    # the intent explicit.
    #
    # The deny list repeats the exclusions so that a later, broader allow rule
    # cannot re-admit them. It is not a security boundary around the programs:
    # the docs say a rule matches command text, so `/usr/bin/curl` or `sh -c`
    # is not matched by `Bash(curl *)` — those forms are simply never allowed.
    # Nor does it bound what a test file does once `npm test` runs it.
    verifier_allowed=(
      Read Edit Write
      # A verifier creates its own test directory, queries the local test database (AGENTS.md → Rules)
      # and runs its mutation scripts; run 2 of B4b part 1 (2026-10-23) was refused all three.
      "Bash(mkdir *)"
      "Bash(docker exec supabase_db_FinHubClaude psql -v ON_ERROR_STOP=1 *)"
      "Bash(node tests/*)"
      # npm scripts: `npm test -- <filter>` (contract), and AGENTS.md's checks.
      "Bash(npm test *)"
      "Bash(npm run typecheck *)"
      "Bash(npm run lint *)"
      "Bash(npm run check *)"
      # Used by every DB and screen verdict in .ai/review/ (db:reset 25×, test:e2e 17×, db:restart
      # 5× by 2026-10-05), though the contract does not list them; AGENTS.md's Commands do.
      "Bash(npm run test *)"
      "Bash(npm run test:e2e *)"
      "Bash(npm run db:reset *)"
      "Bash(npm run db:restart *)"
      "Bash(npm run db:start *)"
      "Bash(npm run build *)"
      "Bash(npx tsc *)"
      "Bash(npx vitest *)"
      "Bash(npx playwright test *)"
      "Bash(git diff *)"
      "Bash(git status *)"
      "Bash(git log *)"
      "Bash(git show *)"
      "Bash(ls *)"
      "Bash(cat *)"
      "Bash(head *)"
      "Bash(tail *)"
      "Bash(grep *)"
      "Bash(wc *)"
      "Bash(find *)"
      "Bash(diff *)"
      "Bash(pwd)"
    )
    verifier_denied=(
      "Bash(supabase *)"
      "Bash(npx supabase *)"
      "Bash(npm exec supabase *)"
      "Bash(curl *)"
      "Bash(wget *)"
      "Bash(git push *)"
      "Bash(git commit *)"
      # The contract's never-read paths. The allowed `cat`/`head`/`tail` would
      # otherwise reach them: the docs say Read deny rules also apply to the
      # file commands Claude Code recognises in Bash. `/path` in a CLI rule is
      # relative to the primary working directory, which npm sets to the repo.
      "Read(~/.config/finhub/**)"
      "Read(~/.local/share/finhub/**)"
      "Read(/spike/eb/raw/**)"
      "Read(/spike/eb/report.md)"
      "Read(/docs/Rachunki.xlsx)"
    )
    # A linked-project supabase command however it is spelled (`npx -y
    # supabase ...`): the phrase at the end of the command, or in the middle.
    # A trailing ` *` only matches the bare form when it is the rule's sole
    # wildcard, so both shapes are listed.
    for phrase in "--linked" "db push" "functions deploy" "config push"; do
      verifier_denied+=("Bash(* $phrase)" "Bash(* $phrase *)")
    done
    # #177 (review O9/O12): a `*` matches anywhere, spaces included (Claude Code permissions docs), so these
    # also stop `--linked=true`, `env X=1 supabase …`, `./node_modules/.bin/supabase …` and the remaining
    # production commands. Command text only — a deny rule is not a boundary around the program.
    for phrase in "--linked" "--remote" "--yes" "SUPABASE_YES" "--project-ref" "--db-url" "db dump" \
      "npm run backup" "node scripts/production-backup" "probe:pending" "node scripts/pending-probe" "db push" "functions deploy" "functions delete" "config push" "secrets set" \
      "secrets unset" "migration up" "migration repair" "node_modules/.bin/supabase"; do
      verifier_denied+=("Bash(*$phrase*)")
    done
    # --permission-mode dontAsk, not acceptEdits: acceptEdits auto-approves Bash mkdir, touch, rm, mv,
    # cp and sed in the working directory past the allow list (verifier, #64 round 1). Edit is allowed
    # by name above, so the verifier can still write its tests.
    "${child_env[@]}" claude \
      --print \
      --safe-mode \
      --restricted \
      --no-session-persistence \
      --model "$claude_verifier_model" \
      --effort "$claude_verifier_effort" \
      --system-prompt "$(cat "$contract")" \
      --tools Read Edit Write Bash \
      --allowed-tools "${verifier_allowed[@]}" \
      --disallowed-tools "${verifier_denied[@]}" \
      --permission-mode dontAsk \
      --permission-prompts none \
      --output-format text \
      < "$brief" > "$verdict_tmp"
    ;;
esac

# The decision is either the contract's question with its answer (one line per file, so a heading followed by a
# blank line and **Yes.** still matches) or a last non-blank line that is the bare answer: two #263 Codex verdicts
# ended in `no` alone and were refused (2026-11-11). A word inside a sentence is not a decision.
last_line=$(tr -d '\r' < "$verdict_tmp" | grep -v '^[[:space:]]*$' | tail -n 1 || true)
if ! tr '\n' ' ' < "$verdict_tmp" | grep -Eiq '(does )?(this step|the step|this task|step [0-9.]+|task #?[0-9]+|#[0-9]+) meets? its (stated |round[- ][0-9]+ )?criteria[^[:alnum:]]+(yes|no)|czy (ten krok|krok( [0-9.]+)?) spełnia (swoje )?kryteria[^[:alnum:]]+(tak|nie)' \
  && ! printf '%s\n' "$last_line" | grep -Eiq '^[[:space:]*_]*(yes|no|tak|nie)[.!]?[[:space:]*_]*$'; then
  echo "Verifier exited without the contract's final yes/no decision; refusing the verdict." >&2
  # The trap deletes the temp file; its last lines are the only record of why the run ended
  # (#120 B, 2026-10-17: a run stopped at 20:29 and left nothing to diagnose).
  echo "--- last 40 lines of the verifier's output ---" >&2
  tail -n 40 "$verdict_tmp" >&2
  exit 1
fi

mv "$verdict_tmp" "$verdict"

echo
echo "Verdict written to: $verdict"

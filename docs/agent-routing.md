# Agent routing — CTO, implementer, verifier

## Invariant

CTO, implementer and verifier each start with fresh context and a distinct role. No role continues
another role's session. Different vendors are preferred to reduce correlated mistakes. The owner
may explicitly choose the same vendor or model for two roles; record that choice for the task.
The implementer never writes its own verification tests; the verifier changes only `tests/`.
The CTO reads the diff and runs the proof regardless of an agent's report.

## Current routing (owner, 2026-10-08)

Decision and evidence: `docs/decisions/2026-10-08-model-routing-by-task-class.md`. Supersedes the
2026-10-01 table (in git history).

**The principle: a failed round costs more than a stronger model.** Strategy, briefs and
verification run on the strongest tier. The implementer's model follows *the kind of defect a
weaker model makes*, not the cost of a defect — that second question picks the verification tier
(`docs/decisions/2026-10-03-verification-has-two-tiers.md`) and is answered separately. The brief
is still the lever: a "no" caused by the brief is fixed in the brief, never by promoting the model.

### Task classes — set by /cto when cutting the task, written in the brief's header and on the card

Two questions, in order, then scope:

1. Does the task change the database's protection or state, the sync, auth, a production script,
   the redaction guard, or delete data? → **K3**.
2. Does it depend on an external behaviour nobody has measured (a bank, a file format, an API) or a
   new data model? → **K4**.
3. Otherwise: text, docs, config only → **K0**; one or two files following a pattern already in the
   code → **K1**; anything else, including a new screen and pure money arithmetic in `_shared` → **K2**.

| Class | Implementer, Claude | Implementer, Codex | Verification |
|---|---|---|---|
| K0 mechanical | /cto, or `claude-haiku-5-5` | `gpt-6-luna`, low | /cto reads the diff |
| K1 simple | `claude-sonnet-5-5`, medium | `gpt-6-luna`, high | tier by risk (usually light) |
| K2 standard | `claude-sonnet-5-5`, high | `gpt-6.1-sol`, medium | tier by risk; money arithmetic is full |
| K3 data-protection layer | `claude-sonnet-5-5`, high (the Opus trial ended 2026-10-29, below) | `gpt-6.1-sol`, high | full, plus a fresh review of the brief against the spec before the implementer starts |
| K4 unknown | not implemented as one task: /cto measures the real source first, then cuts K2/K3 tasks | | |

Fixed roles:

| Role | Claude | OpenAI (Codex) |
|---|---|---|
| CTO, specification, briefs, decisions, acceptance | `claude-opus-5-5`, medium (high for architecture and threat model) | `gpt-6.1-sol`, medium |
| Verifier — always the vendor opposite the CTO | `claude-opus-5-5`, high | `gpt-6.1-sol`, high |
| Reviewer (`finhub-reviewer`) | `claude-opus-5-5`, high | — |
| Curator (`finhub-curator`) | `claude-sonnet-5-5`, high | — |
| Bulk reading for /cto (logs, verdicts) — returns a conclusion, not the files | `claude-haiku-5-5` | `gpt-6-luna`, low |

Not used, by the owner's choice: Claude Fable, GPT-6 Astra (`verify.sh` refuses Astra).

### The Opus implementer trial for K3 (owner, 2026-10-08)

Historical first-round "no" rate with a Sonnet implementer, counted by /cto from the verdict files
(approximate, ±2 tasks per group): database ~19/28, sync ~8/13, production scripts ~4–5/8 — about
65% over the K3 groups, all causes. Counting implementation defects only, as the trial does, the
database baseline is ~15/28 ≈ 54%.

**Gate (owner, 2026-10-09; replaces "clearly below ~60%").** After 6 K3 tasks implemented by Opus:
**at most 1 first-round impl "no" in 6 → keep Opus; 2 or more → back to `claude-sonnet-5-5`, high.**
Why so strict: an Opus no better than Sonnet (~55%) would still score ≤2/6 about one time in four, and
≤1/6 only about one time in fourteen; "6" itself was /cto's pick, not derived. **Alongside the gate,
/cto reports cost per accepted task** for both models — implementer tokens per round at list price,
verifier runs, rounds, defects found after the verifier's yes — from the per-task observations,
because the owner's hypothesis is that at Opus's price extra Sonnet rounds may cost less than one
Opus round saved. Count a "no" against the model only when its cause is an implementation defect (below).
Record: `.ai/routing-log.md`.

**Result (2026-10-29): back to Sonnet.** The gate was met against Opus: at least two first-round impl "no"s among the
Opus-implemented K3 tasks (#106: two implementation defects; #120 A: URL origin and identity handling), so the
owner's rule applies. Applied the same day on his word ("wdrażamy ten powrót już teraz").

### Promotion and the cause of a "no"

Every "no" gets one cause tag in `.ai/routing-log.md`: **impl** (the code is wrong), **brief** (the
brief or spec was wrong or contradictory), **env** (local stack, test infrastructure), **untestable**
(cannot be checked in this environment — goes to the owner's phone). Only **impl** promotes the
implementer one class up (K1 → K2 → K3 models). **brief** fixes the brief, **env** fixes the
environment, **untestable** relabels the criterion; the model stays.

**Risky code never starts below K3**, however short the change.

### Where each setting lives

The `model` and `effort` in `.claude/agents/finhub-implementer.md` are the K2 default; /cto passes
`model` (and `effort`, which this document authorises per class) on each Agent invocation for the
other classes. `scripts/verify/verify.sh` pins both verifiers, the Codex one explicitly rather than
through `~/.codex/config.toml` (the owner's CLI default is `gpt-6.1-sol`, medium, since 2026-10-08).
**Model IDs are probed, not assumed:** on the owner's ChatGPT account `gpt-6.1-sol` was refused on
2026-10-08 under Codex 0.156.1 and accepted the same day under 0.161.0 (`gpt-6-sol` as positive
control); `gpt-6-terra` is refused (2026-10-01). Mods (Claude Code plugins that could enforce the
class and measure tokens per agent) are parked by the owner, 2026-10-08.

## Invoking the verifier

`npm run verify -- .ai/review/<brief>.md` remains the one entry point. Set
`FINHUB_CTO_VENDOR=codex|claude` for every run. It selects the opposite vendor by default.
For a Codex verifier, the default is pinned `gpt-6.1-sol` with effort `high`;
`FINHUB_CODEX_VERIFIER_MODEL` and `FINHUB_CODEX_VERIFIER_EFFORT` override that for a task. For
Claude, the default is pinned `claude-opus-5-5` with effort `high`; `FINHUB_CLAUDE_VERIFIER_MODEL`
and `FINHUB_CLAUDE_VERIFIER_EFFORT` override that for a task.
Use `FINHUB_VERIFIER_VENDOR` only for an explicit vendor override, and
`FINHUB_ALLOW_SAME_MODEL_ROLES=1` only when the owner explicitly chooses a same-vendor exception.

Model choice does not change who owns acceptance. GPT-6 Luna's initial benchmark lives in
`.ai/experiments/gpt-6-luna-2026-09.md`; do not generalize a single green edit to complex work.
The archived local-model experiment is at `.ai/experiments/local-llm-2026-09/README.md`.

## Owner's same-vendor exception: pure steps verified in the cloud (2026-10-01)

The owner explicitly allowed (2026-10-01, "Zgadzam się") a Claude verifier for **pure steps only**
(`supabase/functions/_shared/`, no database, no screen) run in Claude Code cloud sessions, so the
cloud credits are used. The owner starts them in his Terminal with
`claude --cloud "$(cat .ai/cloud/<task>.md)"`; the promotional credit does not cover routines, which
remain the fallback when he is away. `claude --cloud` picked the DEV environment, not Default, so both
must allow `cdn.sheetjs.com`. The verifier there runs on a different Claude model from the
implementer (Opus verifies Sonnet). Steps that touch the database or a screen keep the default:
Codex via `npm run verify`, locally. The cloud environment can install dependencies since the owner
allowed `cdn.sheetjs.com` (2026-10-01). It can also run Docker, the local Supabase stack, `npm test` and the e2e suite
(stack trial 2026-10-18, `.ai/archive/cloud/stack-trial.report.md`; recipe in `.ai/cloud/_common.md`) — except ~108
Edge Function tests, which fail on the proxy's TLS CA. A task runs the stack there only when its file says so; this
section's exception still covers pure steps only.

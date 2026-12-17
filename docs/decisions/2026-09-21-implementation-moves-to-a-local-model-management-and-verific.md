# 2026-09-21 — Implementation moves to a local model; management and verification do not

**Decision (the owner's, on cost).** Implementation code will be written by an open-source model
running on his own laptop. `/cto` stays a commercial model, and so does the verifier. The plan, the
task ladder, the measurements and the exit condition are archived in
`.ai/experiments/local-llm-2026-09/local-implementer-history.md`.

**Why.** Token spend, and it is his to weigh. Measured for this one session, from the harness's own
per-agent figures: the four implementer agents used **982 660 tokens** — 275 990 for step 1.6,
205 088 for the redaction guard, 158 621 for the archive guard, 342 961 for the production backup.
That is the single largest line and it sits on his daily and weekly limit. The verifier runs on
Codex, billed separately; `/cto`'s own context is the other large line and is not movable. So
implementation is both the biggest and the most movable cost, which makes it the right thing to try
first.

**His framing, which `/cto` accepts and which shapes the plan:** treat the local model as a less
experienced member of the team. Match the task to what it can do, raise the difficulty in small
steps, and tune the length and concreteness of the instructions to it — and treat making it better
over time as `/cto`'s job rather than as its own property.

**Where `/cto` pushed back, and what survived.** `/cto`'s view was that the valuable moments from
the implementer are the ones where it *disagrees*: in this session alone it measured that the dump
command was pulling `auth.users` and its password hashes when nobody had asked the question,
corrected a check `/cto` had suggested wrongly, and found that the literal word `latest` disabled a
guard. A weaker implementer does not merely write worse code; it stops producing those. The owner's
answer — that this is worth testing rather than assuming, and that verification is where the money
should stay — is reasonable, and the cost is his. So the concern is recorded here and the experiment
proceeds in full.

**What does not change, at any skill level.** The verifier stays commercial and its contract is
untouched. `/cto` still reads every diff and runs the validation itself. The implementer never
writes its own tests. Acceptance criteria exist before the brief — more important with a weaker
implementer, not less, because they are the only thing that makes "did it work?" answerable. And
every safety rule is carried verbatim rather than shortened for a weaker reader.

**Role identity clarified by the owner, 2026-09-22.** `/cto`, implementer and verifier always run
as separate subagents with fresh context; no role resumes another role's session. Different model
vendors are preferred, not mandatory. Two or all three roles may use the same model only when the
owner states that choice explicitly. Otherwise the verifier defaults to the vendor opposite
`/cto`. This makes independent context the invariant and provider diversity an overridable defence
in depth.

**The selected local path, proven 2026-09-22.** Ollama serves `qwen3.8:27b-mlx`, and Qwen Code
0.24.0 supplied the agent loop and coding tools. The then-active `scripts/implement/implement.sh`
was deliberately a thin, repository-owned runner rather than another harness: it fixes the fresh-session rule, model,
contract, sandbox, limits, permissions and comparable run record around Qwen Code. The equivalent
verifier runner supports fresh Codex and Claude sessions. Keeping policy in these small runners
makes the role contract stable when the underlying model or coding harness changes.

**Inference server and context decision, 2026-09-22.** Keep Ollama and defer LM Studio. The
observed inability to execute proof is a Qwen Code safe-mode tool-surface problem, not evidence of
an Ollama inference defect; changing servers would add a variable without addressing the known
cause. Context is selected per fresh session from repository-declared model aliases, never parsed
from a brief or accepted as an arbitrary caller value. The first profile is
`finhub-qwen3.8:27b-mlx-64k`, derived from the same model with `num_ctx 65536`; the original 262k
profile remains available. Start small and promote only when a measured task needs more context.

**Model calibration and v4 boundary, 2026-09-22.** A live 64k Qwen3.8 run reduced the loaded model
from roughly 32 GB at 262k to roughly 19 GB, but repeated the provider retry and timed out before
any tool call. Context size was not the cause. The coding-specialised `qwen3-coder:30b` is now
available as `finhub-qwen3-coder:30b-64k`; it passed a read/tool smoke and performed the v4 edit
loop. The v4 `none` path passes focused verification, but the automatic failing-proof path still
aborts before finalising its record (66/67 tests). Therefore rung 3 proceeds with a fresh 64k coder
session, proof profile `none`, and `/cto`-executed proof. Automatic proof profiles remain unapproved.

**Experiment result, 2026-09-22.** Rung 1 passed in one implementation round: the local model made
the requested one-file edit, invented nothing, ran its proof after runner calibration, and survived
fresh commercial verification plus `/cto`'s 410-test suite and migration replay. Rung 2 did not
pass. Its first run timed out at 1,200 seconds after a provider retry. After the brief was shortened
once, its second run correctly stopped rather than inventing an escape: Qwen Code's `--bare`
`DEFAULT_BARE_CORE_TOOLS` contains `read_file`, `edit`, `notebook_edit` and shell, but not
`write_file`; `edit` cannot create the new migration and the runner denied shell writes. The model
reported the correct SQL but no file or proof exists. Two non-green runs after one brief rewrite
meet the exit condition above, so the ladder stops before rung 3. This is a result about the current
model-plus-runner system, not proof that the model cannot write SQL. A future restart requires a
new, narrowly constrained file-creation design, fresh adversarial verification, and the owner's
explicit decision; until then implementation returns to a commercial model.

**Owner restart and runner v2, 2026-09-22.** The owner made that explicit decision: continue learning
to use local models even when they are slower, because correct local implementation has zero
marginal token cost. The earlier exit condition remains a valid result for runner v1, not a ban on
new runner generations. Runner v2 was implemented by a fresh local Qwen session and independently
verified by a fresh Claude session. It uses Qwen Code `--safe-mode` instead of `--bare`, preserves
the macOS sandbox and `approval-mode default`, explicitly allows `edit` and `write_file`, excludes
`agent`, caps a session at 20 turns and records harness version 2. It does not permit generic Bash
or a shell-based file writer. Evidence: 22/22 focused tests plus nine permission/config mutations,
all detected. Rung 2 may be attempted once under v2; a green result unlocks rung 3.

**Rung 2 outcome and proof ownership, 2026-09-22.** Rung 2 is green in two local implementation
rounds. Qwen created the forward migration, stopped honestly rather than inventing a shell proof,
and corrected the verifier's one factual comment finding (`maintain`, not `usage`). Fresh Claude
verification proved the live default-ACL behaviour, updated its own stale step-1.3 positive probe
without weakening it, and returned yes. `/cto` finished with a clean replay and 428/428 tests.
The runner, however, did not meet the stronger goal that the implementer self-runs proof: under
safe mode `run_shell_command` remained undiscoverable in two sessions even after v3 documented its
runtime name. The selected next design is v4: remove shell from the model and let the thin runner
execute one caller-selected command from a hard-coded proof-profile enum after a successful model
exit. Never parse a command from the brief and never use `eval`. The first Qwen attempt to implement
v4 hit a provider retry and the 1,200 s limit before any tool call, so this is a selected design,
not deployed behaviour.

**The risk that is actually new, named so it can be watched.** The existing net catches wrong code:
the verifier writes tests from the criteria, `/cto` reads the diff, `npm run check` runs. What
nothing automatic catches is an **invented default in place of a question**. An implementer that
stops when it is unsure is usable at any skill level; one that quietly chooses is not usable at any.
That is the first thing the ladder measures.

**The exit condition, decided now rather than in the moment:** the experiment ends if a rung fails
twice after its brief has been rewritten once, or if `/cto`'s own token spend per completed task
rises above what it was before — because that is the cost this exists to reduce. Either outcome is
an answer, not a failure.

→ ZASADA: koszt wąskiego gardła to nie to samo co koszt największej pozycji. Zanim przeniesiesz
pracę na tańszy zasób, sprawdź, czy nie przeniesiesz jej w ten sposób na droższy — tu droższy jest
czas przeglądania, nie pisania.

**Superseding decision, 2026-09-23 (owner).** Pause local-model implementation. Rungs 1 and 2
passed, but rung 3 timed out at 1,200 seconds, left three TypeScript errors and violated multiple
criteria. The runner's automatic failed-proof finalisation also remains defective. The owner
reported about 75% of a weekly Codex token allowance spent in two days, while product work stalled.
The marginal inference cost did not compensate for orchestration and review cost. Active local
commands and the incomplete CLI are retired to `.ai/experiments/local-llm-2026-09/`, preserving
the evidence for a future stronger model. The working product returns to commercial agents.

**Model-routing calibration, 2026-09-23.** GPT-6 Luna completed an isolated one-line implementation
task with 4/4 targeted assertions and identified five real defects as a fresh, read-only verifier
on the failed rung-3 code. This supports bounded trials only, not CTO ownership or a final security
gate. `docs/agent-routing.md` records the provisional role policy; `.ai/experiments/gpt-6-luna-2026-09.md`
records the exact probes and their limits. The verifier wrapper can select a pinned Codex model;
the vendor-separation rule and fresh-context rule remain intact.

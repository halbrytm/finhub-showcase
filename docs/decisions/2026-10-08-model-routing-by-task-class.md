# 2026-10-08 — Models are routed by task class, and K3 gets an Opus implementer on trial

**Status: decided — proposed by /cto, accepted by the owner 2026-10-08 ("spróbujmy tę drogę, ale z
pomiarem").** The table lives in `docs/agent-routing.md`; the measurement in `.ai/routing-log.md`.

## The decision

Every task gets a class when /cto cuts it — K0 mechanical, K1 simple, K2 standard, K3 data-protection
layer (database protection or state, sync, auth, production scripts, redaction guard, deletion), K4
unknown (measure first, then cut). The class picks the implementer's model; the verification tier is a
separate question, answered by the 2026-10-03 rule. K3's implementer moves from Sonnet to
`claude-opus-5-5` high, **as a trial judged after 6 K3 tasks**. On the OpenAI side every Sol role
moves to `gpt-6.1-sol`. Each "no" is tagged impl/brief/env/untestable; only impl promotes a model.
Briefs gain a routing header, per-criterion testability labels, a write-paths × roles table for K3,
a fresh review of K3 briefs before implementation, and `.ai/review/known-traps.md`.

## Why

- **Where the cost is.** The one fully measured session (2026-10-06, `token-counter.md`): /cto's
  harness 79.1 M tokens (77.6 M cache reads), Codex verifiers 19.1 M (#86 alone 13.6 M),
  implementers 3.8 M. At Anthropic list prices that is roughly $23–26 for /cto against $2–3 for the
  implementers. Doubling the implementer's rate (Sonnet → Opus is exactly 2×) for half the tasks adds
  about 5% of the Claude side; one avoided round saves a verifier run and a /cto fix cycle.
- **Where Sonnet failed.** First-round "no" (baseline in `.ai/routing-log.md`): database ~68%, sync
  ~60%, production scripts ~55%, against ~37% for pure logic in `_shared`. The dominant database
  defect is a direct write around the rule — thinking like an attacker, which a checklist helps but
  does not supply. Pure money arithmetic failed on spec gaps and boundaries, which the brief and the
  trap list address, so it stays on Sonnet high with full verification.
- **Half the "no"s were not the model's** (brief wording, environment, untestable in the
  emulator). A stronger model cannot fix those; the brief changes target them.
- **Official guidance:** Anthropic recommends Opus 5.5 as the default for agentic coding and effort
  as the first lever (Sonnet 5.5's default effort is `high`; the implementer had run at `medium`);
  OpenAI places Sol medium at complex technical work and Luna at scoped edits.
- **GPT-6.1 Sol:** same API price as GPT-6 Sol, reported near-Astra on agentic coding and +9 points
  on one independent security benchmark (Endor Labs) — relevant to a verifier whose top finding is an
  access bypass. Accepted on the owner's account under Codex 0.161.0 (probed 2026-10-08).

## Rejected

- **A decision model (TypeSafe's Jev, OpenAI's Decisions API) to classify tasks.** A few decisions a
  week; classification needs the repository; "risky never starts small" must be a rule, not a
  probability; a third vendor and key. jev-router also switches models mid-session, which discards
  the prompt cache. If revisited, the 128 verdicts are a labelled set to test it on.
- **The advisor tool (Sonnet executes, Opus advises).** Anthropic's own measurements show executors
  rarely consult (0 of 198 on GPQA) and coding gains at the edge of noise.
- **Mods** (Claude Code plugins that could enforce the class and measure tokens per agent): parked
  by the owner, not rejected.

## Cost and reversibility

Reversible by editing one table. The trial's gate: K3 Opus first-round **impl** "no" rate clearly
below ~60% after 6 tasks → keep; otherwise back to Sonnet high. If subscription limits bind before
then, that is data for the same decision. Unknown: how the plans weigh cache reads against API prices.

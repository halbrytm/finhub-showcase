# 2026-10-03 — Verification has two tiers, chosen by risk when /cto cuts the task

**Status: decided — proposed by /cto, accepted by the owner 2026-10-03.** Answers the phase-1 retrospective (`product-log.md`
2026-10-01: "the full three-role verification on small steps costs more than it buys") and /pm-cpo's
2026-10-03 note that agent limits are now one of the owner's two binding constraints.

## The decision

Every task gets a tier when /cto cuts it from the spec, written on its card. The tier follows **what a
mistake would cost**, not how big the change is.

**Full tier (as today).** A fresh verifier writes tests from the ACs; it prefers the other vendor; it
runs rounds until it says yes. Required when the task touches any of these:

- money arithmetic or what is counted;
- the schema, a migration, RLS, a `security definer` function or a trigger;
- the sync or anything that calls a bank;
- authentication or sessions;
- a script that writes production or holds a key;
- the redaction guard;
- deleting or overwriting data.

**Light tier.** Everything else, for example:

- UI copy, layout and colour;
- a read-only screen over data that is already verified;
- an e2e-covered UI behaviour change with no write path;
- docs, test-only and tooling changes that touch no data.

There is no separate verifier. The checks come from /cto, who did not write the code, so the roles
stay separate:

1. /cto reads the diff.
2. /cto writes the acceptance test for each AC itself, from the AC's words. The implementer still never
   writes tests.
3. /cto breaks the code once to see that a test notices.
4. /cto runs `npm run check` and the affected e2e.

**Round 2 and later, in both tiers.** When a verifier's "no" names specific failing tests, and the fix
touches only the code those tests exercise, /cto reruns that verifier's tests plus `npm run check`.
No new verifier run is needed. A fix that reaches other code goes back to a fresh verifier.

## Why

The evidence cuts both ways, so the line is drawn by risk.

**Full verification earned its cost on 2026-10-03.** All five first-round verdicts on the review fixes
found a real defect that /cto had read past:

- an unguarded 1000-row read;
- a confirmation that accepted "TAK";
- the hold stage running for a failed account, which also left 45 rows behind in the test database;
- a key directory that was never created;
- a regression in the "new" highlight.

Across the project, 48 of 94 verdicts were "no".

**But most rounds re-check the same narrow case.** On 2026-10-03, round 2 of #48, #49 and #56 confirmed
one- and two-line fixes against tests that already existed. The rule above saves exactly those runs.

**The task size changes the arithmetic too** (vocabulary, 2026-10-03). A task is sized to one 5-hour
window including verification, so it gets one verifier pass instead of one per step.

## Cost and reversibility

- The light tier moves work into /cto's context, which is the one place watching the whole project. A
  long light task can crowd it out, so it stays small.
- A light-tier defect that reaches production lands on screens over verified data. That is visible and
  cheap to roll back with `git revert` and a push. It is never money, access or data loss: those are
  full tier by definition.
- Reversible at any time. The tier is one word on a card.

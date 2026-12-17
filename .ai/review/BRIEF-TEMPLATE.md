# Brief template

Copy this for each step. `verify.sh` prepends `verifier-contract.md`, so a brief never repeats the
standing rules — it carries only what is specific to this step. Every section below earned its
place by catching something; do not drop one because it looks empty, write "none" instead.

---

## Routing

Class (K0–K4, `docs/agent-routing.md`), verification tier (full/light), and the model and effort of
the implementer and the verifier. For K3: the brief was reviewed against the spec by a fresh agent
before the implementer started — say by whom and what changed.

## Step

Quote the step verbatim from the spec: the checkbox line, `Touches:`, `Satisfies:`, `Verify:`.

## Who wrote it

Who implemented it, and what `/cto` changed afterwards and why. The verifier must know which parts
`/cto` has a stake in — those are the parts that most need eyes that are not `/cto`'s.

## What exists

Every file the step added or changed, one line each. Names only, so the verifier reads the code for
names and the criteria for expectations.

## How you may test it

Tooling available, endpoints and ports, the local defaults that are not secrets, and the specific
things that must never be touched in this step. State the dependency position explicitly.

## What each criterion actually demands

**The section that does the work.** One entry per acceptance criterion, expanding its own words
into what a test would have to show, and label it **auto**, **e2e** or **owner's phone** — a criterion
this environment cannot check (an iOS keyboard, a real touch drag) goes to the phone up front, not
after a round. **e2e** only where a browser alone can show it (verifier contract §6a); everything else is **auto**. For K3, add the table of write paths × roles with the expected outcome of each
(`known-traps.md` §1). **For any new route or server action, copy this table, do not write it from memory** — the
app's established answers, verified in `src/proxy.ts` and the existing route tests:

| caller | direct request (document, `fetch`) | page / server action (`requireMember()`) |
|---|---|---|
| no session (anon) | **307 redirect to `/login`** by `src/proxy.ts`, before any handler (a router fetch gets 401) | same redirect |
| aal1 member (no TOTP) | route handler's own `sessionStep()` check: 401 | redirect to the step's page (`pathForStep`, `src/lib/auth/session.ts:24`) |
| aal2 non-member | route handler: 403 | redirect to `/brak-dostepu/wyloguj` (`session.ts:79`) |

Change a cell only by citing the file:line that differs. (Package 6 C, 2026-10-28: a brief wrote „anonymous → 401”, the
proxy redirects first, and a verifier round came back „no” on correct code — the same wording mistake already recorded
for four earlier rounds in /cto's delegation reference.) Name the traps: which half of a two-sentence criterion is not
testable at this step, where a criterion constrains one table and not its neighbour, what "shall
not" requires a test to look for. Do not describe the implementation here.

## Adversarial cases worth your time

Concrete cases, not "think about edge cases". Empty input, duplicates, boundaries, the exact shape
of the threat the criterion exists to stop.

## Ground `/cto` already measured

Anything already checked, stated as a claim to be re-derived independently — never as a given. Say
plainly that a disagreement is a finding, not an error on their part.

## Constraints

Anything beyond the standing contract: out-of-scope criteria belonging to later steps, files this
step must not touch, cleanup expectations.

## Report

What this step's verdict table must cover, and which commands' verbatim output is required.

# 2026-10-30 — A push to main is refused unless the whole suite passed on that commit

**Decision (owner, 2026-10-30, #217).** `npm run ship-check [-- <commit>]` runs every unit test and the whole
Playwright suite, each on a freshly reset local database, on one commit and records a stamp for it in the git
directory (`.git/ship-check/<sha>`). The `pre-push` hook (`scripts/git-hooks/pre-push`) refuses a push to `main` of
`halbrytm/finhub` unless that commit has a stamp, or differs from a stamped commit only in documentation (`.ai/`,
`docs/`, `token-counter.md`). Other branches and the `finhub-work` remote are not gated. The escape hatch is git's
own `--no-verify`, for an emergency, and its use is said in the chat.

**Why.** "Run the whole suite before anything ships" was already /cto's rule and was strengthened on 2026-10-29 after
a renamed button broke another screen's test. On 2026-10-30 it was broken twice more: #179 and #200 went out on their
own suites and left two red tests on `main`, and the „Wpływy” rename broke the plan grid's e2e, which was not in
/cto's hand-picked spec list. The cause is not attention but a model's repeatable misjudgement — a locally
convincing "this change is covered" outweighs one sentence in a long context. A sentence cannot be made more
reliable; a hook does not depend on being remembered. Same principle as the redaction guard and the deny list for
production Supabase commands.

**Cost.** About 20 minutes per batch that ships — the price the rule already set; the hook only removes the option of
skipping it. Documentation-only commits on top of a stamped one need no new run. Reversible: delete the hook file.

**Addendum (owner, 2026-12-14): the analytics run is part of it.** `ship-check` also runs
`tests/e2e/usage.playwright.config.ts` (47 tests, on a reset database), so the stamp covers it. Why: that config is
not part of the main Playwright run, and two of its tests sat red unnoticed from 2026-11 until 2026-12-13
(a switch that became a radio; a cleanup that hit a foreign key). Cost: about 14 minutes more per run. The stage is
in `scripts/ship-check/run.sh`; `tests/ship-check/run.test.ts` guards that it runs after a reset and withholds the stamp.

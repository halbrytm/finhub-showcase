# 2026-09-16 — Application stack deliberately not decided yet

**Decision.** Deferred until the Enable Banking coverage report exists. `AGENTS.md` and
`.ai/pm.config.json` reflect that: no validation commands, no application dependencies.

**Why.** The open question from the braindump — build everything locally versus lean on a
cloud backend such as Supabase — depends on how much data actually arrives through the API,
how often consent has to be renewed, and how much has to be entered by hand. Deciding now
would be guessing, and the database is a one-way door.

**Cost.** `.ai/pm.config.json` has no validation commands, so `pm-spec` has nothing to
verify against until the stack lands. Acceptable while no application code exists; it must
be filled in before the first feature spec.

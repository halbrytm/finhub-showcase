# 2026-09-21 — A run always records what it did, and a failure is contained to one bank

**Decision.** `sync_runs.status` is exactly `running`, `completed`, `failed`, `abandoned`, enforced
by a `check` constraint in the database. `finishRun` is always reached, so a run is never left
recorded as `running` by a throw. A run whose worker is killed outright — which writes nothing, so
nothing else can ever correct it — is marked `abandoned` by the next run. And each connection's
whole processing is isolated, thrown errors included, so one bank failing never costs the other
bank its sync.

**Why the vocabulary lives in the database.** A union type in TypeScript is a convention the
application has to remember. This project's rule is that a constraint whose violation must be
impossible belongs in Postgres (2026-09-19, the access budget), and a status is written from the
Edge Function today, from a local trigger since this step, and from whatever comes next.

**Why `abandoned` needs a threshold, and why the number is a placeholder.** The row can only be
corrected by a later run, and only by time, because the process that would have corrected it is the
one that died. Fifteen minutes is a conservative guess: **nobody here knows Supabase's Edge Function
wall-clock limit on the free plan**, and inventing one and then treating it as measured is how a
number becomes folklore. It is named, commented as a placeholder, and on `.ai/handoff.md` to be
replaced by a measurement.

**The defect verification found, and what it says about fixing failures.** The isolation worked, and
it exposed something underneath: a page durably stored, followed by a resume-state write that
throws, was reported as `pages_fetched = 0`. Before this step that throw killed the whole run and
recorded nothing, so the wrong number had never had a chance to appear. **A run that did work and
reports none is indistinguishable from a bank with nothing to send** — the exact shape this project
keeps being bitten by. The count is now accumulated as each page is stored rather than read off a
return value that a throw prevents.

→ ZASADA: naprawiając awarię, która dotąd wszystko zatrzymywała, spodziewaj się, że odsłoni błędy w
kodzie, do którego przedtem nic nie docierało. Nie są nowe — przestały być zasłonięte.

**Found by the implementer, not by the brief:** AC16 had never been implemented in any step.
`bank_connections.last_successful_sync_at` was read by the sync-window calculation from step 1.4
onward and written nowhere, so every run computed its window from a column that was always null. It
is a criterion this step was on the hook for, and nothing in `/cto`'s decision list mentioned it.

**Cost accepted.** Two writes — the abandon sweep and the successful-sync timestamp — are plain
functions in the Edge Function rather than injected ports, so neither is reachable through
`runSync`'s pure orchestration and both are only testable end to end. This departs from step 1.6's
precedent deliberately: that decision objects to a port that can be **silently omitted**, and these
are unconditional calls on the only real path. The verifier confirmed both are testable end to end,
which is what made the trade acceptable rather than merely convenient.

# 2026-09-23 — "Nothing to do" is its own status, and a recovered connection stops showing red

**Decision.** `sync_runs.status` gains a fifth value, `nothing_synced`: the run finished, nothing
failed, and no connection was synced successfully — none were considered, or the access budget
refused every one. `completed` now requires at least one connection synced. And a connection's
successful sync clears its `last_error` and `last_error_at` in the same update that moves
`last_successful_sync_at` forward.

**Why.** The first production run skipped the only connection (a stale `expired`) and reported
`completed, pages=0, accesses=0`. On a schedule that is a green run twice a day and no data,
indefinitely — the failure shape this project has paid for most. `/cto` specified that behaviour in
step 1.7's brief (D1.7-A) and it was wrong: "nothing to do" and "nothing was done" must not share a
status with "done". The same run left a transport error on a connection that the next run synced
cleanly; an indicator that stays red after recovery teaches the owner to stop reading it.

**Rejected: `failed` for the zero case.** It would be loud, but it conflates "the bank errored" with
"the consent needs renewing" — different causes, different actions. **Rejected: keeping
`last_error` and letting the UI compare its timestamp with the last success.** The row should say
what is true on its own; the history of errors is in `sync_runs` and `raw_payloads`.

**Deliberately not covered:** a run where one connection synced and another was refused by the
budget is still `completed`. The refused one is visible per connection, by its
`last_successful_sync_at` not moving. Revisit when Orbita makes two connections real.

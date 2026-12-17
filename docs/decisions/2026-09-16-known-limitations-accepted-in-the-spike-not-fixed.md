# 2026-09-16 — Known limitations accepted in the spike, not fixed

**Decision.** Two spots still assume a key name: `extract_accounts()` looks for `uid`, and the
console printout during the `session` step matches account attributes case-sensitively. Left
as they are.

**Why.** Both fail loudly rather than silently — `pull` exits with "No accounts found, inspect
manually" — and the raw response is always on disk next to them. The report, which is the part
that produces conclusions, no longer guesses anything. Hardening throwaway code past the point
where it fails safely is how a spike turns into an application nobody chose to build.

**Cost.** If Enable Banking names the account identifier something other than `uid`, the first
`pull` stops with an error and needs a one-line change. Cheap and visible.

# 2026-10-14 — The list's whole-history search matches text in the database (`pg_trgm` + `unaccent`)

**Decision.** Package 3's search (spec `.ai/specs/2026-10-13-transaction-list.md` §4.8) does not read the whole
history into the application on every search. The database answers one question only — which visible
transactions' merchant, bank description or comment contains the folded text — through a folded search
expression with a `pg_trgm` GIN index (`unaccent` for diacritics, `ł`→`l` as `foldForSearch`). Filters, counts and
sums stay in `_shared` over the matched rows (AGENTS.md conventions), read with only the columns the rules need.
A test pins the SQL folding to `foldForSearch`. One forward migration; the owner runs it before the app is pushed.
The owner agreed 2026-10-14.

**Why.** Spec §5 set a 1.0 s threshold for the read-everything path and left the SQL path as the fallback. Measured
on production 2026-10-14 from the owner's browser session (timings only): auth alone ~230–300 ms per request; one
month's `wiersze` ~350–650 ms, mostly fixed round trips; ten months sequential 3.9–5.2 s, parallel 1.5 s. The
whole-history path was estimated, not measured, at ~0.9–1.1 s today, and it grows with the whole history. A
throwaway local benchmark (3 000 → 30 000 synthetic rows, separate database, dropped) put the indexed match at
0.3–3.9 ms at every size; what grows is the number of matches to send for the sums (a common merchant: 250 → 2 500).

**Cost and reversibility.** One extension pair and one index; reversible by a forward migration that drops them. If a
very broad search ever makes the count/sum line slow at ~10× today's history, the sum can move into SQL, or —
the owner's product fallback, 2026-10-14 — the result can show the last 12 months first and extend to older years on
a tap (searches deep into history are rare). Rejected: Postgres full-text search (matches whole words, no Polish
dictionary in core, so "bied" would not find "Biedronka").

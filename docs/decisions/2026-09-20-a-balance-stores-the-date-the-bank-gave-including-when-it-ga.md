# 2026-09-20 — A balance stores the date the bank gave, including when it gave none

**Decision.** `public.balances.reference_date` becomes nullable. The sync stores the bank's own
`reference_date` verbatim when the response carries one and `null` when it does not. It never
substitutes the date of the fetch, or any other date.

**Why.** AC33 says the sync stores a balance "with the date the bank reported it", and the schema
written at step 1.1 made that column `not null` — an assumption, not a measurement. The measurement
disagrees. Of the three real balance responses the Python spike captured on 2026-09-16
(`GET /accounts/{uid}/balances`, HTTP 200), **both Lazur accounts return `reference_date: null` and
`last_change_date_time: null`; the Orbita account returns a `reference_date`.** So there is no date
to store for the bank this product actually runs on.

The alternative was to write the date of the fetch. It is what most implementations would do, it
keeps the `not null`, and it is wrong in a specific way that matters here: it records, as the bank's
own word, a date the bank never gave. This is a personal-finance app whose owner will read "stan na
20.09" as a statement about his account at the bank, not about when a job last ran. `fetched_at`
already answers "when did we ask", to the second and honestly, so nothing is lost by leaving the
other column empty — and a reader that must handle `null` is a reader that cannot mistake the two.

This is R04 again, one table over. R04 says which date field is usable is per bank, not global, and
was learned on transactions; the same asymmetry turns out to hold for balances, with the banks the
other way round — Orbita fills the date here, Lazur does not.

**Cost.** Every future reader of a balance handles a null date. One forward-only migration, on a
table that was empty in every environment.

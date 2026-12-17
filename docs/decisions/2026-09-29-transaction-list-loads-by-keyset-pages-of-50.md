# 2026-09-29 — The transaction list loads in keyset pages of 50; Home loads its two days whole

**Decision.** Transakcje (endless scroll) asks for 50 rows at a time, ordered by
`transaction_date_resolved desc, id desc`, and asks for the next 50 **after the last row it has**
(keyset: `where (transaction_date_resolved, id) < (last_date, last_id)`), not by page number or
offset. It asks when the user is about 15 rows from the end, so the next page is usually there
before it is needed. Home's list (Dziś + Wczoraj) is bounded by date and loads whole, no paging.
An index on `(transaction_date_resolved desc, id desc)` comes with the screen's migration.

**Why.** Volume is small — ~1250 rows for nine months of 2026, ~1700 a year — so the choice is about
correctness, not speed. Offset paging breaks exactly here: a sync that lands while the user scrolls
inserts rows at the top and shifts every offset, so a row is shown twice or skipped. A keyset
cursor does not move when rows are added above it. 50 rows is a few phone screens: one request on
open, rarely a second. Loading the whole year at once (~1 MB) would also work today; paging is
chosen because it costs nothing extra now and never needs revisiting.

**Cost.** "Jump to month X" needs its own query (a date filter, same ordering), not a page number.
Reversible: a front-end concern plus one index.

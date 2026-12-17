# 2026-09-24 — A joined transaction takes its own spreadsheet row's category, not its merchant's majority

**Decision.** In the history import (steps 3.2–3.4), a stored transaction joined 1:1 to a spreadsheet
row is categorised with **that row's** category. Merchant→category pairs (AC23/AC24) fill only the
transactions still empty afterwards. Both record `category_source = 'import'`. Rows with an empty
`#Rachunek` — the owner's hand-entered cash payments (owner, 2026-09-24) — are excluded from the join
and counted on their own line.

**Why.** Spec §13 #2 calls the 1095 joined transactions "already labelled". Routing them through the
majority pair would overwrite the owner's explicit per-transaction label wherever a merchant carries
several categories — 35 of 356 merchant keys do (AC24's own measurement) — e.g. every Allegro
purchase becoming whichever category Allegro had most often. AC38's text ("apply them to every stored
transaction whose category is empty") still holds literally: joined transactions are no longer empty
when the pairs are applied. Cash rows cannot match a bank transaction, but joined on (date, amount)
alone they could collide with one by chance and mis-label it.

**Owner, 2026-09-24, after the step 3.2–3.4 verifier showed this contradicted AC38 as written:**
"my spreadsheet is the best source of truth for the category of every transaction; reflect it as
faithfully as possible, even if the spec has to be corrected." AC38 amended accordingly. /cto had
first taken this call alone — it changed an acceptance criterion, which is the owner's.

**Rejected.** Pairs for everything, as the spec's plan reads — loses information the owner already
gave. **Cost:** the joined transactions' categories no longer equal what the merchant table predicts,
so AC38's count and the pair table do not reconcile by simple arithmetic; the report prints both counts.

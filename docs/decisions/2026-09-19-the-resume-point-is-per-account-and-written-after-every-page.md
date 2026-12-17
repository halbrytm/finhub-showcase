# 2026-09-19 — The resume point is per account, and written after every page

**Decision.** `public.accounts` carries `resume_continuation_key` and `resume_date_from`, paired by
a check constraint so one can never be set without the other. The pair is written **after every page
that is durably stored**, not once when the chain ends, and cleared when a chain completes.

**Why per account, not per connection.** The page chain is per account
(`GET /accounts/{uid}/transactions`). One key per connection cannot express "account 2 is mid-chain,
account 3 has not started", so a connection with three accounts would have to resume or restart all
of them together. `.ai/handoff.md` had guessed `bank_connections`; the guess was wrong and is
corrected here.

**Why `date_from` travels with the key.** Every page request sends both, and the window moves
between runs — widest on a connection's first run, a seven-day overlap after. A key stored without
the window it was issued against cannot be replayed.

**Why after every page.** The first implementation wrote the resume point only when the chain
returned, which covers every failure the code *handles* and none of the failures where the process
simply stops. An Edge Function worker has a wall-clock limit. The first real run asks for 730 days
of history — precisely the run most likely to exceed it. Killed mid-chain, nothing would have been
written; the next run would restart from page 0, re-fetch and re-store pages already on disk, and
spend one of four daily accesses doing it. Four failures a day, forever, with "no data arrives" as
the only symptom. AC40 says "the continuation key it had **reached**", and reached means reached.

**Cost.** One small UPDATE per page. Against a dozen pages a run, not worth optimising away.

→ ZASADA: „zapiszemy stan na końcu" zakłada, że koniec nastąpi. Wszystko, co można ubić w środku,
  musi zapisywać stan po drodze — inaczej najdłuższa operacja jest tą, która nigdy się nie zapisze.

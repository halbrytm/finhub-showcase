# 2026-09-17 — Categorisation is a lookup table, not a rule engine

**Decision.** FinHub categorises by one mechanism: a **merchant → category table**, built from the
owner's own five years of categorisations. No rule engine, no conditions, no priorities, no AI.

**Why — measured, not argued.** 1696 labelled transactions, trained on the first 75% by date, tested
on the last 427. Every field a rule could narrow on made the result *worse*:

| key | matched | correct when matched | auto-categorised |
|---|---|---|---|
| **merchant alone** | 70.3% | 86.3% | **60.7%** |
| + operation type | 68.1% | 87.6% | 59.7% |
| + account | 68.9% | 87.4% | 60.2% |
| + amount band | 63.9% | 88.3% | 56.4% |
| + operation type + amount band | 60.7% | 89.6% | 54.3% |

Precision rises and coverage collapses — a narrower key describes the past better and matches the
future less often. The ceiling was small anyway: 62 merchants (12% of the list) are ambiguous, they
carry 32% of volume, and majority-vote is wrong on only 7.2% of all transactions.

**What it removes from the build:** the condition editor, live preview, conflict warnings, priority
ordering and reordering, the whole Reguły screen, and the precedence logic. That was the largest and
most complex part of the first slice.

**Cost.** Roughly 8 transactions a week stay manual forever, because ~30% of each month comes from a
merchant never seen before — 335 of 533 merchants over 12 months appeared exactly once. No mechanism
fixes that; only time does.

→ ZASADA: zanim zaprojektujesz mechanizm, zmierz, czy on w ogóle pomaga. Tu każdy dodatkowy warunek
pogarszał wynik — a bez pomiaru zbudowalibyśmy najbardziej skomplikowaną część aplikacji po nic.

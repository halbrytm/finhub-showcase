# 2026-09-20 — A port that can be omitted is a feature that can vanish silently

**Decision.** `SyncRunPorts.fetchBalances`, `SyncRunPorts.storeAccountBalances` and
`AccountToSync.product` are **required** members, not optional ones. There is no configuration of
`runSync`'s ports in which the balances step is skipped.

**Why.** The first implementation of step 1.6 made all three optional, so that test fixtures written
before the step would still compile; `runSync` then skipped balances entirely when a caller supplied
neither port. Nothing about that is visible at runtime: no error, no log, no partial write. The only
symptom is balances that stop arriving, which looks exactly like a bank that returned none.

This project has already paid for that failure shape three times in four days — a caller gate that
silently refused every caller including the genuine one, a bootstrap sweep that silently expired the
owner's working bank connection, and a test suite that stayed green while damaging real data. Every
one of them was found by someone running the real thing afterwards and reading the numbers, never by
a test. A required member turns the same mistake into a compile error, which is the cheapest place
in the whole system to find it.

**The general rule, because it is bigger than this port:** when a choice is available between a
failure that stops the work and a failure that continues quietly, take the one that stops. And do
not let test fixtures dictate the shape of a production contract — the tests follow the code. Here
the tests were the verifier's to update, and updating them was the correct, cheap outcome.

**Cost.** Five type errors in fixtures that the verifier then fixed, and which strengthened the
assertions they touched: exact ordered call paths now, where three of them previously asserted only
a count.

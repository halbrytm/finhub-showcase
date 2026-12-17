# 2026-09-19 — The merchant is the counterparty, and the description is only the fallback

**Decision.** For Lazur, a transaction's merchant is the counterparty name — `creditor.name` on a
debit, `debtor.name` on a credit — and `remittance_information[0]` only when no counterparty is
given. AC8 was amended accordingly; §7.2's table now says the same. The owner took the decision
after reading his own data; `/cto` measured it.

**Why the original rule was wrong.** It said the merchant is always `remittance_information[0]`.
For a card purchase that element *is* the merchant. For a transfer it is **the title the payer
typed**, so the app stored things like a dinner reminder as a merchant name, and every payment to
one recipient became a different merchant whenever the title carried an invoice number. The
counterparty was in the payload the whole time, in its own field, unread.

**Measured** over the 1239 in-window transactions of the first real sync, and the split has no grey
zone: 874 card purchases carry **no** counterparty name; all 316 transfers, BLIK and parking
payments carry **one**. Among the 38 counterparties paid more than once, the description yields 83
distinct merchant keys and the counterparty yields 38 — two recipients alone produced 8 and 9 keys
across 9 transactions each. One-off merchant keys across the whole window fall from 260 to 225.

**The smaller number is not the point.** The improvement in auto-categorisation is about six per
cent, because transfers are a quarter of all transactions. The improvement in *truthfulness* is on
316 rows that would otherwise have shown a transfer title where a payee belongs — not a worse
guess, simply wrong.

**What it cost to fix, and why that is the interesting part.** Nothing. The 1239 transactions were
re-derived from raw pages already on disk, with no call to the bank. That is the 2026-09-17
"fetch wide, keep the raw response forever" decision paying for itself the first time it was tested:
a mapper can be wrong and the fix costs a re-parse rather than a re-authorisation and four days of
rationed API calls.

→ ZASADA: pole, którego nie czytasz, nie istnieje w twoim modelu świata. Zanim uznasz, że danych
  brakuje, sprawdź, czy tylko ich nie pomijasz.

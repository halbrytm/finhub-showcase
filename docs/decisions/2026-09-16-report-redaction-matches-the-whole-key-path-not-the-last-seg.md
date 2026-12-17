# 2026-09-16 — Report redaction matches the whole key path, not the last segment

**Decision.** `redact_leaf()` in the spike tests the entire dotted path against the keyword
list. Keywords extended with bban, identification, pan, card, holder, email, phone.

**Why.** Leaf-only matching was my instruction and it was wrong. Verified: a transaction
carrying `debtorAccount.other.value` or `debtorAccount.bban` printed a full 26-digit account
number verbatim in `report.md`, and `cardTransaction.pan` printed the card number, because
none of those leaf names is itself a keyword. The report is a file that may well get pasted
into a chat or an issue.

**Cost.** Over-redaction: a counterparty account's currency now prints as `string(len=3)`
instead of `PLN`. Irrelevant — the transaction's own currency is unaffected. The regression
test asserts both halves: identifiers redacted, amounts/dates/MCC still readable.

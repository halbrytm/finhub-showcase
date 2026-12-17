# 2026-09-16 — The two banks share almost no fields; normalisation is not optional

**Decision.** The application will carry an explicit per-bank mapping layer between the raw
Enable Banking response and its own transaction model, and will treat only a small core of
fields as guaranteed. Recorded now, before any schema is designed, because the temptation
after seeing one bank is to model that bank.

**Why.** The spike pulled both banks on 2026-09-16. Fields that are populated on 100% of one
bank's transactions are populated on 0% of the other's, in both directions:

| field | Lazur | Orbita |
|---|---|---|
| `transaction_id` | 100% | **0%** |
| `transaction_date` | 100% | **0%** |
| `value_date` | **0%** | 100% |
| `bank_transaction_code.code` | **0%** | 100% |
| `exchange_rate` | **0%** | 83% |
| `creditor.name` | 22% / 0% (card) | 83% |
| `balance_after_transaction` | 100% (current) | **0%** |
| balance types | ITBD + ITAV | ITAV only |
| `remittance_information` | 2 elements | 1 element |

Populated on 100% of both: `booking_date`, `credit_debit_indicator`, `transaction_amount`
(amount + currency), `remittance_information`, `status`, `entry_reference`. That six-field
intersection is the only thing the model may assume.

Consequences that follow directly: the dedup key must be `entry_reference`, because
`transaction_id` does not exist at Orbita; the transaction date must be resolved per bank
(`transaction_date` at Lazur, `value_date` at Orbita, `booking_date` as the common fallback);
and merchant extraction differs per bank — parsed from the description at Lazur, taken from
`creditor.name` at Orbita.

**Cost.** A mapping layer per institution, and a new bank is real work rather than a config
line. Unavoidable: the alternative is a model that silently loses data from whichever bank
was not the one it was designed against.

→ ZASADA: two integrations of the same standard tell you what the standard guarantees. One
tells you what one vendor happens to do, and you will mistake it for the standard.

# 2026-09-16 — The coverage report is computed from observed keys, not expected ones

**Decision.** The spike's report enumerates every JSON key path that actually appears in the
pulled transactions, with its fill rate, and presents that as the primary output. The list of
fields we hoped to find is a secondary index into it, matched case- and separator-insensitively
(`bookingDate`, `booking_date` and `BookingDate` all match one candidate).

**Why.** The first implementation checked for a hardcoded list of snake_case field names and
reported 0% on a miss. Verified by running it against a synthetic fixture using Berlin Group
camelCase naming: two fully-populated transactions produced `0.0%` on all fourteen fields,
`booking dates None .. None`, and `None: None None` for the balance. A report like that cannot
distinguish "the bank does not send this" from "our guess was wrong", and the owner — who does
not read code — would have taken it at face value and shaped categorisation around it.

**Cost.** More code than a fixed checklist, and the report is longer. Both worth it.

→ ZASADA: a diagnostic report describes what it found, not whether it found what it expected.
A checklist of expectations shows zeros when you were wrong in exactly the same way it shows
zeros when the data is genuinely missing.

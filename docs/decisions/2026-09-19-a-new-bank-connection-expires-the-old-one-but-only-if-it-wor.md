# 2026-09-19 — A new bank connection expires the old one, but only if it works

**Decision.** When the bootstrap writes a connection for an institution that already has one, it
sets that institution's other `active` connections to `expired` — in the same transaction, after
the insert, **and only when the new connection's own status is `active`**.

**Why the sweep.** `bank_connections.eb_session_id` is unique, so re-authorising a bank creates a
new row rather than updating the old one. Two `active` rows for Lazur would make every later sync
call Lazur twice: two of the four daily PSD2 accesses spent on one bank, which is the allowance
step 1.3 exists to protect.

**Why the guard.** Without it, a re-authorisation that came back anything other than `AUTHORIZED`
would expire a working connection and replace it with a rejected one. The sync then skips that bank
(AC17) and the only symptom is data quietly not arriving — the failure the owner notices last, and
the one the visible sync timestamp exists to catch. The first implementation had the sweep
unconditional and before the insert; that was /cto's brief being under-specified, not the
implementer's error, and it was caught by reading the diff rather than by a test, because no
acceptance criterion covers this behaviour at all.

**Cost.** A behaviour step 1.4's sync now depends on, which no acceptance criterion states. It is
here because a decision that lives only in a code comment is a decision nobody finds.

→ ZASADA: "zastąp stare nowym" prawie zawsze ma niewypowiedziany warunek — *o ile nowe działa*.
Bez niego każda próba odnowienia jest jednocześnie ryzykiem utraty tego, co działało.

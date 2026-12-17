# 2026-09-18 — Access is a membership row, not the word "authenticated"

**Decision.** Every RLS policy on the eight household tables reads one predicate,
`public.is_household_member()`, which is true only when the caller has a row in
`public.household_members`. That table is written out of band as `postgres`; no application role
can insert into it, so nobody can provision themselves. Sign-up stays closed on top of this
(AC39), but the policies no longer depend on it being closed.

**Why.** AC27 says a *provisioned* household user, not a *registered* one. The obvious
implementation — `to authenticated` — makes "may read two people's complete financial history"
identical to "managed to create an account". That is one flipped dashboard setting away from an
exposure, and the setting lives outside the repository where no migration and no test can see it.
A membership row is checked in the database, is replayed by `db:reset`, and is testable.

**Cost.** One manual `INSERT` per account, once, and a ninth table that §6 of the spec does not
list. If nobody inserts the row the app shows an empty screen — a loud, correct failure rather
than a quiet permissive one.

→ ZASADA: kontrola dostępu ma zależeć od czegoś, co da się odtworzyć z repozytorium. Ustawienie
w cudzym panelu nie przechodzi przez `db:reset`, nie przechodzi przez code review i nikt nie
zauważy, kiedy się zmieni.

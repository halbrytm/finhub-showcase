# 2026-09-17 — Two users on shared household data, and sign-up must be closed

**Decision.** The owner and Ewa both get full view and edit access from day one, on shared data.
Self-service sign-up is disabled and both accounts are provisioned out of band.

**Why.** The household's bank accounts are shared — Ewa has no separate accounts to sync, and the
one exception (Sosna Bank) is outside PSD2 and manual anyway. So this is an access question, not a
data-model question. The closed sign-up is the part that is easy to miss: "authenticated user sees
everything" plus Supabase Auth's default means anyone who registers reads two people's complete
financial history.

**Cost.** `AGENTS.md` still says "Single user (the owner)" and must be corrected before an agent
reads it as law.

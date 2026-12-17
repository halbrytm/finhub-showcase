# 2026-10-28 — Login rate limit counted against Vercel's address: accepted, not wired

**Decision (owner, 2026-10-28, #87).** Hosted Supabase Auth counts a server-side sign-in call against the calling
server's IP (https://supabase.com/docs/guides/auth/rate-limits). FinHub signs in from a Vercel server action, so every
visitor shares one limit. This is accepted as it is. The visitor's IP is not forwarded (`Sb-Forwarded-For`).

**Why.** The exposure is availability only: a stranger hammering `/login` can exhaust the shared limit and lock the owner
and Ewa out of signing in until it resets. It grants no access, because a sign-in still needs the password and TOTP
(`aal2`), sign-up is closed, and access is a `household_members` row. Sessions refresh by themselves, so members rarely
sign in at all. Forwarding the IP needs a high-privilege Supabase secret key in Vercel's environment and a project
setting. That trades a temporary lockout of two people for a key whose leak from Vercel would open the database.

**Cost and reversal.** If a lockout ever happens, wire it then: add the secret key on Vercel, send `Sb-Forwarded-For`
from the sign-in action, enable the project setting. Found while verifying #62
(`.ai/archive/review/tooling-64-login-62.verdict.md`, AC4).

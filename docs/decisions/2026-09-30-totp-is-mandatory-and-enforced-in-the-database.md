# 2026-09-30 — TOTP is mandatory and enforced by the database; GoTrue's code tolerance is accepted

**Decision.** Sign-in is e-mail + password, then a TOTP code, for every member (job 1 AC3, AC3a,
S5). A member without a factor enrols on first sign-in (button with the `otpauth://` link, the
secret to copy into 1Password, a QR for a computer). The database, not the app, is what refuses a
session below `aal2`: `is_household_member()` — the one predicate every RLS policy reads — and the
`household_members_select_own` policy both require the JWT's `aal` claim to be `aal2`
(migrations `20260930120000`, `20260930130000`). Codes are checked by Supabase's GoTrue; we accept
its behaviour as measured: a code from the previous 30-second window is accepted, and the same
code is accepted twice (step 1.2 verifier, 2026-09-30).

**Why.** Email codes or links were rejected: the built-in mail service has a fixed rate limit
(dashboard, 2026-09-26) and they make the mailbox the only key. A TOTP step enforced only by the
screens is bypassed by one direct PostgREST call with a password-only token; in the database it
cannot be. Replay and the one-window tolerance cannot be changed from our side — the client API
takes a factor id and a code only (`@supabase/auth-js` `MFAVerifyTOTPParamFields`) and GoTrue holds
the secret — and exploiting them needs the password plus a code seen within about a minute.

**Cost.** Every test acting as a member must reach `aal2` (`tests/rls/support.ts` `become()`
defaults to it; tests of the refusal pass `aal1`). The first sign-in on an account binds whoever
holds its password, so both members enrol right after the first production deploy. A lost
authenticator needs the factor deleted out of band as `postgres`. Reversible: two migrations and
the enrolment screen.

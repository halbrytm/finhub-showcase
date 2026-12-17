# 2026-09-18 — `[auth.email] enable_signup` is not a sign-up flag, and it locked both users out

**Decision.** In `supabase/config.toml`, sign-up is closed with `[auth] enable_signup = false`
alone. `[auth.email] enable_signup` stays `true`, with a comment on the line saying why.

**Why.** The Supabase CLI maps `[auth.email] enable_signup` to `GOTRUE_EXTERNAL_EMAIL_ENABLED`,
which switches off the email provider entirely — sign-in included. Read against the running
container on 2026-09-18, and confirmed behaviourally: with it false, an account provisioned
through the admin API exactly as D14 prescribes answers `422 email_provider_disabled` on
sign-in, while `[auth] enable_signup = false` already produced the `signup_disabled` refusal
AC39 asks for. Setting both would have shipped an application whose only two users cannot log in,
and the config file reads as though it were correct.

**How it was caught, which is the part worth keeping.** The implementing agent set both flags and
reported AC39 satisfied, truthfully, against the config file. A separate agent wrote the test from
the criterion's own words — over HTTP, against the running auth service — and it failed. A test
that had asserted the config string would have passed and the defect would have reached the first
real login.

**Second trap, same afternoon.** `supabase db reset` restarts the containers but does not recreate
them, so an auth config change never lands. `npm run db:restart` (`supabase stop && supabase
start`) exists for that; step 1.1's own verify command would otherwise have read a stale container
and said nothing.

→ ZASADA: testuj zachowanie, nie ustawienie. Ustawienie mówi, co ktoś zamierzał; zachowanie mówi,
co system robi, a nazwa flagi bywa kłamstwem.

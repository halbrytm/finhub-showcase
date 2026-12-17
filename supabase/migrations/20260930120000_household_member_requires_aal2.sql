-- Step 1.2 of .ai/specs/2026-09-29-job1-close-the-month.md (AC3b, S5): a
-- session that has not passed a TOTP check gets no household data and can
-- make no household write, whatever the client sends.
--
-- WHY IN THE DATABASE. A TOTP step that only the UI enforces is bypassed by
-- one direct API call: anyone who knows a member's password can sign in
-- through GoTrue, read the `access_token` out of the response and call
-- PostgREST with it, never seeing a login screen. Every RLS policy on every
-- household table already reads this one predicate (D-A, docs/decisions.md
-- 2026-09-18), so tightening it here closes that path everywhere at once,
-- for every table added later, without touching a single policy.
--
-- HOW. GoTrue puts the session's assurance level in the JWT as the `aal`
-- claim: `aal1` after a password, `aal2` once a TOTP factor has been
-- verified in that session. PostgREST exposes the verified claims to
-- Postgres as the `request.jwt.claims` setting, which `auth.jwt()` reads.
-- The predicate is now "is a member AND the session is aal2".
--
-- WHAT DOES NOT CHANGE. It stays `security definer` with `search_path = ''`
-- and schema-qualified names, for the reason in the initial migration. Its
-- privileges are restated exactly as they were: revoked from public, anon
-- and service_role, executable by authenticated. The service role (the
-- sync) does not use this predicate: it bypasses RLS, and it could not call
-- the function anyway, so AC3b leaves it untouched.
--
-- WHAT IT COSTS. A caller with no `aal` claim at all (no JWT, or a token
-- issued before GoTrue emitted the claim) is refused. `coalesce` makes that
-- an outright `false`, not a null, so a caller that reads the function's
-- value directly gets a boolean, as before.
--
-- `household_members_select_own` does not read this function: a signed-in
-- user can still see their own membership row below aal2. That is
-- deliberate; it holds a user id and a date, and no household data.

create or replace function public.is_household_member()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select
    coalesce((auth.jwt() ->> 'aal') = 'aal2', false)
    and exists (
      select 1
      from public.household_members
      where household_members.user_id = auth.uid()
    );
$$;

-- `create or replace` keeps the privileges of the existing function, but the
-- grants are part of this function's contract (tests/rls/household-access
-- asserts them), so they are stated again rather than relied on.
revoke all on function public.is_household_member() from public, anon, service_role;
grant execute on function public.is_household_member() to authenticated;

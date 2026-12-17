-- Step 1.2 of .ai/specs/2026-09-29-job1-close-the-month.md, second round (AC3b): the last
-- readable household table below aal2.
--
-- 20260930120000 made `is_household_member()` require an `aal2` session, which closes every
-- policy that calls it. `household_members_select_own` does not call it: it reads
-- `user_id = auth.uid()` directly, so a password-only (`aal1`) token, and a signed token with no
-- `aal` claim at all, could still read the caller's own membership row through PostgREST. That
-- row holds a user id and a date, not household data, and the earlier migration left it open on
-- purpose. The verifier's ruling is that AC3b says "no household table", and this is one, so it
-- is closed too. The comment at the end of 20260930120000 saying the opposite is superseded by
-- this file; that migration is already applied and is not edited.
--
-- The policy repeats the `aal` test inline instead of calling `is_household_member()`. That
-- function is a security definer that reads this very table; a policy on the table calling it
-- would make the two depend on each other. Kept independent, each is a plain, readable rule.
--
-- Nothing in the application reads this table below `aal2`: `src/lib/auth/session.ts` asks the
-- `is_household_member` RPC and only after the code step. The only other reader is
-- `scripts/local-archive`, which connects as `postgres` and is not subject to RLS. Grants are
-- unchanged (select for authenticated, nothing else), and there is still no write policy.

drop policy household_members_select_own on public.household_members;

create policy household_members_select_own
  on public.household_members
  for select
  to authenticated
  using (
    coalesce((auth.jwt() ->> 'aal') = 'aal2', false)
    and user_id = auth.uid()
  );

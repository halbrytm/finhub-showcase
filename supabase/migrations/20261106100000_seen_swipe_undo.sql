-- Swipe right = "Widziane", with Cofnij (card #230, frame HM4; .ai/design/hm4-swipe-seen.md): the database
-- side. A swipe on a row that is new to the member inserts the same `transaction_cleared` row opening the
-- details inserts (`src/lib/seen/clear-on-open.ts`); Cofnij must take back that one mark, for the signed-in
-- member, and nothing else. Until now no application role could delete from `transaction_cleared`.
--
-- WHY A POLICY AND A GRANT, NOT A SECURITY DEFINER FUNCTION. The neighbours of this table (`member_seen`,
-- `open_app()`, the manual-balance RPCs of 20261031120000) are own-row policies plus `security invoker`
-- functions, and tests/rls/household-access.test.ts allows exactly one definer function that an
-- authenticated caller can execute (`is_household_member()`). So the delete is a grant and a `for delete`
-- policy, and the function below is `security invoker`: RLS applies to its write exactly as to a direct one.
--
-- WHAT THE DELETE POLICY ALLOWS. A row of the signed-in member (`user_id = auth.uid()`), who is still a
-- member with a TOTP session (`is_household_member()`, aal2), and only while the mark is younger than one
-- minute (`cleared_at > now() - interval '1 minute'`). The toast offers Cofnij for 4 seconds; the minute is
-- for a slow network and a retry. A mark older than that -- one made by opening the details yesterday --
-- cannot be deleted by any path, direct or through the function. The table has no key of its own: a
-- member's mark on a transaction is `(user_id, transaction_id)`, so "this swipe's mark" is identified by
-- the `cleared_at` the insert returned, which the function requires to match exactly.
--
-- WHAT THIS DOES NOT CLOSE. A direct DELETE as `authenticated` removes any of the member's OWN marks younger
-- than a minute -- also one made by opening a details screen 10 seconds ago. That mark is the member's own
-- and removing it only brings their own "new" highlight back; no other member's view depends on it. The
-- function narrows it to the one the swipe made.
--
-- Other roles: `anon` has nothing (never granted); `service_role` keeps its full grant from 20261002100000
-- and is outside the policy (it bypasses RLS, as for every table); `postgres` is the owner.

create policy transaction_cleared_delete_own on public.transaction_cleared
  for delete to authenticated
  using (
    user_id = auth.uid()
    and public.is_household_member()
    and cleared_at > now() - interval '1 minute'
  );

grant delete on public.transaction_cleared to authenticated;

-- Cofnij of a swipe: deletes the caller's mark on `p_transaction_id` whose `cleared_at` is exactly
-- `p_cleared_at` (the value the swipe's insert returned). Returns true when it deleted that mark, false when
-- there was nothing to delete (already undone, replaced, or older than the policy allows). A caller who is
-- not a member with a TOTP session is refused with 42501, as `open_app()` does, and not answered with a
-- silent false.
create function public.undo_seen_mark(p_transaction_id uuid, p_cleared_at timestamptz)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_deleted integer;
begin
  if not public.is_household_member() then
    raise exception 'undo_seen_mark: caller is not a household member with a TOTP session'
      using errcode = '42501';
  end if;

  delete from public.transaction_cleared
  where user_id = auth.uid()
    and transaction_id = p_transaction_id
    and cleared_at = p_cleared_at;

  get diagnostics v_deleted = row_count;
  return v_deleted = 1;
end;
$$;

revoke all on function public.undo_seen_mark(uuid, timestamptz) from public, anon;
grant execute on function public.undo_seen_mark(uuid, timestamptz) to authenticated;

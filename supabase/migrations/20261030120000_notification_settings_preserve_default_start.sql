-- #212 N1/N2: AC8's absent settings row already has large-spend notifications ON.
-- AC17c's moment for a first INSERT at the default threshold (or above it) is
-- therefore the last GLOBAL switch-on, not the time an unrelated setting is saved.
-- A first INSERT below the default threshold is a lowering and starts at now().
-- An OFF insert has no personal moment; a later false -> true still starts at now().
--
-- If the global switch has never been on (or its row is missing), -infinity means
-- no additional member cutoff. notification_settings_effective() still returns
-- null until the global moment is known, then uses that later global moment.
-- Existing settings rows are untouched: their activation history cannot be inferred.
--
-- SECURITY DEFINER is needed to read private.notify_settings during a member's
-- INSERT. The function has an empty search_path and no application EXECUTE grant.
-- It always replaces a supplied stamp, including direct SQL/PostgREST INSERT and
-- UPDATE by an authenticated aal2 member. RLS still limits those writes to the
-- caller's own row; no write RPC is added. service_role and anon still cannot write
-- the table. postgres writes also fire the trigger unless disabled out of band.

create or replace function private.notification_settings_stamp_large_spend_since()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if not new.large_spend then
      new.large_spend_since := null;
    elsif new.large_spend_threshold_minor < (
      select d.large_spend_threshold_minor from public.notification_settings_defaults() as d
    ) then
      new.large_spend_since := now();
    else
      new.large_spend_since := coalesce(
        (select g.enabled_at from private.notify_settings as g),
        '-infinity'::timestamptz
      );
    end if;
  elsif (new.large_spend and not old.large_spend)
     or new.large_spend_threshold_minor < old.large_spend_threshold_minor then
    new.large_spend_since := now();
  else
    new.large_spend_since := old.large_spend_since;
  end if;
  return new;
end;
$$;

revoke all on function private.notification_settings_stamp_large_spend_since()
  from public, anon, authenticated, service_role;

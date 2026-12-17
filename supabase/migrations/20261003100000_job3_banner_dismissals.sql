-- Job 3 step 1.2 (.ai/specs/2026-09-29-job3-trust-the-data.md §4.2, §6; AC5-AC7):
-- the data model behind dismissing a consent-expiry banner.
--
-- banner_dismissals: one row per (member, banner). Own-row, membership + aal2,
-- exactly as member_seen (20261002100000_job2_seen_state.sql). `banner_key` is
-- text by spec, so there is no foreign key; the only key kind is
-- `consent:{connection_id}` and a check holds its shape (lowercase canonical
-- UUID). No delete policy: a dismissal is re-written, not removed.
-- Not logged to activity_log: a view preference, not household data (R20).
--
-- dismiss_banner(): upserts the caller's row. Security invoker, so RLS applies:
-- a non-member's insert is refused.
--
-- force_banner_dismissals_user_id() is its own copy of job 2's
-- force_seen_user_id(), not a reuse: tests/seen-db drops and replays job 2's
-- migration, and a trigger here depending on job 2's function would make that
-- migration impossible to drop without cascading into this table (/cto).

create table public.banner_dismissals (
  user_id uuid not null,
  banner_key text not null
    check (banner_key ~ '^consent:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  level text not null check (level in ('14d', '3d', 'expired')),
  dismissed_at timestamptz not null default now(),
  primary key (user_id, banner_key)
);

alter table public.banner_dismissals enable row level security;

create function public.force_banner_dismissals_user_id()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if current_user = 'authenticated' then
    new.user_id := auth.uid();
  end if;
  return new;
end;
$$;

revoke all on function public.force_banner_dismissals_user_id() from public, anon, authenticated;

create trigger banner_dismissals_force_user_id
  before insert or update on public.banner_dismissals
  for each row execute function public.force_banner_dismissals_user_id();

-- Own row, and still a member with a TOTP session: not weaker than
-- is_household_member() (AGENTS.md).
create policy banner_dismissals_select_own on public.banner_dismissals
  for select to authenticated
  using (user_id = auth.uid() and public.is_household_member());
create policy banner_dismissals_insert_own on public.banner_dismissals
  for insert to authenticated
  with check (user_id = auth.uid() and public.is_household_member());
create policy banner_dismissals_update_own on public.banner_dismissals
  for update to authenticated
  using (user_id = auth.uid() and public.is_household_member())
  with check (user_id = auth.uid() and public.is_household_member());

revoke all on public.banner_dismissals from public, anon, authenticated, service_role;
grant select, insert, update on public.banner_dismissals to authenticated;
grant select, insert, update, delete on public.banner_dismissals to service_role;

create function public.dismiss_banner(p_banner_key text, p_level text)
returns void
language sql
security invoker
set search_path = ''
as $$
  insert into public.banner_dismissals (user_id, banner_key, level)
  values (auth.uid(), p_banner_key, p_level)
  on conflict (user_id, banner_key)
  do update set level = excluded.level, dismissed_at = now();
$$;

revoke all on function public.dismiss_banner(text, text) from public, anon;
grant execute on function public.dismiss_banner(text, text) to authenticated;

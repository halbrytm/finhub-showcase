-- Job 2 step 1.1 (.ai/specs/2026-09-29-job2-stay-current.md §6.1-§6.3, §7):
-- the data model behind "new to me". Satisfies AC4 and AC6 at the database.
--
-- NOT HERE: `transactions.inserted_at` itself. Job 5 pulled it forward
-- (20261001160000_transactions_inserted_at.sql). This migration only GUARDS it.
--
-- 1. inserted_at guard (decided by /cto). "New" is `inserted_at > baseline`, so
--    a member who could choose or move `inserted_at` could backdate a cash
--    entry out of the other member's "new", or future-date it. A caller whose
--    `current_user` is `authenticated` (PostgREST, i.e. a signed-in member)
--    gets `now()` on insert and an exception on an attempted change. The
--    check is `current_user`, not the JWT role: inside a `security definer`
--    function owned by postgres (job 5's `pair_hold()`, the one permitted
--    rewriter, §6.1) `current_user` is `postgres`, so it passes; and
--    `service_role` (the sync, whose upsert never writes the column) is not
--    `authenticated`, so it is unaffected. Trigger names sort after
--    `transactions_force_created_by` and before `transactions_hold_state` /
--    `transactions_month_lock`; it logs nothing.
-- 2. member_seen (§6.2): one row per member, own-row, membership + aal2.
--    Seeded with the migration instant for existing members (AC4).
-- 3. transaction_cleared (§6.2): own-row, same policies.
-- 4. member_profiles (§6.3): readable by members, written out of band.
-- 5. open_app() (§6.2, §7): returns the caller's member_seen row.

-- ---------------------------------------------------------------------------
-- 1. inserted_at guard
-- ---------------------------------------------------------------------------

create function public.guard_transactions_inserted_at()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if current_user = 'authenticated' then
    if tg_op = 'INSERT' then
      new.inserted_at := now();
    elsif new.inserted_at is distinct from old.inserted_at then
      raise exception 'transactions.inserted_at cannot be changed by a signed-in user'
        using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.guard_transactions_inserted_at() from public, anon, authenticated;

create trigger transactions_guard_inserted_at
  before insert or update on public.transactions
  for each row execute function public.guard_transactions_inserted_at();

-- ---------------------------------------------------------------------------
-- Shared: force user_id to the caller for signed-in users only
-- ---------------------------------------------------------------------------

create function public.force_seen_user_id()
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

revoke all on function public.force_seen_user_id() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. member_seen
-- ---------------------------------------------------------------------------

create table public.member_seen (
  user_id uuid primary key,
  seen_at timestamptz not null,
  baseline timestamptz not null
);

-- now() is the transaction start: one instant for every seeded row (AC4).
insert into public.member_seen (user_id, seen_at, baseline)
select user_id, now(), now() from public.household_members;

alter table public.member_seen enable row level security;

create trigger member_seen_force_user_id
  before insert or update on public.member_seen
  for each row execute function public.force_seen_user_id();

-- Own row, and still a member with a TOTP session: not weaker than
-- is_household_member() (AGENTS.md).
create policy member_seen_select_own on public.member_seen
  for select to authenticated
  using (user_id = auth.uid() and public.is_household_member());
create policy member_seen_insert_own on public.member_seen
  for insert to authenticated
  with check (user_id = auth.uid() and public.is_household_member());
create policy member_seen_update_own on public.member_seen
  for update to authenticated
  using (user_id = auth.uid() and public.is_household_member())
  with check (user_id = auth.uid() and public.is_household_member());

revoke all on public.member_seen from public, anon, authenticated, service_role;
grant select, insert, update on public.member_seen to authenticated;
grant select, insert, update, delete on public.member_seen to service_role;

-- ---------------------------------------------------------------------------
-- 3. transaction_cleared
-- ---------------------------------------------------------------------------

create table public.transaction_cleared (
  user_id uuid not null,
  transaction_id uuid not null references public.transactions (id) on delete cascade,
  cleared_at timestamptz not null default now(),
  primary key (user_id, transaction_id)
);

alter table public.transaction_cleared enable row level security;

create trigger transaction_cleared_force_user_id
  before insert or update on public.transaction_cleared
  for each row execute function public.force_seen_user_id();

create policy transaction_cleared_select_own on public.transaction_cleared
  for select to authenticated
  using (user_id = auth.uid() and public.is_household_member());
create policy transaction_cleared_insert_own on public.transaction_cleared
  for insert to authenticated
  with check (user_id = auth.uid() and public.is_household_member());

revoke all on public.transaction_cleared from public, anon, authenticated, service_role;
grant select, insert on public.transaction_cleared to authenticated;
grant select, insert, update, delete on public.transaction_cleared to service_role;

-- ---------------------------------------------------------------------------
-- 4. member_profiles
-- ---------------------------------------------------------------------------

create table public.member_profiles (
  user_id uuid primary key references public.household_members (user_id) on delete cascade,
  display_name text not null
);

alter table public.member_profiles enable row level security;

create policy member_profiles_select_members on public.member_profiles
  for select to authenticated
  using (public.is_household_member());

revoke all on public.member_profiles from public, anon, authenticated, service_role;
grant select on public.member_profiles to authenticated;
grant select on public.member_profiles to service_role;

-- ---------------------------------------------------------------------------
-- 5. open_app()
-- ---------------------------------------------------------------------------

-- Security invoker: RLS applies. It would be a silent no-op for a non-member
-- (the insert would be refused, the update would match nothing), so it checks
-- membership and aal2 first and raises.
create function public.open_app()
returns public.member_seen
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_row public.member_seen;
begin
  if not public.is_household_member() then
    raise exception 'open_app: caller is not a household member with a TOTP session'
      using errcode = '42501';
  end if;

  select * into v_row from public.member_seen where user_id = auth.uid();

  if not found then
    insert into public.member_seen (user_id, seen_at, baseline)
    values (auth.uid(), now(), now())
    returning * into v_row;
    return v_row;
  end if;

  update public.member_seen
  set baseline = case
        when exists (
          select 1 from public.bank_connections c
          where c.status = 'active' and c.last_successful_sync_at > v_row.seen_at
        ) then v_row.seen_at
        else baseline
      end,
      seen_at = now()
  where user_id = auth.uid()
  returning * into v_row;

  return v_row;
end;
$$;

revoke all on function public.open_app() from public, anon;
grant execute on function public.open_app() to authenticated;

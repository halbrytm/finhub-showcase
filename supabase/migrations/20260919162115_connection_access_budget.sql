-- The PSD2 access budget for step 1.3 of
-- .ai/specs/2026-09-16-eb-sync-and-history-import.md (AC15): "the system
-- shall ... refuse to start a run for a connection that already has four
-- recorded accesses strictly inside the preceding 24 hours."
--
-- The rule is enforced in exactly one place, this migration, not copied into
-- TypeScript. AGENTS.md puts domain logic in supabase/functions/_shared/ so
-- one computation over payloads serves both Deno and Node, but this is a
-- data-integrity constraint over stored rows: in TypeScript it is advisory,
-- in the database it is enforced. Recorded in docs/decisions.md.
--
-- Style follows 20260918210515_initial_schema.sql: check constraints
-- instead of enum types, and an explicit revoke-then-grant block for every
-- new object.

-- ---------------------------------------------------------------------------
-- Table
-- ---------------------------------------------------------------------------

-- One row per access actually claimed. A separate table, not a column on
-- sync_runs: AC15 counts per connection, across runs, over a rolling
-- 24-hour window, and a jsonb blob per run (sync_runs.connection_outcomes)
-- cannot answer "how many in the last 24 hours" without reading every run
-- ever recorded.
create table public.connection_accesses (
  id uuid not null default gen_random_uuid() primary key,
  connection_id uuid not null references public.bank_connections (id),
  -- The instant the access was claimed, i.e. the instant it was decided,
  -- not when whatever it authorised finished. See claim_connection_access
  -- below: an access is recorded as part of deciding, before the first
  -- call to the bank, so there is no separate "commit the access" step and
  -- no way to take an access without recording it.
  accessed_at timestamptz not null
);

-- Every query against this table is "accesses for this connection, newest
-- first, inside a recent window" — the claim function's own count, and any
-- later screen showing recent access history.
create index connection_accesses_connection_id_accessed_at_idx
  on public.connection_accesses (connection_id, accessed_at desc);

-- ---------------------------------------------------------------------------
-- The gate
-- ---------------------------------------------------------------------------

-- Atomic: decides whether a run for p_connection_id may start, and if so
-- records the access in the same statement. p_now defaults to now() and
-- exists only so tests can move the clock to exercise the 24-hour boundary;
-- no production caller should ever pass it explicitly.
--
-- security definer + search_path = '' for the same reason as
-- is_household_member(): every object referenced inside is schema-qualified,
-- so the function's behaviour cannot be changed by a caller's search_path.
-- Owned by postgres, which is what lets it insert into connection_accesses
-- even though no role is granted insert on that table below (D1.3-G) — the
-- table's owner bypasses RLS and holds the privilege implicitly.
create function public.claim_connection_access(
  p_connection_id uuid,
  p_now timestamptz default now()
)
returns table (allowed boolean, used integer, next_allowed_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_window_start timestamptz := p_now - interval '24 hours';
  v_used integer;
  v_oldest timestamptz;
begin
  -- Lock the connection row first. This lock is what makes the gate real:
  -- the six-hourly pg_cron run and the AC35 local trigger can arrive for
  -- the same connection at the same instant. Under read committed, two
  -- transactions each doing "insert ... select ... where (select count(*))
  -- < 4" would both see the same count and both insert. `for update` on
  -- the connection row serialises claims per connection — the only
  -- granularity AC15 needs, since the budget is per connection, not
  -- global. An unknown connection_id is a programming error, not a budget
  -- outcome, so this raises rather than returning a refusal — a typo must
  -- not be able to silently spend or silently pass.
  --
  -- CONTRACT FOR EVERY CALLER (step 1.4, step 1.7): call this in its own
  -- short transaction and commit before fetching anything. The row lock
  -- taken here is held until the CALLER's transaction ends, so a caller
  -- that claims inside the same transaction as a multi-minute page fetch
  -- holds bank_connections locked for that whole time — and the bootstrap's
  -- re-authorisation sweep (docs/decisions.md 2026-09-19) would block on it
  -- while the owner sits watching a hung script.
  perform 1 from public.bank_connections where id = p_connection_id for update;
  if not found then
    raise exception
      'claim_connection_access: unknown connection_id %', p_connection_id;
  end if;

  -- Count accesses strictly inside the rolling window: accessed_at is
  -- compared with a strict ">", never ">=", and the window is 24 hours
  -- back from p_now, never a calendar day. "Strictly inside the preceding
  -- 24 hours" (AC15) means an access at exactly p_now - 24h does not
  -- count.
  select count(*) into v_used
  from public.connection_accesses
  where connection_accesses.connection_id = p_connection_id
    and connection_accesses.accessed_at > v_window_start;

  if v_used >= 4 then
    -- Refused. Nothing is inserted. next_allowed_at is the instant the
    -- oldest in-window access ages out of the window — the instant the
    -- budget next has room — not asked for by AC15 but useful to the
    -- caller that will report the refusal to the owner (step 1.7).
    select min(connection_accesses.accessed_at) into v_oldest
    from public.connection_accesses
    where connection_accesses.connection_id = p_connection_id
      and connection_accesses.accessed_at > v_window_start;

    return query select false, v_used, v_oldest + interval '24 hours';
    return;
  end if;

  -- Allowed: record the access now, as part of deciding, not as a later
  -- confirmation. A run that dies before it ever reaches the bank still
  -- burns one of the four — accepted cost, because the alternative (record
  -- only on success) lets a crash loop hammer the bank with the counter
  -- permanently reading zero.
  insert into public.connection_accesses (connection_id, accessed_at)
  values (p_connection_id, p_now);

  return query select true, v_used + 1, null::timestamptz;
end;
$$;

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------

alter table public.connection_accesses enable row level security;

create policy connection_accesses_select on public.connection_accesses
  for select to authenticated using (public.is_household_member());
-- No insert, update or delete policy on connection_accesses at all: the
-- ledger is append-only and only claim_connection_access (security
-- definer, owned by postgres) may write it. Erasing the ledger is erasing
-- the budget — the same argument that makes raw_payloads append-only
-- (AC5).

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------

-- Same reasoning as the initial migration's privileges block: creating a
-- table is not enough, Supabase grants ALL on every new public table to
-- anon, authenticated and service_role by default. Revoke everything, then
-- grant exactly what is needed. No role gets insert, update or delete here
-- — not authenticated, not service_role, not anon.
revoke all on table public.connection_accesses from anon, authenticated, service_role;
grant select on table public.connection_accesses to authenticated, service_role;

-- The function itself: revoke from public (which otherwise defaults to
-- EXECUTE granted), anon and authenticated; grant only to service_role.
-- The sync runs elevated under service_role and §7.1 of the spec says the
-- browser never triggers a run, so authenticated must not be able to call
-- this directly.
revoke all on function public.claim_connection_access(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.claim_connection_access(uuid, timestamptz) to service_role;

-- ---------------------------------------------------------------------------
-- Default privileges
-- ---------------------------------------------------------------------------

-- Closes the anon default-privileges hole for every migration after this
-- one. It does NOT cover connection_accesses above: that table is created
-- earlier in this same file, before this statement runs, and is covered by
-- its own explicit revoke block. Supabase grants ALL on every *future* public
-- table to anon, authenticated, service_role and postgres — creating a
-- table with an explicit revoke block (above, and throughout the initial
-- migration) only fixes the tables that remember to include one. Verified
-- against the running local database, 2026-09-19: before this statement a
-- freshly created table is granted to anon, authenticated, service_role
-- and postgres; after it, anon is absent and the other three are
-- unchanged. Migrations run as postgres and every public table is owned by
-- postgres, which is why "for role postgres" is the form that covers
-- every migration that runs after this one.
alter default privileges for role postgres in schema public revoke all on tables from anon;

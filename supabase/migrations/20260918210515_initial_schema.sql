-- Initial schema for FinHub: the eight household tables from spec §6
-- (.ai/specs/2026-09-16-eb-sync-and-history-import.md) plus household_members,
-- the access-control table that gates all eight (AC27, AC39, D-A).
--
-- A single migration, forward-only (§6 "Migration": no existing rows anywhere,
-- so no backfill question arises). Money is bigint minor units plus a char(3)
-- ISO-4217 code everywhere (AC1, R01, D-E). Enum-like columns are `text` with
-- a `check`, not a Postgres enum type (D-C): a check constraint can be
-- dropped and re-added in a later migration, an enum cannot be altered as
-- cheaply.
--
-- gen_random_uuid() is Postgres 17 core, no extension required.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.bank_connections (
  id uuid not null default gen_random_uuid() primary key,
  institution_name text not null,
  eb_session_id text not null unique,
  -- The consent expiry the bank actually granted, from GET /sessions/{id}
  -- access.valid_until (AC36, D07) — not the advertised maximum. Enable
  -- Banking sends this as a full instant (spike/eb/eb.py builds it as
  -- "%Y-%m-%dT%H:%M:%SZ"), not a calendar date, hence timestamptz.
  consent_valid_until timestamptz not null,
  status text not null check (status in ('active', 'expired', 'rejected')),
  last_successful_sync_at timestamptz,
  last_error text,
  last_error_at timestamptz
);

create table public.accounts (
  id uuid not null default gen_random_uuid() primary key,
  connection_id uuid not null references public.bank_connections (id),
  eb_account_uid text not null,
  name text not null,
  -- Empty on the Orbita account (§6 "accounts.kind"); not every bank fills it.
  product text,
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  -- Defaults to 'current': the card/current distinction needs the balance
  -- shape (AC34), which is only known once balances are fetched, not at
  -- bootstrap time when this row is first written. "every other account is a
  -- current account" (AC34) is exactly this default.
  kind text not null default 'current' check (kind in ('current', 'card')),
  -- AC32 is "one row per account". Without this a second bootstrap of the
  -- same bank duplicates every account row, and later transactions attach to
  -- whichever duplicate the insert happened to find. Same argument as R03
  -- makes entry_reference unique per account.
  unique (connection_id, eb_account_uid)
);

create table public.raw_payloads (
  id uuid not null default gen_random_uuid() primary key,
  connection_id uuid not null references public.bank_connections (id),
  endpoint text not null,
  page_index integer not null,
  fetched_at timestamptz not null default now(),
  payload jsonb not null
);

create table public.categories (
  id uuid not null default gen_random_uuid() primary key,
  name text not null unique,
  active boolean not null default true,
  is_own_transfer boolean not null default false
);

create table public.merchant_categories (
  id uuid not null default gen_random_uuid() primary key,
  merchant_key text not null unique,
  category_id uuid not null references public.categories (id),
  origin text not null check (origin in ('import', 'user')),
  updated_by uuid,
  updated_at timestamptz not null default now()
);

create table public.transactions (
  id uuid not null default gen_random_uuid() primary key,
  account_id uuid not null references public.accounts (id),
  -- The dedup key, unique per account, not globally (R03): transaction_id is
  -- 100% filled at Lazur and 0% at Orbita; entry_reference is the only
  -- identifier both banks fill on every row.
  entry_reference text not null,
  -- The bank's own date fields, stored as received (R04). booking_date is
  -- filled by both banks on every row; transaction_date and value_date are
  -- each filled by exactly one bank and empty on the other.
  booking_date date not null,
  transaction_date date,
  value_date date,
  -- The app's own date (AC6): transaction_date at Lazur, value_date at
  -- Orbita, falling back to booking_date. The window filter, the import
  -- join and every later query use this column, never the bank's own fields.
  transaction_date_resolved date not null,
  -- Only BOOK transactions are ever normalised into this table (AC42); any
  -- other status stays in raw_payloads only and never reaches this row.
  status text not null check (status in ('BOOK')),
  amount_minor bigint not null check (amount_minor >= 0),
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  direction text not null check (direction in ('DBIT', 'CRDT')),
  description_raw text,
  merchant_display text,
  merchant_key text,
  operation_type text,
  category_id uuid references public.categories (id),
  category_source text check (category_source in ('merchant', 'import', 'manual')),
  raw_payload_id uuid not null references public.raw_payloads (id),
  unique (account_id, entry_reference)
);

-- The column every later query uses (§6); without it the per-bank date rule
-- would have to be recomputed at every read site.
create index transactions_transaction_date_resolved_idx
  on public.transactions (transaction_date_resolved);

create table public.balances (
  id uuid not null default gen_random_uuid() primary key,
  account_id uuid not null references public.accounts (id),
  balance_type text not null check (balance_type in ('ITBD', 'ITAV')),
  -- Signed, unlike transactions.amount_minor: an overdrawn current account
  -- and a credit card's ITBD are legitimately negative (D-D). No
  -- non-negative check here.
  amount_minor bigint not null,
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  reference_date date not null,
  fetched_at timestamptz not null default now(),
  -- §6: this table holds "latest balance per account per type", not a time
  -- series. The key makes step 1.6 an upsert; without it the rows accumulate
  -- and every read has to say `distinct on`.
  unique (account_id, balance_type)
);

create table public.sync_runs (
  id uuid not null default gen_random_uuid() primary key,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  -- §6 lists this as a run-level scalar but nowhere enumerates its values;
  -- left as an unconstrained text column deliberately rather than inventing
  -- a vocabulary. See the implementer's report for step 1.1.
  status text not null,
  -- Per-connection outcome (§6); no child table.
  connection_outcomes jsonb not null default '[]'::jsonb,
  pages_fetched integer not null default 0,
  access_count integer not null default 0,
  without_merchant_count integer not null default 0
);

-- Access control (D-A). Rows are added out of band as `postgres` — no
-- application role may write to this table at all, and a caller may only
-- ever read their own row.
create table public.household_members (
  user_id uuid primary key references auth.users (id) on delete cascade,
  added_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Access predicate
-- ---------------------------------------------------------------------------

-- The membership test lives in exactly one place (D-A): every RLS policy
-- below reads this single predicate. security definer + search_path = ''
-- is required because household_members is itself RLS-protected, and this
-- function must be able to read it regardless of the calling role's own
-- privileges on that table.
create function public.is_household_member()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.household_members
    where household_members.user_id = auth.uid()
  );
$$;

-- A security definer function runs with the owner's privileges, so it is
-- granted narrowly: only the policies below call it, and they run as
-- `authenticated`. It currently returns false for anon (auth.uid() is null),
-- verified, but granting EXECUTE to PUBLIC on a definer function is a habit
-- worth not having.
revoke all on function public.is_household_member() from public, anon, service_role;
grant execute on function public.is_household_member() to authenticated;

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------

alter table public.household_members enable row level security;

create policy household_members_select_own
  on public.household_members
  for select
  to authenticated
  using (user_id = auth.uid());
-- No insert, update or delete policy: no application role may write here.

-- Every one of §6's eight household tables gets full CRUD gated on
-- membership (AC27), except raw_payloads, which is select/insert only
-- (AC5, D-B).

alter table public.bank_connections enable row level security;

create policy bank_connections_select on public.bank_connections
  for select to authenticated using (public.is_household_member());
create policy bank_connections_insert on public.bank_connections
  for insert to authenticated with check (public.is_household_member());
create policy bank_connections_update on public.bank_connections
  for update to authenticated using (public.is_household_member()) with check (public.is_household_member());
create policy bank_connections_delete on public.bank_connections
  for delete to authenticated using (public.is_household_member());

alter table public.accounts enable row level security;

create policy accounts_select on public.accounts
  for select to authenticated using (public.is_household_member());
create policy accounts_insert on public.accounts
  for insert to authenticated with check (public.is_household_member());
create policy accounts_update on public.accounts
  for update to authenticated using (public.is_household_member()) with check (public.is_household_member());
create policy accounts_delete on public.accounts
  for delete to authenticated using (public.is_household_member());

alter table public.balances enable row level security;

create policy balances_select on public.balances
  for select to authenticated using (public.is_household_member());
create policy balances_insert on public.balances
  for insert to authenticated with check (public.is_household_member());
create policy balances_update on public.balances
  for update to authenticated using (public.is_household_member()) with check (public.is_household_member());
create policy balances_delete on public.balances
  for delete to authenticated using (public.is_household_member());

alter table public.transactions enable row level security;

create policy transactions_select on public.transactions
  for select to authenticated using (public.is_household_member());
create policy transactions_insert on public.transactions
  for insert to authenticated with check (public.is_household_member());
create policy transactions_update on public.transactions
  for update to authenticated using (public.is_household_member()) with check (public.is_household_member());
create policy transactions_delete on public.transactions
  for delete to authenticated using (public.is_household_member());

alter table public.categories enable row level security;

create policy categories_select on public.categories
  for select to authenticated using (public.is_household_member());
create policy categories_insert on public.categories
  for insert to authenticated with check (public.is_household_member());
create policy categories_update on public.categories
  for update to authenticated using (public.is_household_member()) with check (public.is_household_member());
create policy categories_delete on public.categories
  for delete to authenticated using (public.is_household_member());

alter table public.merchant_categories enable row level security;

create policy merchant_categories_select on public.merchant_categories
  for select to authenticated using (public.is_household_member());
create policy merchant_categories_insert on public.merchant_categories
  for insert to authenticated with check (public.is_household_member());
create policy merchant_categories_update on public.merchant_categories
  for update to authenticated using (public.is_household_member()) with check (public.is_household_member());
create policy merchant_categories_delete on public.merchant_categories
  for delete to authenticated using (public.is_household_member());

alter table public.sync_runs enable row level security;

create policy sync_runs_select on public.sync_runs
  for select to authenticated using (public.is_household_member());
create policy sync_runs_insert on public.sync_runs
  for insert to authenticated with check (public.is_household_member());
create policy sync_runs_update on public.sync_runs
  for update to authenticated using (public.is_household_member()) with check (public.is_household_member());
create policy sync_runs_delete on public.sync_runs
  for delete to authenticated using (public.is_household_member());

alter table public.raw_payloads enable row level security;

create policy raw_payloads_select on public.raw_payloads
  for select to authenticated using (public.is_household_member());
create policy raw_payloads_insert on public.raw_payloads
  for insert to authenticated with check (public.is_household_member());
-- No update or delete policy: raw_payloads is append-only (AC5).

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------

-- Supabase grants ALL on every new public table to anon, authenticated and
-- service_role by default (verified against the running database, D-B) —
-- creating a table is not enough. Every grant below is explicit: revoke
-- everything first, then grant exactly what the role needs. anon gets
-- nothing anywhere. service_role bypasses RLS but not table privileges,
-- which is what makes this matter for raw_payloads: the sync runs elevated
-- and must still be unable to rewrite a stored payload (AC5).

revoke all on table public.household_members from anon, authenticated, service_role;
grant select on table public.household_members to authenticated;

revoke all on table public.bank_connections from anon, authenticated, service_role;
grant select, insert, update, delete on table public.bank_connections to authenticated, service_role;

revoke all on table public.accounts from anon, authenticated, service_role;
grant select, insert, update, delete on table public.accounts to authenticated, service_role;

revoke all on table public.balances from anon, authenticated, service_role;
grant select, insert, update, delete on table public.balances to authenticated, service_role;

revoke all on table public.transactions from anon, authenticated, service_role;
grant select, insert, update, delete on table public.transactions to authenticated, service_role;

revoke all on table public.categories from anon, authenticated, service_role;
grant select, insert, update, delete on table public.categories to authenticated, service_role;

revoke all on table public.merchant_categories from anon, authenticated, service_role;
grant select, insert, update, delete on table public.merchant_categories to authenticated, service_role;

revoke all on table public.sync_runs from anon, authenticated, service_role;
grant select, insert, update, delete on table public.sync_runs to authenticated, service_role;

-- Exactly select and insert; no update or delete privilege to any role (AC5).
revoke all on table public.raw_payloads from anon, authenticated, service_role;
grant select, insert on table public.raw_payloads to authenticated, service_role;

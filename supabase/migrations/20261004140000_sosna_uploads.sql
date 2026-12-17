-- Sosna upload 2 (.ai/specs/2026-10-03-sosna-upload-and-own-transfer-pairs.md, board #76,
-- epic #73): the database side of uploading a Sosna Bank XML export. Satisfies, at the
-- database, AC1, AC3, AC4, AC8, AC11, AC12, AC13/AC14 (the data a reader needs), AC18 and AC20
-- (the data). No screen: the parse is `_shared/sosna/parse.ts`, the entry point is
-- `src/lib/sosna/upload.ts`.
--
-- Sosna is not an Enable Banking institution (N16): its two savings accounts get into FinHub
-- only through a file a member uploads. After this migration such an account is a row of
-- `public.accounts` with no connection, its rows are `public.transactions` of a new origin,
-- `upload`, and each file is kept, byte for byte, in `public.account_uploads`.
--
-- Sections, in this order:
--   1. accounts: no connection needed for an uploaded account; `savings`; own number; name;
--   2. account_uploads: the upload record and the original file; RLS; grants; guard;
--   3. transactions: `upload` origin, its shape, `upload_id`, `counterparty_number`;
--   4. the write: `upload_sosna_file(...)`, one `security invoker` RPC, one transaction;
--   5. categorisation on arrival: `categorise_uploaded_rows(...)` and the seen-state fix.
--
-- WHAT IS NOT HERE. Pairs, gaps and the checklist (later tasks). The sync does not fill
-- `counterparty_number` or `own_number` (AC40, AC39: later tasks). `balances` is untouched: the
-- uploaded account's balance is a READ over `account_uploads` (greatest `balance_as_of`, ties to
-- the latest `uploaded_at`; `src/lib/sosna/accounts.ts`), never a stored overwrite, so AC14
-- holds by construction -- an older file adds a record that never wins. A function, not a view:
-- `tests/rls/household-access.test.ts` expects no public views.
--
-- ACCESS (AC12). `account_uploads` has row level security on, member-only (`is_household_member()`,
-- which needs aal2): select and insert policies and privileges, no update, no delete -- an upload
-- record is history, and `file` is the original (AC11). `anon` has nothing. The two RPCs are
-- `security invoker`, as job 4's and manual balances' are: they run as the member, RLS applies,
-- and the project invariant "no definer function executable by `authenticated` except the
-- membership predicate" holds. The existing `accounts_*` and `transactions_*` policies already
-- let a member insert (`is_household_member()` on every command), so none is extended; the shape
-- of what may be inserted is in constraints and BEFORE triggers, not in the RPC.
--
-- AC11, BACKUPS. The file is a `bytea` column of a `public` table. `npm run backup` dumps
-- `supabase db dump --data-only --use-copy --schema public` -- every table of `public` -- and
-- COPY text format writes bytea as hex, one line per row.
--
-- AC4, AC8. One RPC call is one transaction: the account (if new), the upload record and the
-- rows are stored together or not at all. Uploads of one own number are serialised by a
-- transaction-level advisory lock taken first (`pg_advisory_xact_lock` on the number), so two
-- members uploading the same file at once cannot interleave: the second sees the first's rows,
-- adds none, and the counts it records (computed before the insert, exact under the lock) are
-- true. The account is also created with `insert ... on conflict (own_number) do nothing`
-- followed by a select, and rows with `on conflict (account_id, entry_reference) do nothing`, so
-- that neither depends on the lock alone: a duplicate `<id>` inside one file is skipped the same
-- way. If the rows actually inserted differ from the precount (a direct write slipped in between
-- the two statements) the call fails, TU005, and rolls back.
--
-- ERROR CODES of the RPC. Custom SQLSTATEs of class `TU` ("Sosna upload"), raised with
-- `using errcode`; the message begins with the same code.
--
--   TU001  the account is not known and no name was given (AC9: the screen asks for one)
--   TU002  a name was needed and it is empty after trimming, or longer than 40 characters
--   TU003  an argument is malformed: own number not an IBAN in the normalised form of spec 4.5,
--          rows not a non-empty array
--   TU004  the number belongs to an account that is not an uploaded one
--   TU005  the rows inserted differ from the precounted rows (a concurrent direct write); retry
--
-- 42501 for a caller who is not a household member; PostgreSQL's own codes (23502, 23514, 22P02)
-- for a value a constraint refuses -- the whole call then rolls back.
--
-- CATEGORISATION (AC19). The rule has one copy, `planMerchantCategories` in
-- `_shared/categorise/lookup.ts`; it runs in `src/lib/sosna/upload.ts` after the RPC has
-- committed, and its guarded write is `categorise_uploaded_rows` below. The RPC sets
-- `finhub.source = 'merchant'` for its own statement so that the activity log says what it says
-- for a sync categorisation (R20), not `manual`.

-- ---------------------------------------------------------------------------
-- 1. accounts
-- ---------------------------------------------------------------------------

alter table public.accounts
  alter column connection_id drop not null,
  alter column eb_account_uid drop not null;

alter table public.accounts
  add column own_number text,
  add column display_name text;

alter table public.accounts
  add constraint accounts_own_number_check
    check (own_number is null or own_number ~ '^[A-Z]{2}[0-9]{2}[0-9A-Z]{11,30}$'),
  add constraint accounts_display_name_check
    check (
      display_name is null
      or (
        display_name = regexp_replace(display_name, '^[[:space:] ]+|[[:space:] ]+$', '', 'g')
        and char_length(display_name) between 1 and 40
      )
    );

-- AC4: one account per number. A plain unique constraint: nulls are distinct, so many accounts
-- may have no number, exactly as "unique where not null" would say. (A partial unique index
-- made the planner order `accounts(...)` embeds differently in tests/sync/eb-fetch.test.ts,
-- which relies on insertion order; the constraint does not.)
alter table public.accounts add constraint accounts_own_number_key unique (own_number);

alter table public.accounts drop constraint accounts_kind_check;
alter table public.accounts
  add constraint accounts_kind_check check (kind in ('current', 'card', 'savings'));

-- A row has a connection XOR it is an uploaded account. Each branch is a plain boolean. A synced
-- row keeps exactly what it had: a connection, an `eb_account_uid`, kind current or card (its
-- `own_number`, filled by a later task, and `display_name` are free). An uploaded one has no
-- connection and no `eb_account_uid`, is `savings`, and carries its number and its name.
alter table public.accounts
  add constraint accounts_connection_xor_upload check (
    (
      connection_id is not null
      and eb_account_uid is not null
      and kind in ('current', 'card')
    )
    or
    (
      connection_id is null
      and eb_account_uid is null
      and kind = 'savings'
      and own_number is not null
      and display_name is not null
    )
  );

-- Planner statistics. `supabase/functions/sync` reads `bank_connections(... accounts(...))` with no
-- ORDER BY, and tests/sync/eb-fetch.test.ts expects the accounts in insertion order. On a freshly
-- reset database (no statistics yet) the planner estimates row counts from the row width, and
-- the two wider columns above flipped that estimate to an index scan (alphabetical by
-- `eb_account_uid`) until autoanalyze ran. Analysing the (empty) table here pins the estimate.
-- Harmless in production, where the table has statistics already.
analyze public.accounts;

-- ---------------------------------------------------------------------------
-- 2. account_uploads
-- ---------------------------------------------------------------------------

create table public.account_uploads (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts (id) on delete restrict,
  -- No foreign key, like `manual_balances.entered_by`: a removed user must not remove history.
  uploaded_by uuid not null,
  uploaded_at timestamptz not null default now(),
  rows_added integer not null constraint account_uploads_rows_added_check check (rows_added >= 0),
  rows_present integer not null constraint account_uploads_rows_present_check check (rows_present >= 0),
  -- AC17, AC37: the newest booking day of the file.
  newest_booking_date date not null,
  oldest_resolved_date date not null,
  -- AC13: the balance after the first row in file order on the newest booking day, and that day.
  balance_minor bigint not null,
  -- Money is integer minor units plus an ISO-4217 code. The parser refuses any file that is not PLN (AC6, N10).
  currency char(3) not null default 'PLN' constraint account_uploads_currency_check check (currency = 'PLN'),
  balance_as_of date not null,
  file_name text constraint account_uploads_file_name_check check (file_name is null or char_length(file_name) <= 255),
  -- AC11, D08: the original bytes, for re-parsing. Up to 1 MB, the size AC5 refuses above.
  file bytea not null
    constraint account_uploads_file_check check (octet_length(file) between 1 and 1048576),
  -- The target of `transactions`' composite foreign key: a row's upload is always an upload of
  -- the row's own account.
  constraint account_uploads_id_account_key unique (id, account_id)
);

-- The reader of the current balance: greatest `balance_as_of`, ties to the latest `uploaded_at`.
create index account_uploads_balance_idx
  on public.account_uploads (account_id, balance_as_of desc, uploaded_at desc);

alter table public.account_uploads enable row level security;

create policy account_uploads_select on public.account_uploads
  for select to authenticated using (public.is_household_member());
create policy account_uploads_insert on public.account_uploads
  for insert to authenticated with check (public.is_household_member());

revoke all on table public.account_uploads from anon, authenticated, service_role;
grant select, insert on table public.account_uploads to authenticated;

-- Pins what a member's insert may say about itself, like `guard_manual_balance` does. The
-- uploader is the caller (a forged value is refused, not corrected); the time is the
-- database's. The account must be an uploaded one, whoever writes.
create function public.guard_account_upload()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if current_user = 'authenticated' then
    if new.uploaded_by is not null and new.uploaded_by is distinct from auth.uid() then
      raise exception 'account_uploads.uploaded_by must be the caller' using errcode = '42501';
    end if;
    new.uploaded_by := auth.uid();
    new.uploaded_at := now();
  end if;
  perform 1 from public.accounts as a
   where a.id = new.account_id and a.connection_id is null and a.kind = 'savings';
  if not found then
    raise exception 'account_uploads: the account is not an uploaded account' using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke all on function public.guard_account_upload() from public, anon, authenticated;

create trigger account_uploads_guard
  before insert on public.account_uploads
  for each row execute function public.guard_account_upload();

-- ---------------------------------------------------------------------------
-- 3. transactions
-- ---------------------------------------------------------------------------

alter table public.transactions drop constraint transactions_origin_check;
alter table public.transactions
  add constraint transactions_origin_check check (origin in ('bank', 'manual', 'upload'));

-- The upload that FIRST brought the row (a row already present is not re-pointed). A composite
-- foreign key (default MATCH SIMPLE: not enforced while either column is null, i.e. for bank and
-- manual rows): the row's account must be the upload's account, so a row can never carry another
-- account's upload, and `guard_account_upload` makes that account an uploaded one.
alter table public.transactions
  add column upload_id uuid,
  add constraint transactions_upload_id_fkey
    foreign key (upload_id, account_id) references public.account_uploads (id, account_id);

-- The counterparty's account number where the bank gives one, normalised as spec 4.5 says
-- (`PL` + 26 digits for a bare Polish number). Uploaded rows fill it now; the sync fills it in a
-- later task (AC40).
alter table public.transactions add column counterparty_number text;

-- `bank` and `manual` are copied unchanged from 20261001130000 / 20261001100000, plus
-- `upload_id is null`; `upload` is new. All terms are plain booleans (`status` and `origin` are
-- NOT NULL, the rest are `is null` / `is not null`).
alter table public.transactions
  drop constraint transactions_origin_shape,
  add constraint transactions_origin_shape check (
    (
      origin = 'bank'
      and account_id is not null
      and entry_reference is not null
      and raw_payload_id is not null
      and (status <> 'BOOK' or booking_date is not null)
      and upload_id is null
    )
    or
    (
      origin = 'manual'
      and account_id is null
      and entry_reference is null
      and raw_payload_id is null
      and currency = 'PLN'
      and category_id is not null
      and category_source is not distinct from 'manual'
      and booking_date is null
      and merchant_key is null
      and merchant_source is null
      and description_raw is null
      and operation_type is null
      and status = 'BOOK'
      and upload_id is null
    )
    or
    (
      origin = 'upload'
      and account_id is not null
      and entry_reference is not null
      and booking_date is not null
      and raw_payload_id is null
      and status = 'BOOK'
      and upload_id is not null
    )
  );

-- ---------------------------------------------------------------------------
-- 4. The write
-- ---------------------------------------------------------------------------

-- p_rows: a jsonb array of the parser's rows (`SosnaRow` of _shared/sosna/parse.ts), keys
-- entryReference, direction, amountMinor, currency, bookingDate, valueDate, resolvedDate,
-- merchant, merchantSource, merchantKey, descriptionRaw, operationType, counterpartyNumber.
-- Returns the account, the upload record, the rows added and the rows that were already there.
create function public.upload_sosna_file(
  p_own_number text,
  p_account_name text,
  p_rows jsonb,
  p_balance_minor bigint,
  p_balance_as_of date,
  p_newest_booking_date date,
  p_oldest_resolved_date date,
  p_file bytea,
  p_file_name text
)
returns table (account_id uuid, upload_id uuid, rows_added integer, rows_present integer)
language plpgsql
security invoker
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_account public.accounts;
  v_name text;
  v_upload uuid := gen_random_uuid();
  v_total integer;
  v_new integer;
  v_added integer;
begin
  if not public.is_household_member() then
    raise exception 'not a household member' using errcode = '42501';
  end if;

  if p_own_number is null or p_own_number !~ '^[A-Z]{2}[0-9]{2}[0-9A-Z]{11,30}$' then
    raise exception 'TU003: the own number is not a normalised IBAN' using errcode = 'TU003';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then
    raise exception 'TU003: rows must be a non-empty array' using errcode = 'TU003';
  end if;
  v_total := jsonb_array_length(p_rows);

  -- Uploads of one number, one at a time (see the header). Released at commit or rollback.
  perform pg_advisory_xact_lock(hashtextextended('upload_sosna_file:' || p_own_number, 0));

  select * into v_account from public.accounts as a where a.own_number = p_own_number;
  if not found then
    if p_account_name is null then
      raise exception 'TU001: the account is not known and no name was given' using errcode = 'TU001';
    end if;
    v_name := regexp_replace(p_account_name, '^[[:space:] ]+|[[:space:] ]+$', '', 'g');
    if char_length(v_name) not between 1 and 40 then
      raise exception 'TU002: the account name must be 1 to 40 characters' using errcode = 'TU002';
    end if;
    insert into public.accounts (name, display_name, currency, kind, own_number)
    values (v_name, v_name, 'PLN', 'savings', p_own_number)
    on conflict (own_number) do nothing;
    -- A new statement, so a concurrent first upload that committed meanwhile is visible.
    select * into v_account from public.accounts as a where a.own_number = p_own_number;
  end if;
  if v_account.connection_id is not null or v_account.kind <> 'savings' then
    raise exception 'TU004: the number belongs to an account that is not an uploaded one'
      using errcode = 'TU004';
  end if;

  -- The rows of the file that this account does not have yet, each reference once. The advisory
  -- lock makes the count exact for everything the upload path writes.
  select count(distinct r."entryReference")::integer into v_new
    from jsonb_to_recordset(p_rows) as r("entryReference" text)
   where not exists (
     select 1 from public.transactions as t
      where t.account_id = v_account.id and t.entry_reference = r."entryReference"
   );

  insert into public.account_uploads (
    id, account_id, uploaded_by, rows_added, rows_present, newest_booking_date,
    oldest_resolved_date, balance_minor, balance_as_of, file_name, file
  )
  values (
    v_upload, v_account.id, auth.uid(), v_new, v_total - v_new, p_newest_booking_date,
    p_oldest_resolved_date, p_balance_minor, p_balance_as_of, p_file_name, p_file
  );

  with ins as (
    insert into public.transactions (
      account_id, entry_reference, booking_date, value_date, transaction_date_resolved, status,
      amount_minor, currency, direction, description_raw, merchant_display, merchant_key,
      merchant_source, operation_type, origin, upload_id, counterparty_number
    )
    select
      v_account.id, r."entryReference", r."bookingDate", r."valueDate", r."resolvedDate", 'BOOK',
      r."amountMinor", r.currency, r.direction, r."descriptionRaw", r.merchant, r."merchantKey",
      r."merchantSource", r."operationType", 'upload', v_upload, r."counterpartyNumber"
    from jsonb_to_recordset(p_rows) as r(
      "entryReference" text, direction text, "amountMinor" bigint, currency text,
      "bookingDate" date, "valueDate" date, "resolvedDate" date, merchant text,
      "merchantSource" text, "merchantKey" text, "descriptionRaw" text, "operationType" text,
      "counterpartyNumber" text
    )
    order by r."entryReference"
    on conflict (account_id, entry_reference) do nothing
    returning 1
  )
  select count(*)::integer into v_added from ins;
  if v_added <> v_new then
    raise exception 'TU005: rows were written concurrently, retry' using errcode = 'TU005';
  end if;

  return query select v_account.id, v_upload, v_new, v_total - v_new;
end;
$$;

revoke all on function public.upload_sosna_file(text, text, jsonb, bigint, date, date, date, bytea, text)
  from public, anon;
grant execute on function public.upload_sosna_file(text, text, jsonb, bigint, date, date, date, bytea, text)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 5. Categorisation on arrival (AC19)
-- ---------------------------------------------------------------------------

-- The sync's guarded write, for uploaded rows: `category_id` and `category_source = 'merchant'`
-- on the rows the merchant-memory rule picked, **guarded by `category_id is null` in the same
-- statement** (a member may have categorised one meanwhile). Only uploaded rows. Returns the
-- number of rows written.
create function public.categorise_uploaded_rows(p_category_id uuid, p_transaction_ids uuid[])
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_previous_source text;
  v_count integer;
begin
  if not public.is_household_member() then
    raise exception 'not a household member' using errcode = '42501';
  end if;
  -- The log's source for this statement: what the sync's arrival categorisation logs (R20).
  v_previous_source := current_setting('finhub.source', true);
  perform set_config('finhub.source', 'merchant', true);
  update public.transactions as t
     set category_id = p_category_id, category_source = 'merchant'
   where t.id = any (p_transaction_ids)
     and t.origin = 'upload'
     and t.category_id is null;
  get diagnostics v_count = row_count;
  perform set_config('finhub.source', coalesce(v_previous_source, ''), true);
  return v_count;
end;
$$;

revoke all on function public.categorise_uploaded_rows(uuid, uuid[]) from public, anon;
grant execute on function public.categorise_uploaded_rows(uuid, uuid[]) to authenticated;

-- Job 2: a member's own category or exclusion change clears the row's "new" for them. A
-- merchant-memory categorisation is not the member's act (the sync's is not either, it runs as
-- `service_role`), so under `finhub.source = 'merchant'` nothing is cleared. Body otherwise as
-- in 20261002110000.
create or replace function public.clear_transaction_for_caller()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user = 'authenticated'
     and coalesce(current_setting('finhub.source', true), '') <> 'merchant'
     and (new.category_id is distinct from old.category_id
          or new.excluded_from_totals is distinct from old.excluded_from_totals) then
    insert into public.transaction_cleared (user_id, transaction_id)
    values (auth.uid(), new.id)
    on conflict do nothing;
  end if;
  return null;
end;
$$;

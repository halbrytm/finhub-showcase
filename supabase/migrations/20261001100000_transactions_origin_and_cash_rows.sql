-- Step 3.1 of .ai/specs/2026-09-29-job1-close-the-month.md (§6.1, S6): cash
-- entries live in `transactions`, next to the bank rows, so every list, total
-- and later job reads one table. This migration makes the table able to hold
-- them and nothing more: no screen writes a cash row yet (step 3.3), the
-- activity-log triggers for cash rows are step 3.2, and the month lock is step
-- 4.3.
--
-- Four changes, in this order.
--
-- 1. `origin` — where a row came from: `bank` (the sync and the history import)
--    or `manual` (a cash entry). Every existing row becomes `bank` through the
--    default.
-- 2. The shape check — what each origin must and must not carry.
-- 3. Relaxing NOT NULL on `account_id`, `entry_reference`, `raw_payload_id` and
--    `booking_date`: a cash row has no bank account, no bank reference, no
--    stored page and no booking date.
-- 4. `created_by` — who entered a cash row, and the trigger that stops anyone
--    forging it.
--
-- WHAT THE RELAXING COSTS, AND WHY IT COSTS NOTHING FOR A BANK ROW. Dropping
-- NOT NULL is the step that is hard to take back (§10). It is made safe by
-- adding the shape check *first*, while the four columns are still NOT NULL:
-- the check says a `bank` row carries all four, so a bank row is exactly as
-- strict as before. The only difference a bank row can notice is the error: a
-- bank row with a null `booking_date` used to be refused with 23502
-- (not_null_violation) and is now refused with 23514 (check_violation). The
-- sync reports any upsert error as the same "transactions upsert failed", so
-- nothing there reads the code.
--
-- THE UNIQUE KEY. `unique (account_id, entry_reference)` (R03, the sync's
-- `onConflict`) is untouched. Postgres treats NULLs in a unique constraint as
-- distinct unless the constraint says `NULLS NOT DISTINCT`, and this one does
-- not, so any number of cash rows (null, null) coexist, and a bank row still
-- collides with a bank row exactly as before. It is a plain constraint, not a
-- partial index, so `ON CONFLICT (account_id, entry_reference)` still infers
-- it. Nothing else on the table involves `account_id`: the foreign keys to
-- `accounts` and `raw_payloads` accept NULL (MATCH SIMPLE), the paging index
-- is on `(transaction_date_resolved, id)`, and every RLS policy reads only
-- `public.is_household_member()`.

-- ---------------------------------------------------------------------------
-- 1. origin
-- ---------------------------------------------------------------------------

alter table public.transactions
  add column origin text not null default 'bank'
    constraint transactions_origin_check check (origin in ('bank', 'manual'));

-- ---------------------------------------------------------------------------
-- 2. The shape of each origin (§6.1)
-- ---------------------------------------------------------------------------

-- A CHECK passes when its expression is NULL, not only when it is true, so
-- every term below is written to be a plain boolean: `is null`, `is not null`,
-- and `is not distinct from` for `category_source`, which is nullable
-- (`category_source = 'manual'` would be NULL for a null source and the whole
-- row would pass). `origin` and `currency` are NOT NULL, so `=` is safe there.
--
--   bank    all four columns present — what the NOT NULLs said until now;
--   manual  no account, no bank reference, no stored page; PLN only; a
--           category is required, and its source is `manual`; and every field
--           that exists only because a bank sent it stays empty — `booking_date`,
--           `merchant_key`, `merchant_source`, `description_raw` and
--           `operation_type` (§6.1: "`booking_date` null … stay null") —
--           with `status` `BOOK` (§6.1: "and `status` is `BOOK`").
--
-- The five "stay null" columns are `is null`, a plain boolean. `status` is NOT
-- NULL (and `status in ('BOOK')` on every row since the initial schema), so
-- `= 'BOOK'` cannot be NULL either; it is repeated here because §6.1 lists it
-- for a cash row, and it costs nothing. A cash row's "Opis" lives in
-- `merchant_display`, which is deliberately not constrained, and so are
-- `transaction_date`, `value_date` (the bank's own date fields) and
-- `transaction_date_resolved` (NOT NULL: a cash row's date, §6.1).
alter table public.transactions
  add constraint transactions_origin_shape check (
    (
      origin = 'bank'
      and account_id is not null
      and entry_reference is not null
      and raw_payload_id is not null
      and booking_date is not null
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
    )
  );

-- ---------------------------------------------------------------------------
-- 3. Relax NOT NULL
-- ---------------------------------------------------------------------------

alter table public.transactions
  alter column account_id drop not null,
  alter column entry_reference drop not null,
  alter column raw_payload_id drop not null,
  alter column booking_date drop not null;

-- ---------------------------------------------------------------------------
-- 4. created_by
-- ---------------------------------------------------------------------------

-- Null on a bank row: the sync runs as `service_role` and the import as
-- `postgres`, and `auth.uid()` is null for both (there is no verified user in
-- the request). The column is added without a default and the default is set
-- afterwards, so that no existing row can pick up whatever `auth.uid()` returns
-- in the session that runs this migration: every row that exists is a bank row
-- and has none.
alter table public.transactions add column created_by uuid;
alter table public.transactions alter column created_by set default auth.uid();

-- "It cannot be forged" (§6.1). A column default is only a default: a signed-in
-- caller can name `created_by` in an insert, or change it in an update, and row
-- level security says who may write a row, not what the row may say about
-- itself. This trigger is the enforcement, in the pattern of
-- `force_merchant_pair_identity` (20260930190000): the caller is read from the
-- verified JWT claims through `auth.role()`, only `authenticated` is forced,
-- and the sync and the scripts write what they mean.
--
--   insert  the creator is the caller, whatever the client sent;
--   update  the creator stays what it was, whatever the client sent.
--
-- The two are not the same rule on purpose. `updated_by` on the merchant tables
-- means "the last person to write the row", so there it is forced to the caller
-- on both. `created_by` means "the person who entered it": forcing it to the
-- caller on update would hand the credit to whoever last changed the row's
-- category, and would stamp a creator onto every bank row a member categorises.
--
-- Security invoker with `set search_path = ''`, like the function it follows;
-- revoked from every application role (a trigger does not check its function's
-- EXECUTE privilege when it fires). It is a BEFORE trigger, so the activity
-- log's AFTER triggers see the stored value.
create function public.force_transaction_created_by()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if auth.role() = 'authenticated' then
    if tg_op = 'INSERT' then
      new.created_by := auth.uid();
    else
      new.created_by := old.created_by;
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.force_transaction_created_by() from public, anon, authenticated;

create trigger transactions_force_created_by
  before insert or update on public.transactions
  for each row execute function public.force_transaction_created_by();

-- Table-level privileges and policies are unchanged: the existing grants on
-- `public.transactions` (20260918210515) cover new columns, and no policy
-- names any of them.

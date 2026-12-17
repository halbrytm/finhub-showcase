-- Fix #48 (finding B1): re-authorising a bank must reuse its accounts.
--
-- Enable Banking's `accounts[].uid` is valid only for one session, so it cannot
-- identify an account across a re-authorisation. `identification_hash` is the
-- field the API documents for "matching accounts between multiple sessions".
-- Nullable: the banks may not send it, and the rows already in existence have
-- no value stored (the values are not known, so there is no backfill).
alter table public.accounts
  add column identification_hash text;

-- Two accounts can never share a hash; a missing hash can repeat freely.
create unique index accounts_identification_hash_key
  on public.accounts (identification_hash)
  where identification_hash is not null;

-- Step 3.5a of .ai/specs/2026-09-16-eb-sync-and-history-import.md: the data
-- the owner's A3 decision (product-log.md, 2026-09-29, "dziewiata tura")
-- needs before categorisation on arrival (3.5b) can tell a transfer from a
-- card payment and a mixed merchant from an ordinary one.
--
--   AC63  every transaction records whether its merchant came from the
--         counterparty name (a transfer) or from the description (a card
--         payment), and that is derived for the rows already stored from
--         their own raw payloads, not guessed;
--   AC64  per merchant key: is it mixed (and who said so), is it "always
--         ask" — both false unless set, neither ever changed by a sync;
--   AC65  a merchant->category pair may carry a title key, so one merchant
--         key can hold one pair per title (the seeding command,
--         scripts/seed-mixed-merchants/, fills them; nothing here does).
--
-- Forward-only, like every migration. Three changes, in this order. (Line
-- numbers cited below are of the mappers as this step left them.)

-- ---------------------------------------------------------------------------
-- 1. transactions.merchant_source (AC63)
-- ---------------------------------------------------------------------------

alter table public.transactions add column merchant_source text;

-- The backfill. "From its own raw payload" (AC63): the row's raw_payload_id
-- names the stored page it came from; inside that page's `transactions`
-- array the element with the row's entry_reference is the bank's own record
-- of it; and the rule below is the SAME rule the row's bank mapper applies
-- today, read from the mappers themselves:
--
--   Lazur    supabase/functions/_shared/normalise/lazur.ts:171-184 — the
--            counterparty is `creditor.name` on a DBIT and `debtor.name` on a
--            CRDT (AC8, no fallback to the other side), and it is "present"
--            only when it is a string that is not empty or only whitespace
--            (AC8 as clarified 2026-09-29, step 4.4). Present -> the merchant
--            came from the counterparty ('counterparty'); absent -> from
--            `remittance_information[0]` ('description').
--   Orbita  supabase/functions/_shared/normalise/orbita.ts:162-168 —
--            `creditor.name` on either direction (AC9), "present" under the
--            same non-blank rule, else `remittance_information[0]`.
--
-- Both mappers hand the chosen string to `finaliseMerchant`
-- (transaction.ts:210-217), which turns an empty or absent string into "no
-- merchant" — so `remittance_information[0]` yields a merchant only when it
-- is a non-empty string, and that is what is tested below.
--
-- "Not blank" means what JavaScript's String.prototype.trim() means, not what
-- Postgres's default btrim() means (which strips only the space character):
-- the characters below are exactly the WhiteSpace and LineTerminator sets of
-- ECMAScript. A name made only of them is absent, as it is in the mapper.
--
-- Where the page holds two elements with one entry_reference, the mapper keeps
-- the last one that is BOOK (lazur.ts:73-79, orbita.ts:87-93 — the `Map` is
-- overwritten in array order, and a non-BOOK element is skipped before it is
-- ever inserted); this picks the same one.
--
-- A row is left NULL — never guessed — when: its merchant_display is null (it
-- has no merchant, so no source); its bank is not one of the two mappers'
-- ("mapperFor", mapper.ts:34-43, throws for any other); its raw element cannot
-- be found; or the element yields no merchant under the rule. The counts of
-- each are raised as a NOTICE below — counts only, never a value.

create temporary table merchant_source_backfill as
with js_whitespace(chars) as (
  select E'\u0009\u000a\u000b\u000c\u000d\u0020\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff'
),
located as (
  select t.id,
         t.merchant_display,
         bc.institution_name,
         el.element
  from public.transactions t
  join public.accounts a on a.id = t.account_id
  join public.bank_connections bc on bc.id = a.connection_id
  join public.raw_payloads rp on rp.id = t.raw_payload_id
  left join lateral (
    select e.element
    from jsonb_array_elements(
           case when jsonb_typeof(rp.payload -> 'transactions') = 'array'
                then rp.payload -> 'transactions'
                else '[]'::jsonb
           end
         ) with ordinality as e(element, position)
    where e.element ->> 'entry_reference' = t.entry_reference
      and e.element ->> 'status' = 'BOOK'
    order by e.position desc
    limit 1
  ) el on true
  where t.merchant_display is not null
),
parties as (
  select l.id,
         l.merchant_display,
         l.institution_name,
         l.element,
         case l.institution_name
           when 'Lazur' then
             case l.element ->> 'credit_debit_indicator'
               when 'DBIT' then
                 case when jsonb_typeof(l.element #> '{creditor,name}') = 'string'
                      then l.element #>> '{creditor,name}' end
               when 'CRDT' then
                 case when jsonb_typeof(l.element #> '{debtor,name}') = 'string'
                      then l.element #>> '{debtor,name}' end
             end
           when 'Orbita' then
             case when jsonb_typeof(l.element #> '{creditor,name}') = 'string'
                  then l.element #>> '{creditor,name}' end
         end as counterparty_raw,
         case when jsonb_typeof(l.element #> '{remittance_information,0}') = 'string'
              then l.element #>> '{remittance_information,0}' end as description_first
  from located l
),
resolved as (
  select p.*,
         (p.counterparty_raw is not null
          and char_length(btrim(p.counterparty_raw, w.chars)) > 0) as counterparty_present,
         (p.description_first is not null and p.description_first <> '') as description_present
  from parties p
  cross join js_whitespace w
)
select r.id,
       r.institution_name,
       (r.element is not null) as element_found,
       r.merchant_display,
       case when r.institution_name in ('Lazur', 'Orbita') and r.element is not null then
         case when r.counterparty_present then 'counterparty'
              when r.description_present then 'description'
         end
       end as derived_source,
       case when r.counterparty_present then r.counterparty_raw
            when r.description_present then r.description_first
       end as derived_merchant
from resolved r;

update public.transactions t
set merchant_source = b.derived_source
from merchant_source_backfill b
where b.id = t.id
  and b.derived_source is not null;

do $backfill_report$
declare
  report record;
begin
  select
    count(*) as with_merchant,
    count(*) filter (where derived_source = 'counterparty') as set_counterparty,
    count(*) filter (where derived_source = 'description') as set_description,
    count(*) filter (where institution_name not in ('Lazur', 'Orbita')) as unknown_bank,
    count(*) filter (where institution_name in ('Lazur', 'Orbita') and not element_found) as no_raw_element,
    count(*) filter (
      where institution_name in ('Lazur', 'Orbita') and element_found and derived_source is null
    ) as no_merchant_in_raw,
    count(*) filter (
      where derived_source is not null and derived_merchant is distinct from merchant_display
    ) as stored_merchant_differs
  into report
  from merchant_source_backfill;

  raise notice 'merchant_source backfill (counts only): % rows carry a merchant; % set counterparty, % set description; left NULL: % raw element not found, % unknown bank, % raw element yields no merchant; % set rows whose stored merchant_display differs from the raw payload re-derivation',
    report.with_merchant, report.set_counterparty, report.set_description,
    report.no_raw_element, report.unknown_bank, report.no_merchant_in_raw,
    report.stored_merchant_differs;
end
$backfill_report$;

drop table merchant_source_backfill;

-- After the backfill, so the constraints validate every row once and a fault in
-- the backfill fails here, loudly, rather than being stored.
--
-- One direction only, deliberately: a source needs a merchant. The other
-- direction — a merchant needs a source — is a promise of the mappers, not a
-- constraint, because the backfill above leaves a row NULL when its raw
-- element cannot be found (counted, not guessed), and such a row keeps its
-- merchant_display.
alter table public.transactions
  add constraint transactions_merchant_source_check
    check (merchant_source in ('counterparty', 'description')),
  add constraint transactions_merchant_source_needs_merchant
    check (merchant_source is null or merchant_display is not null);

-- ---------------------------------------------------------------------------
-- 2. public.merchant_settings (AC64)
-- ---------------------------------------------------------------------------

-- Per merchant key, not per (merchant key, title): mixed and "always ask" are
-- properties of the counterparty. `mixed_source` says who marked it — the
-- seeding command (`import`), the app when a second category appears
-- (`automatic`), or a person on the merchants screen (`user`) — and is set
-- exactly when the merchant is mixed. `always_ask` is set only by a person.
-- Nothing in the sync reads or writes this table (AC64: "never changed by a
-- sync"). `updated_by` follows merchant_categories.updated_by: a bare uuid, no
-- foreign key.
create table public.merchant_settings (
  merchant_key text primary key,
  is_mixed boolean not null default false,
  mixed_source text check (mixed_source in ('import', 'automatic', 'user')),
  always_ask boolean not null default false,
  updated_by uuid,
  updated_at timestamptz not null default now(),
  constraint merchant_settings_mixed_source_iff_mixed
    check ((is_mixed and mixed_source is not null) or (not is_mixed and mixed_source is null))
);

alter table public.merchant_settings enable row level security;

create policy merchant_settings_select on public.merchant_settings
  for select to authenticated using (public.is_household_member());
create policy merchant_settings_insert on public.merchant_settings
  for insert to authenticated with check (public.is_household_member());
create policy merchant_settings_update on public.merchant_settings
  for update to authenticated using (public.is_household_member()) with check (public.is_household_member());
create policy merchant_settings_delete on public.merchant_settings
  for delete to authenticated using (public.is_household_member());

-- The same privileges merchant_categories holds
-- (20260918210515_initial_schema.sql, "Privileges"): full CRUD for the two
-- roles, nothing for anon. Explicit, although the default privileges from
-- 20260919162115_connection_access_budget.sql and
-- 20260922132000_future_public_table_defaults.sql already start a new table
-- closed to all three roles.
revoke all on table public.merchant_settings from anon, authenticated, service_role;
grant select, insert, update, delete on table public.merchant_settings to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. merchant_categories.title_key (AC65)
-- ---------------------------------------------------------------------------

-- A pair is now keyed by (merchant_key, title_key), where a null title_key is
-- the ordinary merchant-level pair. `nulls not distinct` (Postgres 15+; the
-- local stack runs 17) makes that null a value: exactly one merchant-level
-- pair per merchant, exactly as the old `unique (merchant_key)` guaranteed,
-- alongside any number of title-keyed ones. The unique index leads with
-- merchant_key, so a lookup by merchant key alone is still served by it.
alter table public.merchant_categories
  add column title_key text,
  drop constraint merchant_categories_merchant_key_key,
  add constraint merchant_categories_merchant_key_title_key_key
    unique nulls not distinct (merchant_key, title_key);

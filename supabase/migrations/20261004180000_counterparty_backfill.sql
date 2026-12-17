-- Sosna 6 (#80), AC40: a one-time backfill of `transactions.counterparty_number`
-- on existing Lazur rows from 2026-01-01, read from `raw_payloads`.
--
-- THIS IS A SQL COPY OF A TYPESCRIPT RULE and must match it: `readCounterpartyNumber`
-- in supabase/functions/_shared/normalise/lazur.ts (with `normaliseNumber`,
-- _shared/pairs/number.ts). A one-off over stored history is the only place a
-- SQL copy is acceptable.
--
-- The rule: the counterparty side only (`creditor_account` on a DBIT,
-- `debtor_account` on a CRDT; never the holder's own side); a non-null `iban`
-- wins, else `other.identification`; whitespace removed and upper-cased; 26
-- digits become 'PL' || digits; kept only if `PL` + 26 digits or a generic IBAN
-- shape, else it stays null.
--
-- It writes `counterparty_number` and nothing else, only where it is null, so
-- it is idempotent. The activity log is not touched: `log_transaction_changes`
-- watches only category_id and excluded_from_totals, and the cash trigger acts
-- only on origin 'manual' rows (this selects origin 'bank'). The "new"/seen
-- state is `inserted_at` and `transaction_cleared`, neither written here; and as
-- `postgres` (not `authenticated`) `clear_transaction_for_caller` is inert.
-- Counts only are reported, never a value.

-- A stored counterparty number is never erased by an update, for every role: a
-- re-fetch whose payload has no account object arrives as null, and would
-- otherwise undo the backfill below. Nothing legitimately clears it. The other
-- BEFORE UPDATE triggers (transactions_force_created_by, _guard_inserted_at,
-- _hold_state) touch other columns only, so their order relative to this one
-- does not matter.
create or replace function public.keep_counterparty_number()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.counterparty_number := coalesce(new.counterparty_number, old.counterparty_number);
  return new;
end;
$$;

revoke all on function public.keep_counterparty_number() from public, anon, authenticated;

drop trigger if exists transactions_keep_counterparty_number on public.transactions;
create trigger transactions_keep_counterparty_number
  before update on public.transactions
  for each row execute function public.keep_counterparty_number();

with located as (
  select t.id,
         case t.direction
           when 'DBIT' then el.element -> 'creditor_account'
           when 'CRDT' then el.element -> 'debtor_account'
         end as acct
  from public.transactions t
  join public.accounts a on a.id = t.account_id
  join public.bank_connections bc on bc.id = a.connection_id
  join public.raw_payloads rp on rp.id = t.raw_payload_id
  cross join lateral (
    select e.element
    from jsonb_array_elements(
           case when jsonb_typeof(rp.payload -> 'transactions') = 'array'
                then rp.payload -> 'transactions'
                else '[]'::jsonb
           end
         ) with ordinality as e(element, position)
    where e.element ->> 'entry_reference' = t.entry_reference
    order by e.position desc
    limit 1
  ) el
  where t.origin = 'bank'
    and bc.institution_name = 'Lazur'
    and t.transaction_date_resolved >= date '2026-01-01'
    and t.counterparty_number is null
),
raw as (
  select l.id,
         upper(regexp_replace(
           coalesce(
             nullif(regexp_replace(case when jsonb_typeof(l.acct -> 'iban') = 'string'
                                        then l.acct ->> 'iban' end, '\s', '', 'g'), ''),
             case when jsonb_typeof(l.acct #> '{other,identification}') = 'string'
                  then l.acct #>> '{other,identification}' end
           ), '\s', '', 'g')) as stripped
  from located l
),
normalised as (
  select id,
         case when stripped ~ '^[0-9]{26}$' then 'PL' || stripped else stripped end as num
  from raw
)
update public.transactions t
set counterparty_number = n.num
from normalised n
where n.id = t.id
  and (n.num ~ '^PL[0-9]{26}$' or n.num ~ '^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$');

-- #169 (T1, whole-code review 2026-10-29): the "Zapamiętaj" retro (AC21a) ignored the merchant's
-- settings. `merchant_retro_rows` picked rows by merchant key and title key only, so it categorised
-- exactly the rows the sync's lookup deliberately leaves for a person: every row of an always-ask
-- merchant, and the transfers of a mixed merchant through the merchant-level (plain) pair.
--
-- This replaces `merchant_retro_rows` (same name, same signature, same return shape) so that its rows
-- are the rows `lookupCategoryId` (supabase/functions/_shared/categorise/lookup.ts) would categorise:
--
--   - a merchant with `merchant_settings.always_ask` -> no row (lookup.ts: `alwaysAsk` -> null);
--   - a row with `merchant_source = 'counterparty'` at a merchant with `is_mixed` -> only through a
--     title pair whose key equals `derive_title_key(description_raw)`; never through the plain
--     (null-title) pair. A title that yields no key matches no title pair, so the row is not returned;
--   - every other row keeps the rule it had: the title pair, or the plain pair of its merchant, the
--     title pair winning when both match.
--
-- MIRRORS `lookupCategoryId` (lookup.ts:70-83). The rule has two copies, this and the TypeScript;
-- change one, change the other. The one deliberate difference is a row of another source (card, or
-- unknown) at a mixed merchant: the lookup reads only the plain pair for it, this keeps matching a
-- title pair too, as AC21a always did (the migration 20261027120000 rule, unchanged by #169); so does any row at
-- a merchant that is not mixed (its title pairs, if any, still match as AC21a and its tests require — /cto ruling
-- after verifier round 1, F2).
--
-- Nothing else changes: the filters (BOOK or pending hold, not excluded, not paired, not split,
-- uncategorised), `security invoker`, `search_path = ''`, the grants. `pick_category` is not touched;
-- it reads this function in two places and still writes the pair itself.
--
-- `merchant_settings` is read under the caller's RLS (`security invoker`), as `transactions` is.
create or replace function public.merchant_retro_rows(p_keys jsonb)
returns table (transaction_id uuid, category_id uuid)
language sql
stable
set search_path = ''
as $$
  select distinct on (t.id) t.id, k."categoryId"
    from public.transactions as t
    join jsonb_to_recordset(p_keys) as k("merchantKey" text, "titleKey" text, "categoryId" uuid)
      on t.merchant_key = k."merchantKey"
     and (
       -- a title pair: the row's own title key must equal it (null never equals anything)
       (k."titleKey" is not null and public.derive_title_key(t.description_raw) = k."titleKey")
       -- the plain pair: not for a transfer at a mixed merchant
       or (k."titleKey" is null
           -- `is not distinct from`: an unknown (null) source is not a transfer, and a plain `=` would turn
           -- the whole condition null and lose the row (verifier round 1, F1)
           and not (t.merchant_source is not distinct from 'counterparty'
                    and exists (select 1
                                  from public.merchant_settings as ms
                                 where ms.merchant_key = t.merchant_key and ms.is_mixed)))
     )
   where t.category_id is null
     and (t.status = 'BOOK' or t.hold_state = 'pending')
     and not t.excluded_from_totals
     and not exists (select 1 from public.transaction_pair_members as pm where pm.transaction_id = t.id)
     and not exists (select 1 from public.transaction_split_parts as p where p.transaction_id = t.id)
     and not exists (select 1
                       from public.merchant_settings as ms
                      where ms.merchant_key = t.merchant_key and ms.always_ask)
   order by t.id, (k."titleKey" is null);
$$;

revoke all on function public.merchant_retro_rows(jsonb) from public, anon;
grant execute on function public.merchant_retro_rows(jsonb) to authenticated;

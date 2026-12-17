-- Task 19 (.ai/work/20-bank-row-guard.md): a member cannot rewrite imported bank data.
-- One forward migration; no RPC, policy, grant on a table, or existing trigger is changed.
--
-- MEMBER-WRITER AUDIT (latest bodies, not the first definition; paths below are under
-- supabase/migrations/ unless qualified). "Categories" means category_id + category_source.
--
-- Path / latest definition                         | Execution role at transaction write | Bank / upload writes
-- ------------------------------------------------|-------------------------------------|----------------------
-- src/lib/transakcje/cash.ts:113-137,169-194         | authenticated (direct)              | None; manual INSERT/UPDATE/DELETE only
-- pick_category, 20261009100000:685                 | authenticated (invoker)             | UPDATE categories, both origins
-- undo_pick, 20261009100000:1004                    | authenticated (invoker)             | UPDATE categories, both origins
-- set_excluded, 20261002140000:14                   | authenticated (invoker)             | UPDATE excluded_from_totals, both
-- upload_sosna_file, 20261004140000:280             | authenticated (invoker)             | INSERT upload only; no bank write or UPDATE
-- categorise_uploaded_rows, 20261004140000:400       | authenticated (invoker)             | UPDATE upload categories only
-- link_own_transfer_pair, 20261009100000:587         | authenticated (invoker + trigger)   | UPDATE categories via carry_category_on_pair
-- pick/undo/upload categorisation on a paired row  | authenticated (invoker trigger)     | UPDATE partner's categories via carry_category_to_partner
-- break_own_transfer_pair, 20261005100000:183        | postgres (definer trigger)          | UPDATE categories via record_transaction_pair_break
-- save_split, 20261009110000:247                    | postgres (definer trigger)          | UPDATE categories via apply_split_save_request
--
-- Audit references, using full filenames to locate each latest body:
--   20261009100000_split_transactions.sql (pick, undo, link);
--   20261002140000_job2_set_excluded_noop.sql;
--   20261004140000_sosna_uploads.sql (upload and categorise);
--   20261004160000_own_transfer_pairs.sql:394,432 (both invoker carries);
--   20261005100000_link_and_break_own_transfer_pairs.sql:56,183 (break trigger/RPC);
--   20261009110000_split_owner_write.sql:247 (invoker save_split inserts a request);
--   20261009120000_split_pending_holds.sql:75 (latest definer apply_split_save_request).
-- The cash UPDATE sets amount_minor, direction, transaction_date_resolved, merchant_display
-- and categories; its INSERT adds origin/manual, status/BOOK and currency/PLN. Its DELETE is
-- filtered by origin/manual. No application path deletes an upload (all src writes audited).
-- The upload INSERT columns are listed at 20261004140000:359-372; all imported values remain
-- insertable there, but only categories and exclusion may subsequently change as a member.
--
-- Every other app RPC was read too; none writes transactions, even indirectly:
--   add_category, rename_category, restore_category (20261003110000_job4_categories.sql);
--   deactivate_category (20261003160000_deactivate_category_explicit_forget.sql);
--   set_pair_category, delete_pair, set_always_ask, forget_merchant_settings
--     (20261003120000_job4_merchant_rpcs.sql);
--   set_mixed, open_app (20261004200000_member_races.sql);
--   add_manual_item, rename_manual_item, archive_manual_item, save_manual_balance
--     (20261004120000_manual_balances.sql);
--   save_comment, delete_comment (20261002120000_job2_transaction_comments.sql);
--   dismiss_banner (20261003100000_job3_banner_dismissals.sql);
--   search_transactions (20261014100000_list_search.sql).
-- All are invoker. is_household_member (20260930120000_household_member_requires_aal2.sql)
-- is definer and read-only. Comments/seen state live in separate tables, not transaction columns.
--
-- ALLOWLIST: category_id and category_source for pick/undo, uploaded categorisation and pair
-- carries; excluded_from_totals for set_excluded. No member RPC changes any other column of an
-- existing imported row. Comparing whole rows minus this list also pins any future column.
-- Both OLD and NEW origins are checked: a manual row cannot be converted into an imported one,
-- and an imported row cannot become manual to escape the guard. Manual-to-manual edits retain
-- their existing constraints and triggers, including the caller/insert-time stamps.
--
-- POLICIES, read from local pg_policies after db:reset: transactions_select/insert/update/delete
-- all target authenticated; their USING/WITH CHECK predicates are only is_household_member().
-- INSERT and DELETE therefore need guards too. The accepted upload exception is the brief's
-- /cto decision: origin/upload may be inserted only on an account with connection_id IS NULL.
-- accounts_connection_xor_upload (20261004140000:108-122) defines this as an uploaded account.
-- The account is locked FOR SHARE until the insert transaction ends, so a concurrent connection
-- change cannot slip between the check and the insert. The existing shape/FK checks still apply.
--
-- AUTHORITY: security invoker + current_user, as guard_manual_item/guard_manual_balance in
-- 20261004120000_manual_balances.sql. Neither a JWT role nor a finhub.* marker grants a bypass.
-- service_role (sync INSERT/ON CONFLICT UPDATE), postgres (owner scripts/backfills), and writes
-- inside owner-run definer functions (split save, pair break, pair_hold) skip this guard.
-- Existing guards still apply to them. In particular, pair_hold may carry dates/inserted_at
-- (20261009120000_split_pending_holds.sql:383-388) without adding those to a member's allowlist.

create function public.guard_transactions_imported_data()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_allowed constant text[] := array['category_id', 'category_source', 'excluded_from_totals'];
begin
  if current_user = 'authenticated' then
    if tg_op = 'INSERT' then
      if new.origin = 'manual' then
        return new;
      elsif new.origin = 'upload' then
        perform 1 from public.accounts as a
         where a.id = new.account_id and a.connection_id is null
           for share;
        if found then
          return new;
        end if;
      end if;
      raise exception 'Można dodawać tylko transakcje gotówkowe lub importowane na konto bez połączenia bankowego.'
        using errcode = '42501';
    elsif tg_op = 'DELETE' then
      if old.origin is distinct from 'manual' then
        raise exception 'Nie można usuwać transakcji bankowych ani importowanych.'
          using errcode = '42501';
      end if;
    elsif old.origin is distinct from 'manual' or new.origin is distinct from 'manual' then
      if (to_jsonb(new) - v_allowed) is distinct from (to_jsonb(old) - v_allowed) then
        raise exception 'W transakcji bankowej lub importowanej można zmieniać tylko kategorię i wyłączenie z sum.'
          using errcode = '42501';
      end if;
    end if;
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

revoke all on function public.guard_transactions_imported_data() from public, anon, authenticated, service_role;

-- BEFORE triggers run in name order. Refuse the caller's original change before existing
-- force_created_by/hold_state/keep_counterparty_number triggers could silently restore it.
create trigger transactions_00_imported_data_guard
  before insert or update or delete on public.transactions
  for each row execute function public.guard_transactions_imported_data();

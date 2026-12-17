-- Job 2 step 1.4 (.ai/specs/2026-09-29-job2-stay-current.md §5 AC2, §6.2):
-- a member's own act on a transaction clears it from THEIR "new" list, in the
-- same database transaction as the act.
--
-- Why a trigger and not edits inside the RPCs (decided by /cto). Pick, bulk and
-- own-transfer all go through `pick_category`, undo through `undo_pick`, a cash
-- edit is a plain `update` on `transactions` (src/lib/transakcje/cash.ts), and
-- job 2 step 3.1's exclusion switch will be another write. One AFTER UPDATE
-- trigger covers every member write path with one rule instead of four copies,
-- and a path added later cannot forget it. No RPC body is changed.
--
-- The rule. For each updated row, when the caller is a signed-in member
-- (`current_user = 'authenticated'`, the idiom of
-- `guard_transactions_inserted_at`) and `category_id` or `excluded_from_totals`
-- changed, insert (auth.uid(), id) into `transaction_cleared`, on conflict do
-- nothing. `excluded_from_totals` is included now so step 3.1 needs nothing
-- here. Comments are a separate table and clear in step 2.1.
--
-- Who does NOT clear: `service_role` (the sync, categorising on arrival) and
-- `security definer` functions owned by postgres (job 5's `pair_hold()`) have
-- a `current_user` other than `authenticated`. "New" is about what a person did.
--
-- Security invoker, so the own-row RLS of `transaction_cleared` (1.1) applies.
-- It logs nothing to `activity_log`. The month lock (`transactions_month_lock`)
-- is a BEFORE trigger that raises, so a refused write never reaches this AFTER
-- trigger. Existing triggers on `transactions`: transactions_force_created_by,
-- transactions_guard_inserted_at, transactions_hold_state,
-- transactions_month_lock (all BEFORE), transactions_activity_log,
-- transactions_cash_activity_log (AFTER, return null). This one sorts after
-- both of them and does not depend on order.

create function public.clear_transaction_for_caller()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if current_user = 'authenticated'
     and (new.category_id is distinct from old.category_id
          or new.excluded_from_totals is distinct from old.excluded_from_totals) then
    insert into public.transaction_cleared (user_id, transaction_id)
    values (auth.uid(), new.id)
    on conflict do nothing;
  end if;
  return null;
end;
$$;

revoke all on function public.clear_transaction_for_caller() from public, anon, authenticated;

create trigger transactions_zz_clear_for_caller
  after update on public.transactions
  for each row execute function public.clear_transaction_for_caller();

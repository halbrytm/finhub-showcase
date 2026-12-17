-- Job 2 step 3.1 (.ai/specs/2026-09-29-job2-stay-current.md §5 AC2 (switch part),
-- AC25, AC26, §7): the RPC behind the "Ignoruj w rozliczeniach" switch.
--
-- THIS MIGRATION ADDS ONLY THE RPC. The two other things the step asked for
-- were found already in place, read and not duplicated:
--
--   The month lock (AC26). `enforce_month_lock()` (20261001120000) already
--   guards `excluded_from_totals` for a signed-in member: its UPDATE branch
--   includes `or new.excluded_from_totals is distinct from old.excluded_from_totals`
--   in `v_guarded`, and the closed-month look-up then raises. So an update of
--   the column in a closed month is rejected by the database, whoever calls it
--   (this RPC included, under invoker rights). No change to the lock.
--
--   The activity log (AC25, "either change shall be logged"). Both log
--   triggers on `transactions` already log a change of `excluded_from_totals`
--   as a field entry of that name with source `manual` for a member:
--   `log_transaction_changes()` for bank rows (20261001110000, the
--   `v_excluded_changed` branch, source `activity_log_source('manual')`) and
--   `log_cash_row_changes()` for cash rows (every column watched). No change.
--
--   Clearing "new" (AC2, switch part). `clear_transaction_for_updater()`
--   (20261002110000) already clears the row for the member whose update
--   changed `excluded_from_totals`; this RPC writes nothing to
--   `transaction_cleared` itself.
--
-- THE RPC DOES NO LOGGING (job 1 S8): it is one UPDATE; the triggers above do
-- the rest. An update to the value the row already holds changes nothing, so
-- it is not logged, not refused by the lock, and clears nothing (the same
-- `is distinct from` semantics as everywhere else).
--
-- Returns the new value of `excluded_from_totals` (boolean): all the client
-- needs to redraw the switch.
--
-- Visibility, as `save_comment` (20261002120000): a transaction that is
-- neither a booked row nor a pending hold -- a paired or expired hold -- is
-- refused with `22023`, using the predicate of 20261001150000. Under invoker
-- rights the caller's RLS applies as well, so a row the caller cannot see is
-- reported the same way. A closed month raises the lock's own error.
-- `excluded` is a boolean and may not be null.
create function public.set_excluded(transaction_id uuid, excluded boolean)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_value boolean;
begin
  if transaction_id is null or excluded is null then
    raise exception 'set_excluded: transaction_id and excluded are required' using errcode = '22023';
  end if;

  update public.transactions as t
     set excluded_from_totals = set_excluded.excluded
   where t.id = set_excluded.transaction_id
     and (t.status = 'BOOK' or t.hold_state = 'pending')
  returning t.excluded_from_totals into v_value;

  if not found then
    raise exception 'set_excluded: the transaction does not exist' using errcode = '22023';
  end if;

  return v_value;
end;
$$;

revoke all on function public.set_excluded(uuid, boolean) from public, anon;
grant execute on function public.set_excluded(uuid, boolean) to authenticated;

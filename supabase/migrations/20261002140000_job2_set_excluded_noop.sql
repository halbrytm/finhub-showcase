-- Job 2 step 3.1, round 2 (AC25, AC26): `set_excluded` changes nothing when the row already
-- holds the requested value.
--
-- Round 1 issued the UPDATE unconditionally. The month lock (job 1 §6.2) refuses ANY update of a
-- cash row in a closed month, even one that sets a column to the value it has, so a same-value
-- call on such a row raised. A same-value call must be a no-op: no UPDATE at all, hence no lock,
-- no log entry and no "new" clearing (all three are triggers on UPDATE). The lock is untouched.
--
-- Everything else is as in 20261002130000: the visibility predicate (booked row or pending
-- hold), 22023 for a missing, invisible, paired or expired row, invoker rights (the caller's RLS
-- applies to the look-up, so an invisible row is still refused), the grants, and the return of
-- the value the row holds afterwards. The row is locked (`for update`) between the look-up and
-- the write so that a concurrent change cannot slip between them.
create or replace function public.set_excluded(transaction_id uuid, excluded boolean)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_current boolean;
begin
  if transaction_id is null or excluded is null then
    raise exception 'set_excluded: transaction_id and excluded are required' using errcode = '22023';
  end if;

  select t.excluded_from_totals into v_current
    from public.transactions as t
   where t.id = set_excluded.transaction_id
     and (t.status = 'BOOK' or t.hold_state = 'pending')
     for update;

  if not found then
    raise exception 'set_excluded: the transaction does not exist' using errcode = '22023';
  end if;

  if v_current is distinct from set_excluded.excluded then
    update public.transactions as t
       set excluded_from_totals = set_excluded.excluded
     where t.id = set_excluded.transaction_id;
  end if;

  return set_excluded.excluded;
end;
$$;

revoke all on function public.set_excluded(uuid, boolean) from public, anon;
grant execute on function public.set_excluded(uuid, boolean) to authenticated;

-- #198 (Codex review area-3, finding A3-2): a comment saved while its hold books must reach the
-- booking, or be refused -- never land on the hold `pair_hold` has just hidden.
--
-- THE RACE. `save_comment` (20261002120000) checked the transaction's visibility (`status = 'BOOK'
-- or hold_state = 'pending'`) with a plain read, holding no lock on the row. `pair_hold`
-- (20261025100000, comment carry "Step 2.4") locks the hold H and the booked row B `for update`,
-- moves H's comment to B, and flips H to `paired`. A save that read H as pending before that commit
-- and inserted its comment after the carry read the comments (the carry found none, or found the
-- old text) left a comment on a hidden hold.
--
-- THE FIX. The visibility check and the row lock are one statement: `select ... for share` on the
-- commented transaction, with the visibility predicate in its WHERE clause.
--   * If `pair_hold` (or any writer: the sync's upsert, `set_excluded`, an amount change) holds the
--     row, the save waits. In READ COMMITTED, PostgreSQL then re-evaluates the WHERE clause against
--     the committed new version of the row: a hold that became `paired` no longer matches, the
--     statement returns no row, and the save is refused with the same error a paired hold gets
--     today (22023, "the transaction does not exist"). It never inserts onto a hidden hold.
--   * If the save gets the share lock first, `pair_hold`'s `for update` on H waits until the save
--     commits; the carry then reads the saved comment (it locks the comment rows after the
--     transaction rows) and moves or appends it to B.
-- `for share` conflicts with `pair_hold`'s `for update` and with the plain UPDATE of the sync or of
-- `pair_hold`'s hold_state flip (a `for key share` would not conflict with the latter, the flip
-- changing no key column); two saves on one transaction do not block each other on it. It needs
-- only the SELECT policy of the invoker, and fires no trigger and changes no row.
--
-- LOCK ORDER (K2). `pair_hold` (and every other pair writer) takes the advisory lock
-- `pg_advisory_xact_lock(hashtextextended('apply_own_transfer_pairs', 0))` first, then the
-- transaction rows `for update` in id order, then the comment rows (H's, then B's), the pair and
-- member rows, and R's row last. `save_comment` takes NO advisory lock: it takes one transaction
-- row (`for share`), then writes one comment row, `transaction_cleared` and `activity_log`
-- (insert-only, via its triggers; none of them takes an advisory lock -- listed from `pg_proc`).
-- Row first, comment second is the same relative order as `pair_hold`'s transaction rows ->
-- comment rows. A waits-for cycle needs `save_comment` to hold something `pair_hold` wants while
-- waiting for something `pair_hold` holds: `save_comment` holds only the one transaction row's
-- share lock and, once it has it, wants a comment row that `pair_hold` can hold only after it has
-- locked that very transaction row -- impossible while the share lock is held. Against the sync:
-- `save_comment` waits for at most one row and, holding no advisory lock, never asks for what the
-- amount-change trigger's advisory-lock deadlock (a) in 20261025100000 holds; it adds no new
-- accepted deadlock. Taking the advisory lock here was rejected: it would serialise every comment
-- save with every pairing run and would create exactly that deadlock with the sync's upsert.
--
-- Nothing else changes: same signature, return type, rights (invoker), trimming, empty-text
-- delete, 500-character check, privileges.
create or replace function public.save_comment(transaction_id uuid, body text)
returns public.transaction_comments
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_row public.transaction_comments;
  v_body text;
  v_locked uuid;
begin
  if transaction_id is null or body is null then
    raise exception 'save_comment: transaction_id and body are required' using errcode = '22023';
  end if;

  select t.id into v_locked
    from public.transactions as t
   where t.id = save_comment.transaction_id
     and (t.status = 'BOOK' or t.hold_state = 'pending')
     for share;

  if v_locked is null then
    raise exception 'save_comment: the transaction does not exist' using errcode = '22023';
  end if;

  v_body := btrim(body, E' \t\r\n');
  if v_body = '' then
    delete from public.transaction_comments as c where c.transaction_id = save_comment.transaction_id;
    return null;
  end if;

  insert into public.transaction_comments as c (transaction_id, body)
  values (save_comment.transaction_id, v_body)
  on conflict on constraint transaction_comments_pkey
  do update set body = excluded.body
  returning c.* into v_row;

  return v_row;
end;
$$;

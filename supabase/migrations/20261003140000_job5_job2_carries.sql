-- Job 5 step 2.4 (.ai/specs/2026-09-29-job5-see-it-at-once.md, section 11):
-- the carries for job 2's tables. `pair_hold()` now also hands the hold's
-- comment, each member's cleared state and its `inserted_at` to the booked row,
-- under the same switch as step 2.2 (`private.carry_settings.carry`, seeded OFF
-- and not touched here). While the switch is off, `pair_hold()` behaves exactly
-- as in 20261003130000: it marks the pair and carries nothing.
--
--   AC4a  a pair also gives the booked row the hold's comment (appended if the
--         booked row has one), each member's cleared state and its
--         `inserted_at`; "a later sync shall not undo any of these";
--   AC8   a comment moved or appended is logged with source `hold`: the comment
--         log trigger (20261002120000, `log_comment_changes`) takes its source
--         from `activity_log_source('manual')`, which reads `finhub.source`
--         first, and `pair_hold()` has set that to `hold` for the whole call;
--   AC9   the carries pass job 1's lock: comments are not watched by it (spec
--         job 2 S7), `inserted_at` and the cleared rows are not watched columns
--         or tables;
--   AC14  a comment on a pending hold shows on its booked row, and the booked
--         row is not new to a member who had cleared the hold.
--
-- One section: `pair_hold()`, `create or replace` of 20261003130000 section 3,
-- same signature, owner and grants (restated). Everything 2.2 does is kept
-- as written; the new carries are added inside its "switch on" branch.
--
-- THE CARRIES, in edge cases.
--   Comment. The hold has none: nothing happens. The hold has one and the
--   booked row has none: the comment row MOVES (its `transaction_id` is
--   updated to the booked row's id; author and text are kept, `updated_at`
--   moves by job 2's guard), logged as a `transaction_id` update with source
--   `hold`. Both have one: the booked row's text is kept and the hold's text is
--   appended after a line, as `<booked text> LF "— z blokady:" LF <hold
--   text>` (U+2014), logged as a `body` update with source `hold`; the hold's
--   own comment row stays where it is, so its full text is never lost.
--   Cleared state. Each `transaction_cleared` row of the hold is copied to the
--   booked row with the member and the time of the original, on conflict do
--   nothing: a member who cleared the hold and the booked row already has no
--   duplicate, and a hold cleared by one member only gives the booked row a
--   cleared row for that member only; the other member still sees it new. The
--   hold's rows stay (a paired hold appears nowhere).
--   `inserted_at`. The booked row gets the hold's, written in the same update
--   as the step 2.2 columns, only if it differs.
--
-- WHAT KEEPS A LATER SYNC FROM UNDOING A CARRY. The sync's upsert
-- (`toUpsertRow`, supabase/functions/_shared/normalise/transaction.ts) writes
-- neither `inserted_at` nor anything on the comment or cleared tables, so a
-- conflict leaves them as the pairing set them: safe by construction, no pin
-- needed (unlike the date, whose column the upsert rewrites). A signed-in
-- member cannot change `inserted_at` (`transactions_guard_inserted_at`
-- refuses it), and `pair_hold()` passes that guard because it is `security
-- definer` owned by `postgres`, so `current_user` is `postgres`, not
-- `authenticated` (the idiom of the guard's own header). Neither
-- `clear_transaction_for_caller` nor `clear_transaction_for_comment_author`
-- fires for it either, for the same reason: the carry is not "a member's act",
-- so it does not clear the row for whoever happens to be the caller (none).
--
-- GRANTS: NONE ADDED. Spec section 6 says `service_role` gets the grants it
-- needs on `transaction_comments` and `transaction_cleared`. It needs none
-- for this: `pair_hold()` is `security definer`, runs as its owner `postgres`,
-- which owns both tables and bypasses their RLS (not forced), so the carries
-- are written with the owner's rights, never `service_role`'s. (Both tables
-- already grant `service_role` select/insert/update/delete from job 2's
-- migrations, for other uses; nothing is widened here.)
--
-- CHOICES THE SPEC DOES NOT MAKE (flagged to /cto):
--   - the 500-character limit (AC20, a check constraint) applies to an
--     appended comment. A pairing must never fail on it, or the sync would
--     retry the same pair on every run. So the hold's text is cut to what
--     fits, ending in an ellipsis, and when not even a few characters fit the
--     append is skipped. The hold's own comment row stays, so nothing is lost;
--   - the moved comment keeps its author (`updated_by`); the append keeps the
--     booked comment's author.

create or replace function public.pair_hold(hold_id uuid, booked_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_hold public.transactions;
  v_booked public.transactions;
  v_previous_source text;
  v_previous_marker text;
  v_carry boolean;
  v_category uuid;
  v_category_source text;
  v_excluded boolean;
  v_date date;
  v_hold_comment public.transaction_comments;
  v_booked_comment public.transaction_comments;
  v_room integer;
  v_appended text;
  -- LF, U+2014, " z blokady:", LF (spec section 4.1).
  v_marker constant text := E'\n' || chr(8212) || ' z blokady:' || E'\n';
begin
  if hold_id is null or booked_id is null or hold_id = booked_id then
    raise exception 'pair_hold: two different transaction ids are required'
      using errcode = '22023';
  end if;

  perform 1
    from public.transactions as t
   where t.id in (hold_id, booked_id)
   order by t.id
     for update;

  select * into v_hold from public.transactions as t where t.id = hold_id;
  select * into v_booked from public.transactions as t where t.id = booked_id;

  if v_hold.id is null or v_hold.status <> 'HOLD' then
    raise exception 'pair_hold: % is not a hold', hold_id using errcode = '22023';
  end if;
  if v_booked.id is null or v_booked.status <> 'BOOK' or v_booked.origin <> 'bank' then
    raise exception 'pair_hold: % is not a booked bank row', booked_id using errcode = '22023';
  end if;
  if v_hold.account_id is distinct from v_booked.account_id then
    raise exception 'pair_hold: the hold and the booked row are on different accounts'
      using errcode = '22023';
  end if;

  if v_hold.hold_state = 'paired' then
    if v_hold.paired_with = booked_id then
      return;
    end if;
    raise exception 'pair_hold: % is already paired with another row', hold_id
      using errcode = '22023';
  end if;

  v_previous_source := current_setting('finhub.source', true);
  v_previous_marker := current_setting('finhub.pair_hold', true);
  perform set_config('finhub.source', 'hold', true);
  perform set_config('finhub.pair_hold', hold_id::text, true);

  update public.transactions as t
     set hold_state = 'paired',
         paired_with = booked_id
   where t.id = hold_id;

  -- The carries (steps 2.2 and 2.4), only while the switch is on. The booked
  -- row is written under the same `finhub.source = 'hold'`, with the marker now
  -- naming the booked row so the date pin lets this one write through.
  select s.carry into v_carry from private.carry_settings as s;
  if coalesce(v_carry, false) then
    -- A human category (category_source = 'manual', the only value a pick
    -- writes; sync AC14) is never replaced; an uncategorised hold carries
    -- no category at all.
    if v_hold.category_id is not null and v_booked.category_source is distinct from 'manual' then
      v_category := v_hold.category_id;
      v_category_source := v_hold.category_source;
    else
      v_category := v_booked.category_id;
      v_category_source := v_booked.category_source;
    end if;
    -- Exclusion is passed on only when the hold has it.
    v_excluded := v_booked.excluded_from_totals or v_hold.excluded_from_totals;
    v_date := v_hold.transaction_date_resolved;

    if v_category is distinct from v_booked.category_id
       or v_category_source is distinct from v_booked.category_source
       or v_excluded is distinct from v_booked.excluded_from_totals
       or v_date is distinct from v_booked.transaction_date_resolved
       or v_hold.inserted_at is distinct from v_booked.inserted_at then
      perform set_config('finhub.pair_hold', booked_id::text, true);
      update public.transactions as t
         set category_id = v_category,
             category_source = v_category_source,
             excluded_from_totals = v_excluded,
             transaction_date_resolved = v_date,
             inserted_at = v_hold.inserted_at
       where t.id = booked_id;
    end if;

    -- Step 2.4: cleared state. Each member's cleared row on the hold is copied
    -- to the booked row (AC14), same member and time; an existing row wins.
    insert into public.transaction_cleared (user_id, transaction_id, cleared_at)
    select c.user_id, booked_id, c.cleared_at
      from public.transaction_cleared as c
     where c.transaction_id = hold_id
    on conflict (user_id, transaction_id) do nothing;

    -- Step 2.4: the comment. Both rows are locked first, so a member saving
    -- over the same comment waits for this transaction.
    select * into v_hold_comment
      from public.transaction_comments as c
     where c.transaction_id = hold_id
       for update;

    if found then
      select * into v_booked_comment
        from public.transaction_comments as c
       where c.transaction_id = booked_id
         for update;

      if not found then
        update public.transaction_comments as c
           set transaction_id = booked_id
         where c.transaction_id = hold_id;
      else
        v_room := 500
                  - char_length(v_booked_comment.body)
                  - char_length(v_marker);
        if v_room >= 2 then
          v_appended := case
            when char_length(v_hold_comment.body) <= v_room then v_hold_comment.body
            else left(v_hold_comment.body, v_room - 1) || chr(8230)
          end;
          update public.transaction_comments as c
             set body = v_booked_comment.body || v_marker || v_appended
           where c.transaction_id = booked_id;
        end if;
      end if;
    end if;
  end if;

  perform set_config('finhub.pair_hold', coalesce(v_previous_marker, ''), true);
  perform set_config('finhub.source', coalesce(v_previous_source, ''), true);
end;
$$;

revoke all on function public.pair_hold(uuid, uuid) from public, anon, authenticated;
grant execute on function public.pair_hold(uuid, uuid) to service_role;

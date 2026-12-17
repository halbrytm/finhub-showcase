-- Step 3.2 of .ai/specs/2026-09-29-job1-close-the-month.md: the activity log
-- learns the cash rows that step 3.1 made possible (§6.3; AC41).
--
--   AC41  when a cash entry is created, edited or deleted, the system records
--         it the same way: who (or that a script did), when, what it was and
--         what it became, and the source.
--
-- WHAT A CASH ROW IS HERE. A row of `public.transactions` whose `origin` is
-- `manual` (§6.1). Nothing writes one yet (the sheet is step 3.3), but RLS
-- already lets a member insert, update and delete any row of the table, so the
-- log is made complete before the first screen can produce an entry.
--
-- TWO TRIGGERS, ONE ROW EACH (§6.3: "Cash rows are logged by the whole-row
-- trigger only. The category-change trigger skips `origin = 'manual'`, so a
-- cash insert is logged once"):
--
--   transactions_activity_log       the category-change trigger of step 2.1.
--                                   Bank rows only, exactly as before; this
--                                   migration changes the function, not the
--                                   trigger.
--   transactions_cash_activity_log  new. Cash rows only: insert, update and
--                                   delete.
--
-- THE ONE RULE THAT KEEPS THEM FROM OVERLAPPING OR LEAVING A GAP. A change
-- belongs to the cash trigger when the row is `manual` before it, after it, or
-- both; every other change belongs to the category trigger. The same predicate
-- is written into both functions below, once each:
--
--   insert   new.origin = 'manual'
--   update   old.origin = 'manual' or new.origin = 'manual'
--   delete   old.origin = 'manual'          (the category trigger never fires
--                                            on delete: bank rows are not logged
--                                            when they are deleted, as before)
--
-- THE UPDATE THAT CHANGES `origin` ITSELF. RLS does not stop a member from
-- naming `origin` in an update, so the case has to land somewhere. The shape
-- check of 3.1 (`transactions_origin_shape`) allows it only when the same
-- statement also makes every other column fit the new origin (a bank row
-- turned into a cash row must lose its account, reference, stored page, booking
-- date, merchant key and so on; the reverse must gain them), so such an update
-- always changes several columns. It is logged by the cash trigger, because the
-- row is manual on one side of it: one entry per changed column, and `origin`
-- is one of them (`bank` -> `manual`, or the reverse). The category trigger
-- skips it on the same predicate, so a category that changes in the same
-- statement is logged once, by the cash trigger, and never twice. Nothing is
-- lost: the row's history stays in one place from the moment it became a cash
-- row until the moment it stopped being one.
--
-- THE SHAPE OF AN ENTRY. This follows what AC40 already does for the merchant
-- tables, which is the nearest answer to "the same way":
--
--   insert  one whole-row entry: `field` null, `old_value` null, `new_value`
--           the row as stored (`to_jsonb(new)`, after the BEFORE triggers, so
--           the forced `created_by` is what is recorded);
--   delete  one whole-row entry: `field` null, `old_value` the row as it was,
--           `new_value` null;
--   update  one field-level entry per changed column: `field` the column,
--           `old_value` and `new_value` the two values, SQL null for a null.
--
-- Field-level, not one whole-row `update`, for three reasons. It is the shape
-- AC40 uses, so a reader of the log meets one convention: whole-row for the
-- two actions that create or destroy the row, field-level for the one that
-- changes it. A category edit of a cash row is then a `category_id` entry, the
-- very entry AC39 describes for any transaction ("when any category of a
-- transaction changes ... the old and new category"), so a query for category
-- changes finds cash rows without a second branch. And "write only when
-- something changed" (AC43) is the per-column `is distinct from`, the same
-- comparison, not a diff of two whole rows.
--
-- EVERY COLUMN IS WATCHED, not a list. §6.3 says the cash trigger logs "every
-- insert, update and delete of a manual row", and a cash row has no bookkeeping
-- column (the merchant tables' `updated_at` and `updated_by` are the reason
-- those two have a list). Walking the columns of the row means a column added
-- to `transactions` later is logged for a cash row from the day it exists,
-- instead of silently not being. If a column that is bookkeeping rather than
-- content is ever added to the table, this is the function that must learn to
-- skip it.
--
-- SOURCE. §6.3's table says `manual` for a cash row, whatever the caller; the
-- two overrides of `activity_log_source` (the transaction-local setting
-- `finhub.source`, then any `authenticated` caller) can only replace it with
-- another of the five values the table allows, and the first match wins.
-- `actor` is `auth.uid()`: null for `service_role` and `postgres`.
--
-- PRIVILEGES. `security definer`, `set search_path = ''`, revoked from public,
-- anon and authenticated, exactly like the three log functions of 2.1. No
-- application role gains a write on `activity_log` (AC42), and a trigger does
-- not check its function's EXECUTE privilege when it fires.

-- ---------------------------------------------------------------------------
-- The category-change trigger skips cash rows
-- ---------------------------------------------------------------------------

-- The body is the one of 20260930170000 with one addition at the top: the
-- predicate above, which hands a cash change to the other trigger. Nothing
-- below it changed, so a bank row is logged exactly as before. `create or
-- replace` keeps the function's owner and privileges; the revoke is repeated
-- so that this file states the privileges of both functions it concerns.
create or replace function public.log_transaction_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old_category uuid;
  v_old_excluded boolean;
  v_category_changed boolean;
  v_excluded_changed boolean;
begin
  if tg_op = 'INSERT' then
    if new.origin = 'manual' then
      return null;
    end if;
    -- Nothing before: only a value other than the column's default is a change.
    v_category_changed := new.category_id is not null;
    v_excluded_changed := new.excluded_from_totals;
  else
    if old.origin = 'manual' or new.origin = 'manual' then
      return null;
    end if;
    v_old_category := old.category_id;
    v_old_excluded := old.excluded_from_totals;
    v_category_changed := new.category_id is distinct from old.category_id;
    v_excluded_changed := new.excluded_from_totals is distinct from old.excluded_from_totals;
  end if;

  if v_category_changed then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (
      auth.uid(), 'transaction', new.id::text, 'update', 'category_id',
      to_jsonb(v_old_category), to_jsonb(new.category_id),
      public.activity_log_source(new.category_source)
    );
  end if;

  if v_excluded_changed then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (
      auth.uid(), 'transaction', new.id::text, 'update', 'excluded_from_totals',
      to_jsonb(v_old_excluded), to_jsonb(new.excluded_from_totals),
      public.activity_log_source('manual')
    );
  end if;

  return null;
end;
$$;

revoke all on function public.log_transaction_changes() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- The cash trigger
-- ---------------------------------------------------------------------------

create function public.log_cash_row_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old jsonb;
  v_new jsonb;
  v_field text;
  v_source text;
begin
  -- A bank row, on both sides of the change, is not this trigger's business.
  -- `origin` is NOT NULL, so `=` and `<>` cannot come out NULL here.
  if tg_op = 'INSERT' then
    if new.origin <> 'manual' then
      return null;
    end if;
  elsif tg_op = 'DELETE' then
    if old.origin <> 'manual' then
      return null;
    end if;
  elsif old.origin <> 'manual' and new.origin <> 'manual' then
    return null;
  end if;

  v_source := public.activity_log_source('manual');

  if tg_op = 'INSERT' then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (auth.uid(), 'transaction', new.id::text, 'insert', null, null, to_jsonb(new), v_source);
  elsif tg_op = 'DELETE' then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (auth.uid(), 'transaction', old.id::text, 'delete', null, to_jsonb(old), null, v_source);
  else
    v_old := to_jsonb(old);
    v_new := to_jsonb(new);
    -- Sorted by column name so that the order of the entries of one statement
    -- is deterministic. An update that changes nothing walks every column and
    -- writes no entry (AC43's principle).
    for v_field in select k from jsonb_object_keys(v_new) as k order by k loop
      if v_old -> v_field is distinct from v_new -> v_field then
        -- `->` yields a JSON null for a null column; the log keeps SQL null,
        -- as the merchant triggers do.
        insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
        values (
          auth.uid(), 'transaction', new.id::text, 'update', v_field,
          nullif(v_old -> v_field, 'null'::jsonb), nullif(v_new -> v_field, 'null'::jsonb), v_source
        );
      end if;
    end loop;
  end if;

  return null;
end;
$$;

revoke all on function public.log_cash_row_changes() from public, anon, authenticated;

create trigger transactions_cash_activity_log
  after insert or update or delete on public.transactions
  for each row execute function public.log_cash_row_changes();

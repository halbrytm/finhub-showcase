-- Package 6, item D (.ai/specs/2026-10-28-package-6-user-tests.md AC11-AC15; frames B3b `GrjWq`,
-- B7c `k5Rcm`, notes `oCulp`, `ovKE9`): an item marked *zrealizowana* by hand. The database side of
-- AC13 (the mark is stored, who and when; it touches no payment, refund, plan row or baseline row),
-- AC14 (removing the mark is deleting its row) and AC15 (nothing here touches pins: an item with the
-- mark is pinned exactly as before, B3a's guard does not read this table). The status the mark gives
-- is computed in `supabase/functions/_shared/budget/items.ts`, not here: the automatic rule (spec
-- 2026-10-19 §4.5) is unchanged.
--
-- NOT HERE: no change to an earlier migration, to budget_items, to its log, or to any other table.
--
-- THE MODEL. `budget_item_realised`: at most one row per item (`item_id` is the key), `marked_by`
-- (auth.uid() of the member who marked it; no user FK, as budget_pins.pinned_by: removing an account
-- must not remove the history) and `marked_at`. A row present = the item is marked realised by hand.
-- The item FK cascades, so deleting an item (or its draft plan) removes the mark, logged.
--
-- ACCESS (spec 2026-10-19 AC9). RLS on; `to authenticated` SELECT / INSERT / DELETE policies on
-- `public.is_household_member()` (a member row AND an aal2 session); no UPDATE policy or privilege
-- (a mark is set or removed, never edited). service_role SELECT only; anon nothing.
--
-- WRITES. Two RPCs, SECURITY INVOKER with an empty search_path, as every budget item write is
-- (budget_save_item, budget_pin, 20261024140000 / 20261024100000): they refuse a caller who is not a
-- household member with a TOTP session up front (42501), then write with the member's own privileges
-- and RLS, and are executable by `authenticated` only. Not SECURITY DEFINER: the project's definer
-- allow-list (tests/rls/household-access.test.ts: no authenticated-executable definer but
-- `is_household_member()`) stays unchanged.
--   budget_mark_item_realised(p_item_id)  inserts the mark; a repeat is a no-op (no write, no log).
--   budget_reopen_item(p_item_id)         deletes the mark; an absent mark is a no-op.
-- A direct INSERT through PostgREST passes the same guard; a direct DELETE is the same as reopening.
--
-- THE GUARD. `guard_budget_item_realised()`, BEFORE INSERT or UPDATE, SECURITY INVOKER, B1's
-- `current_user = 'authenticated'` rule (20261023100000 header): every role is refused a mark on a
-- missing item (BU063) or on a suggestion (BU064: a suggestion has no status, spec 2026-10-19 AC8);
-- the item is read FOR SHARE so keeping a suggestion cannot slip between the check and the write. For
-- a member, `marked_by` and `marked_at` are set to auth.uid() and now() on INSERT, whatever was sent.
--
-- THE LOG (spec 2026-10-19 AC42). `activity_log_entity_check` adds `budget_item_realised`; one
-- revoked definer log function in B1's shape: an insert is one whole-row entry, a delete one whole-row
-- entry of the old row, an update (postgres only) one field-level entry per changed watched column.
-- `entity_id` is the item id. Watched: item_id, marked_by, marked_at.
--
-- ERROR CODES (continue 20261024140000's BU062; messages begin with the code):
--   BU063  the item does not exist
--   BU064  a suggestion cannot be marked realised

-- ---------------------------------------------------------------------------
-- 1. The table, RLS and grants
-- ---------------------------------------------------------------------------

create table public.budget_item_realised (
  item_id uuid primary key references public.budget_items (id) on delete cascade,
  marked_by uuid,
  marked_at timestamptz not null default now()
);

alter table public.budget_item_realised enable row level security;

create policy budget_item_realised_select on public.budget_item_realised
  for select to authenticated using (public.is_household_member());
create policy budget_item_realised_insert on public.budget_item_realised
  for insert to authenticated with check (public.is_household_member());
create policy budget_item_realised_delete on public.budget_item_realised
  for delete to authenticated using (public.is_household_member());

revoke all on table public.budget_item_realised from public, anon, authenticated, service_role;
grant select, insert, delete on table public.budget_item_realised to authenticated;
grant select on table public.budget_item_realised to service_role;

-- ---------------------------------------------------------------------------
-- 2. The guard (invoker: current_user is the writing role)
-- ---------------------------------------------------------------------------

create function public.guard_budget_item_realised()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_suggestion boolean;
begin
  select i.suggestion into v_suggestion from public.budget_items as i where i.id = new.item_id for share;
  if not found then
    raise exception 'BU063: the item does not exist' using errcode = 'BU063';
  end if;
  if v_suggestion then
    raise exception 'BU064: a suggestion cannot be marked realised' using errcode = 'BU064';
  end if;
  if tg_op = 'INSERT' and current_user = 'authenticated' then
    new.marked_by := auth.uid();
    new.marked_at := now();
  end if;
  return new;
end;
$$;

revoke all on function public.guard_budget_item_realised() from public, anon, authenticated, service_role;

create trigger budget_item_realised_guard
  before insert or update on public.budget_item_realised
  for each row execute function public.guard_budget_item_realised();

-- ---------------------------------------------------------------------------
-- 3. The activity log
-- ---------------------------------------------------------------------------

alter table public.activity_log drop constraint activity_log_entity_check;
alter table public.activity_log add constraint activity_log_entity_check
  check (entity in (
    'transaction', 'merchant_category', 'merchant_setting', 'month', 'comment', 'category',
    'manual_item', 'manual_balance',
    'budget_plan', 'budget_side', 'budget_line', 'budget_line_month', 'budget_drobne',
    'budget_item', 'budget_item_payment', 'budget_item_refund', 'budget_pin', 'budget_one_off',
    'budget_item_realised'
  ));

create function public.log_budget_item_realised_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_watched constant text[] := array['item_id', 'marked_by', 'marked_at'];
  v_field text;
  v_old jsonb;
  v_new jsonb;
begin
  if tg_op = 'INSERT' then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (auth.uid(), 'budget_item_realised', new.item_id::text, 'insert', null, null, to_jsonb(new),
            public.activity_log_source('manual'));
  elsif tg_op = 'DELETE' then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (auth.uid(), 'budget_item_realised', old.item_id::text, 'delete', null, to_jsonb(old), null,
            public.activity_log_source('manual'));
  else
    foreach v_field in array v_watched loop
      v_old := to_jsonb(old) -> v_field;
      v_new := to_jsonb(new) -> v_field;
      if v_old is distinct from v_new then
        insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
        values (auth.uid(), 'budget_item_realised', new.item_id::text, 'update', v_field,
                nullif(v_old, 'null'::jsonb), nullif(v_new, 'null'::jsonb),
                public.activity_log_source('manual'));
      end if;
    end loop;
  end if;
  return null;
end;
$$;

revoke all on function public.log_budget_item_realised_changes() from public, anon, authenticated, service_role;

create trigger budget_item_realised_activity_log
  after insert or update or delete on public.budget_item_realised
  for each row execute function public.log_budget_item_realised_changes();

-- ---------------------------------------------------------------------------
-- 4. RPCs (invoker)
-- ---------------------------------------------------------------------------

create function public.budget_mark_item_realised(p_item_id uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if not public.is_household_member() then
    raise exception 'budget_mark_item_realised: caller is not a household member with a TOTP session'
      using errcode = '42501';
  end if;
  insert into public.budget_item_realised (item_id) values (p_item_id)
  on conflict (item_id) do nothing;
end;
$$;

create function public.budget_reopen_item(p_item_id uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if not public.is_household_member() then
    raise exception 'budget_reopen_item: caller is not a household member with a TOTP session'
      using errcode = '42501';
  end if;
  delete from public.budget_item_realised as r where r.item_id = p_item_id;
end;
$$;

revoke all on function public.budget_mark_item_realised(uuid) from public, anon, authenticated, service_role;
revoke all on function public.budget_reopen_item(uuid) from public, anon, authenticated, service_role;
grant execute on function public.budget_mark_item_realised(uuid) to authenticated;
grant execute on function public.budget_reopen_item(uuid) to authenticated;

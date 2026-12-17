-- #145 „Wypłata gotówki” counts in no total (issue criteria W1-W7; brief
-- .ai/review/outside-totals-145-impl.md): a category property that takes its rows out of every total,
-- day net and count, like an own transfer (R10), without making them own transfers.
--
-- 1. `categories.counts_in_totals boolean not null default true`. `false` puts the category's rows
--    outside every total: the one exclusion point is `isOutsideTotals` in
--    `supabase/functions/_shared/month/net.ts`, fed by the loaders (`src/lib/transakcje/data.ts`
--    `categoryFlagsMap`/`toListRow`, `scripts/budget-import-2026/index.ts`).
-- 2. The flag is set `false` for the category whose folded name (`lower(btrim(name))`, the app's
--    uniqueness rule, `categories_name_folded_key`, 20261003110000) is `wypłata gotówki` — the name
--    the budget seed already reads (`_shared/budget/sides.ts`). No such category (the local stack, an
--    empty database): nothing changes, and nothing is created.
-- 3. Only the table owner (`postgres`, out of band) changes the flag: no member screen, no RPC. A
--    trigger refuses, for every other role (`authenticated`, `service_role`), an UPDATE that changes it
--    and an INSERT that sets it `false`. SECURITY INVOKER, so `current_user` is the writing role, the
--    pattern of `guard_budget_piece` (20261024100000): a JWT claim or a session setting the caller
--    can set is not trusted. The table-wide UPDATE grant of the initial schema stays (column grants
--    cannot narrow a table grant); the trigger is the boundary.
--
-- NOT `is_own_transfer` (brief point 1): that flag is pair evidence (Sosna spec §4.5) and feeds the
-- gap check (§4.6), and the issue forbids both for a cash withdrawal (W6, W7). Nothing that reads
-- `is_own_transfer` changes here: pairing, gaps, `own_transfer_pair_problem`, the split refusal of
-- own-transfer parts, the budget's `poza_planem` seed and `guard_budget_piece` keep their rules.
--
-- NOT LOGGED: like `is_own_transfer`, the flag is not a watched column of `log_category_changes`
-- (name, active, color_group); only `postgres` writes it.
--
-- CLOSED MONTHS (W4): no month total is stored (`closed_months` holds the month, who and when), so a
-- closed month's figures follow the flag at the next render. No transaction row changes, so the
-- month lock's "changed after close" list (soft close, AC8) does not list the affected rows.
--
-- DEPLOY: apply BEFORE deploying the app, which selects the column.

alter table public.categories
  add column counts_in_totals boolean not null default true;

comment on column public.categories.counts_in_totals is
  'false: the category''s rows count in no total, day net or count (#145, „Wypłata gotówki”). Not an own transfer: never pair evidence, never a gap. Changed only by the table owner.';

update public.categories
   set counts_in_totals = false
 where lower(btrim(name)) = 'wypłata gotówki';

create function public.guard_categories_counts_in_totals()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_owner text;
begin
  select pg_catalog.pg_get_userbyid(c.relowner) into v_owner
    from pg_catalog.pg_class as c where c.oid = tg_relid;
  if current_user = v_owner then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if not new.counts_in_totals then
      raise exception 'categories.counts_in_totals can only be set by the table owner' using errcode = '42501';
    end if;
    return new;
  end if;
  if new.counts_in_totals is distinct from old.counts_in_totals then
    raise exception 'categories.counts_in_totals can only be changed by the table owner' using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function public.guard_categories_counts_in_totals() from public, anon, authenticated, service_role;

create trigger categories_guard_counts_in_totals
  before insert or update on public.categories
  for each row execute function public.guard_categories_counts_in_totals();

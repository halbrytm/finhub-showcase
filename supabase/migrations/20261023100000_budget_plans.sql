-- Budżet B1 (.ai/specs/2026-10-19-budget-2027.md §4.2-§4.5, §4.7, §6, §11; board #123, epic #122):
-- the plan's tables in the database. Satisfies at the database AC1, AC9 (the plan tables), AC11,
-- AC20, AC26, AC29 (the database side: an item with no payment is refused at commit), AC30 and
-- AC42 (plan, line, side, Drobne, item changes are logged).
--
-- NOT HERE (later tasks): the baseline and the approval (B2, #124); pins and one-off flags
-- (B3a/B3b); seeding sides when a plan is created, copying from an earlier plan, prefill, the refund
-- computation, and every multi-row RPC (B4a/B4b); any figure, loader or screen. No plan is seeded.
-- A side change touches no line and no Drobne membership here: what it does to them is B4b's.
-- That every line has exactly its 12 months is not enforced at insert; members cannot delete a
-- month, so a line keeps the months it was created with (B4b creates all 12).
--
-- Sections, in this order:
--   1. the eight tables: columns, checks, keys, indexes, RLS, policies, grants;
--   2. the activity log: the entity check widens, one log function and trigger per table;
--   3. the BEFORE triggers that pin and validate fields (security invoker), and the
--      Drobne-or-line invariant (security definer);
--   4. the no-payment rule: the deferred constraint trigger `budget_items_need_payment`;
--   5. triggers on `categories`: a new category, and a restored one, get a side and a zero line in
--      every plan.
--
-- TABLES. `budget_plans` (one per calendar year, AC1: `year` unique, 2000-2100); its
-- `budget_category_sides` (a side per category: wydatki / przychody / poza_planem); its
-- `budget_lines` (a `category` line per category, or the plan's one `drobne` line, with the mode,
-- and for a refunded line p and n, AC20); each line's `budget_line_months` (amount, refund stored
-- RESOLVED — §11: this task stores it and does not compute it — and two flags: `edited`, the
-- month's amount was hand-edited, and `refund_edited`, its refund was);
-- `budget_drobne_members`; `budget_items` with `budget_item_payments` and `budget_item_refunds`.
-- CURRENCY. The three tables that carry money (`budget_line_months`, `budget_item_payments`,
-- `budget_item_refunds`) have `currency char(3) not null default 'PLN'`, checked to be 'PLN'
-- (`<table>_currency_check`), the manual_balances shape: integer grosze plus an ISO-4217 code. A
-- plan in another currency is out of scope (spec §3: non-PLN rows behave as Miesiąc does, which is
-- a read rule, not a plan currency).
-- A month is 1-12 *within the plan's year*: a row carries no year, so AC30's "a month outside the
-- plan's year" is exactly the 1-12 check (`budget_line_months_month_check`,
-- `budget_item_payments_month_check`, `budget_item_refunds_month_check`).
-- Every `category_id` foreign key is `on delete no action`: categories are never deleted by an
-- application role, and a repair delete as `postgres` must not silently wipe plan amounts. A line
-- and a Drobne membership also reference the side row (`plan_id`, `category_id`), so a line or a
-- membership exists only for a category that has a side in that plan (a `drobne` line's null
-- category passes, MATCH SIMPLE).
--
-- ACCESS (AC9). Every table has row level security on and select / insert / update / delete
-- policies `to authenticated` on `public.is_household_member()` (a member row AND an aal2 session),
-- with the matching table privileges; `budget_plans` and `budget_line_months` have no delete policy
-- or privilege (a plan is never deleted by the app; a month goes only by the cascade from its line).
-- `anon` has nothing; `service_role` has SELECT only (B5/B6 readers), no write.
-- No function added here is executable by `anon`, `authenticated` or `service_role`: every trigger
-- function is revoked from all three and from `public`, so the project's definer allow-list
-- (tests/rls/household-access.test.ts: only `is_household_member()`) is unchanged.
-- The BEFORE triggers that pin or validate fields are `security invoker` and test
-- `current_user = 'authenticated'`, as `guard_manual_item` does (20261004120000): inside a definer
-- function `current_user` is always the owner, so a definer guard would pin nothing
-- (20261009110000 header, point 3). They never read `auth.role()`, the JWT claims or a
-- `set_config` marker. Only the `log_budget_*` functions, the Drobne-or-line invariant, the
-- no-payment check and the two `categories` triggers are `security definer` (they must see and
-- lock every row, or write as the owner).
--
-- PINNED FIELDS (for `authenticated` only; `postgres` keeps repair access). On UPDATE a changed
-- value is refused with 42501: `budget_plans` id, year, created_at; `budget_category_sides`
-- plan_id, category_id; `budget_lines` id, plan_id, kind, category_id; `budget_drobne_members`
-- plan_id, category_id; `budget_line_months` line_id, month, currency; `budget_items` id, plan_id,
-- created_at; `budget_item_payments` and `budget_item_refunds` id, item_id, currency (a currency
-- other than 'PLN' is refused for every role and route by its check, 23514). On INSERT a member's
-- `created_at` (plans, items) is now(). So the invariant and no-payment triggers below need INSERT,
-- plus UPDATE of a key column, which only `postgres` can make.
--
-- THE PLAN'S STATUS. A member can never set `status`, `approved_at` or `approved_by`, by any write:
-- a member's INSERT that names anything but a draft (`status` 'draft', both approval columns null)
-- is REFUSED (42501), not corrected — so a direct POST never believes it made an approved plan; an
-- UPDATE that changes any of the three is refused (42501), so `approved` never goes back to `draft`
-- for a member either. `budget_plans_approval_check` keeps both approval columns null on a draft
-- and both set on an approved plan, for every role. The pin yields only to the table owner: B2's
-- approve path will be an owner-run write in the `split_save_requests` pattern (20261009110000 §1:
-- a request table whose BEFORE INSERT `security definer` trigger, revoked from every application
-- role, does the work and returns NULL). Inside it `current_user` is the owner, so this guard lets
-- it through, and no definer function becomes executable by `authenticated`.
--
-- DROBNE OR A LINE, NEVER BOTH. A category is either a member of its plan's Drobne or has its own
-- `category` line in that plan. `budget_line_drobne_exclusive()` (lines) and
-- `budget_drobne_line_exclusive()` (memberships), BEFORE INSERT or UPDATE of a key column, first
-- lock the side row (`plan_id`, `category_id`) FOR NO KEY UPDATE and only then look for the other
-- kind of row. Two transactions adding a line and a membership for one pair therefore queue on
-- that row lock, and the second's check (a new statement, a new snapshot under READ COMMITTED)
-- sees the first's committed row. The lock is never FOR UPDATE on the plan row: inserting a side
-- already holds KEY SHARE on the plan, and FOR UPDATE would deadlock with it; FOR NO KEY UPDATE on
-- the side row conflicts only with itself (and with a member's update of the side), not with the
-- KEY SHARE that a line's or membership's own foreign key takes. The guarantee is for READ
-- COMMITTED, the isolation PostgREST and the RPCs use.
--
-- THE REFUND TWO WAYS. A month's `refund_minor` other than 0 on a line that is not refunded is
-- refused (BU005), checked with the line locked FOR SHARE (as `guard_manual_balance` locks its
-- item, 20261004120000:333); turning a line's `refunded` from true to false is refused while any
-- of its months has `refund_minor` <> 0 (BU006) — the UPDATE locks the line row before the check,
-- so the two queue. B4b zeroes the refunds first, then turns `refunded` off, in one transaction.
-- Likewise a refund only on a `wydatek` item (BU007, the item locked FOR SHARE), and an item's
-- `kind` going to `wplyw` is refused while it has refunds (BU008). A `drobne` line is never
-- refunded (`budget_lines_drobne_not_refunded_check`).
--
-- NO ITEM WITHOUT A PAYMENT (AC29, the database side). A `deferrable initially deferred` constraint
-- trigger named `budget_items_need_payment`, on `budget_items` (AFTER INSERT, and UPDATE OF id,
-- which only `postgres` can make; both check the row's NEW id) and on `budget_item_payments` (AFTER
-- DELETE, and UPDATE OF item_id, also `postgres` only; they check the OLD item_id), refuses a
-- commit that leaves an existing item with no payment (BU009). The UPDATE OF id event exists
-- because the check queued at insert looks up the id the item had then: an item inserted with no
-- payment and then given a new id in the same transaction would otherwise find nothing at commit
-- and pass, with nothing checking the new id (verifier, round 2). Both constraint triggers
-- share the name, so `set constraints budget_items_need_payment immediate` (B4b, before its RPC
-- returns, to map the error inside SQL) switches both. At commit it first takes the item row FOR NO
-- KEY UPDATE and stops if the item is gone (a deleted item and its cascaded payments pass), then
-- counts: two transactions each deleting one of an item's two payments serialise on that lock and
-- the second one fails (under READ COMMITTED, as above). Not FOR UPDATE: a payment insert holds
-- KEY SHARE on its item. One transaction inserting an item and then its payments passes. The
-- screen's copy ("Dodaj co najmniej jedną płatność") is B4b's mapping of BU009.
--
-- CATEGORIES (AC11, AC26, §11's restore rule). After a category is inserted (members insert through
-- `add_category`, 20261003110000), every existing plan gets its side — `przychody` if
-- `color_group = 'przychody'`, else `poza_planem` if `is_own_transfer`, else `wydatki` — and, unless
-- the side is `poza_planem`, a `category` line with 12 zero months. When `active` goes false -> true
-- (`restore_category`), every plan without the category's side gets it, as above, and every plan
-- where its side is not `poza_planem` and it has neither a line nor a Drobne membership gets a zero
-- line with 12 months. Retiring a category (true -> false) does nothing here (AC27/AC28 are read
-- rules, B5a). Both triggers write into approved plans too, and take `budget_plans` in SHARE mode
-- first: a plan being created concurrently is either committed before the category's rows are
-- written (and gets them) or its creation waits until the category is committed (and B4b, reading
-- the categories after inserting the plan row, sees it). No category RPC changes.
-- REQUIREMENTS ON B4b that follow from these locks: its create-plan RPC reads `categories` in a
-- statement AFTER it has inserted the plan row (so a category committed meanwhile is either seen
-- there or gets its rows from this trigger); and every multi-row write inserts lines and Drobne
-- memberships in `category_id` order (the side-row locks above are then always taken in one order,
-- so two such writes cannot deadlock on them).
--
-- THE LOG (AC42). `activity_log_entity_check` widens with `budget_plan`, `budget_side`,
-- `budget_line`, `budget_line_month`, `budget_drobne`, `budget_item`, `budget_item_payment`,
-- `budget_item_refund`. One `log_budget_*_changes()` per table, in manual_balances' shape: an
-- insert is one whole-row entry; an update one field-level entry per changed watched column, old ->
-- new, nothing when none changed; a delete one whole-row entry of the old row (`action` 'delete').
-- `actor` is `auth.uid()` (null for `postgres` with no request, e.g. B6's import), `source` is
-- `public.activity_log_source('manual')`. `entity_id` is the row's id, or for a composite key a
-- stable text key: `plan_id:category_id` (sides, Drobne), `line_id:month` (months). Rows written
-- by the category triggers are logged too: they are changes. Watched columns:
--   budget_plan          year, status, approved_at, approved_by
--   budget_side          side, plan_id, category_id
--   budget_line          mode, refunded, refund_percent, refund_delay, kind, category_id, plan_id
--   budget_line_month    amount_minor, edited, refund_minor, refund_edited, month, line_id, currency
--   budget_drobne        plan_id, category_id
--   budget_item          name, kind, category_id, suggestion, plan_id
--   budget_item_payment  month, amount_minor, item_id, currency
--   budget_item_refund   month, amount_minor, item_id, currency
-- (every user-editable column, plus the key columns only `postgres` can change, so a repair shows.)
--
-- ERROR CODES. Custom SQLSTATEs of class `BU` ("budget", a prefix no other migration uses), raised
-- with `using errcode`; the message begins with the same code.
--
--   BU001  an item's name is empty (null, or only whitespace, U+00A0 included) after trimming
--   BU002  an item's name is longer than 80 characters after trimming (B6 reports a longer name
--          from its TSV rather than cutting it)
--   BU003  a category line for a category that is a Drobne member in that plan
--   BU004  a Drobne membership for a category that has its own line in that plan
--   BU005  a month's refund other than 0 on a line that is not refunded
--   BU006  `refunded` turned off while a month of the line has a refund other than 0
--   BU007  a refund on an item that is not a `wydatek`
--   BU008  an item's kind changed to `wplyw` while it has refunds
--   BU009  at commit: an item with no payment
--
-- Other refusals keep PostgreSQL's own codes: 42501 for a caller who is not a household member
-- (RLS), for a role with no privilege, and for a member who forges a pinned field or the plan's
-- status (above, as manual_balances does); 23505 for a second plan for a year
-- (`budget_plans_year_key`), a second side or membership for a pair, a second line for a category
-- (`budget_lines_plan_category_key`), a second Drobne line (`budget_lines_one_drobne_key`), a second
-- row for a line's month; 23503 for a line or membership whose category has no side in the plan, or
-- a side deleted while a line or membership uses it; and 23514 for these named checks:
--   budget_plans_year_check (2000-2100), budget_plans_status_check, budget_plans_approval_check;
--   budget_category_sides_side_check;
--   budget_lines_kind_check, budget_lines_mode_check, budget_lines_category_kind_check (a category
--   iff kind = 'category'), budget_lines_refund_percent_check (0-100, AC20),
--   budget_lines_refund_delay_check (0-6, AC20), budget_lines_refund_set_check (p and n both set iff
--   refunded), budget_lines_drobne_not_refunded_check;
--   budget_line_months_month_check (1-12), budget_line_months_amount_check and
--   budget_line_months_refund_check (-999999999999999..999999999999999: a prefilled net can be
--   negative or zero), budget_line_months_currency_check ('PLN');
--   budget_items_name_check (trimmed, 1-80), budget_items_kind_check;
--   budget_item_payments_month_check, budget_item_payments_amount_check (> 0, at most
--   999999999999999, AC30), budget_item_payments_currency_check, budget_item_refunds_month_check,
--   budget_item_refunds_amount_check, budget_item_refunds_currency_check.

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------

create table public.budget_plans (
  id uuid primary key default gen_random_uuid(),
  -- AC1: at most one plan per calendar year.
  year smallint not null
    constraint budget_plans_year_key unique
    constraint budget_plans_year_check check (year between 2000 and 2100),
  status text not null default 'draft'
    constraint budget_plans_status_check check (status in ('draft', 'approved')),
  approved_at timestamptz,
  -- No foreign key, like `manual_balances.entered_by`: a removed user must not remove history.
  approved_by uuid,
  created_at timestamptz not null default now(),
  constraint budget_plans_approval_check check (
    (status = 'draft' and approved_at is null and approved_by is null)
    or (status = 'approved' and approved_at is not null and approved_by is not null)
  )
);

create table public.budget_category_sides (
  plan_id uuid not null references public.budget_plans (id) on delete cascade,
  category_id uuid not null references public.categories (id) on delete no action,
  side text not null
    constraint budget_category_sides_side_check check (side in ('wydatki', 'przychody', 'poza_planem')),
  primary key (plan_id, category_id)
);

create table public.budget_lines (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references public.budget_plans (id) on delete cascade,
  kind text not null
    constraint budget_lines_kind_check check (kind in ('category', 'drobne')),
  category_id uuid references public.categories (id) on delete no action,
  mode text not null default 'average'
    constraint budget_lines_mode_check check (mode in ('average', 'last_year')),
  refunded boolean not null default false,
  refund_percent smallint
    constraint budget_lines_refund_percent_check check (refund_percent between 0 and 100),
  refund_delay smallint
    constraint budget_lines_refund_delay_check check (refund_delay between 0 and 6),
  constraint budget_lines_category_kind_check check ((kind = 'drobne') = (category_id is null)),
  constraint budget_lines_refund_set_check check (
    (refunded and refund_percent is not null and refund_delay is not null)
    or (not refunded and refund_percent is null and refund_delay is null)
  ),
  -- Spec 4.4: refunded lines and Drobne are both Wydatki lines; Drobne itself has no refund.
  constraint budget_lines_drobne_not_refunded_check check (not (kind = 'drobne' and refunded)),
  -- One line per category per plan; the Drobne line's null category is not compared (NULLs are
  -- distinct), the partial index below gives it its own limit.
  constraint budget_lines_plan_category_key unique (plan_id, category_id),
  -- A line only for a category with a side in that plan.
  constraint budget_lines_side_fkey foreign key (plan_id, category_id)
    references public.budget_category_sides (plan_id, category_id)
);

create unique index budget_lines_one_drobne_key on public.budget_lines (plan_id) where kind = 'drobne';

create table public.budget_drobne_members (
  plan_id uuid not null references public.budget_plans (id) on delete cascade,
  category_id uuid not null references public.categories (id) on delete no action,
  primary key (plan_id, category_id),
  constraint budget_drobne_members_side_fkey foreign key (plan_id, category_id)
    references public.budget_category_sides (plan_id, category_id)
);

create table public.budget_line_months (
  line_id uuid not null references public.budget_lines (id) on delete cascade,
  -- 1-12 within the plan's year (AC30).
  month smallint not null
    constraint budget_line_months_month_check check (month between 1 and 12),
  -- Zero or negative is valid (a prefilled net can be negative). The bound is manual_balances'
  -- 15 digits, below Number.MAX_SAFE_INTEGER.
  amount_minor bigint not null default 0
    constraint budget_line_months_amount_check
      check (amount_minor between -999999999999999 and 999999999999999),
  currency char(3) not null default 'PLN'
    constraint budget_line_months_currency_check check (currency = 'PLN'),
  -- The month's amount was hand-edited.
  edited boolean not null default false,
  -- Stored resolved (§11): written by B4b from _shared/budget/, never computed here.
  refund_minor bigint not null default 0
    constraint budget_line_months_refund_check
      check (refund_minor between -999999999999999 and 999999999999999),
  refund_edited boolean not null default false,
  primary key (line_id, month)
);

create table public.budget_items (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references public.budget_plans (id) on delete cascade,
  name text not null
    constraint budget_items_name_check
      check (
        name = regexp_replace(name, '^[[:space:] ]+|[[:space:] ]+$', '', 'g')
        and char_length(name) between 1 and 80
      ),
  kind text not null
    constraint budget_items_kind_check check (kind in ('wydatek', 'wplyw')),
  category_id uuid not null references public.categories (id) on delete no action,
  suggestion boolean not null default false,
  created_at timestamptz not null default now()
);

create index budget_items_plan_id_idx on public.budget_items (plan_id);

-- Several payments (refunds) in one month are allowed: no unique key on (item_id, month).
create table public.budget_item_payments (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.budget_items (id) on delete cascade,
  month smallint not null
    constraint budget_item_payments_month_check check (month between 1 and 12),
  amount_minor bigint not null
    constraint budget_item_payments_amount_check check (amount_minor > 0 and amount_minor <= 999999999999999),
  currency char(3) not null default 'PLN'
    constraint budget_item_payments_currency_check check (currency = 'PLN')
);

create index budget_item_payments_item_id_idx on public.budget_item_payments (item_id);

create table public.budget_item_refunds (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.budget_items (id) on delete cascade,
  month smallint not null
    constraint budget_item_refunds_month_check check (month between 1 and 12),
  amount_minor bigint not null
    constraint budget_item_refunds_amount_check check (amount_minor > 0 and amount_minor <= 999999999999999),
  currency char(3) not null default 'PLN'
    constraint budget_item_refunds_currency_check check (currency = 'PLN')
);

create index budget_item_refunds_item_id_idx on public.budget_item_refunds (item_id);

alter table public.budget_plans enable row level security;
alter table public.budget_category_sides enable row level security;
alter table public.budget_lines enable row level security;
alter table public.budget_drobne_members enable row level security;
alter table public.budget_line_months enable row level security;
alter table public.budget_items enable row level security;
alter table public.budget_item_payments enable row level security;
alter table public.budget_item_refunds enable row level security;

-- budget_plans: no delete.
create policy budget_plans_select on public.budget_plans
  for select to authenticated using (public.is_household_member());
create policy budget_plans_insert on public.budget_plans
  for insert to authenticated with check (public.is_household_member());
create policy budget_plans_update on public.budget_plans
  for update to authenticated
  using (public.is_household_member()) with check (public.is_household_member());

create policy budget_category_sides_select on public.budget_category_sides
  for select to authenticated using (public.is_household_member());
create policy budget_category_sides_insert on public.budget_category_sides
  for insert to authenticated with check (public.is_household_member());
create policy budget_category_sides_update on public.budget_category_sides
  for update to authenticated
  using (public.is_household_member()) with check (public.is_household_member());
create policy budget_category_sides_delete on public.budget_category_sides
  for delete to authenticated using (public.is_household_member());

create policy budget_lines_select on public.budget_lines
  for select to authenticated using (public.is_household_member());
create policy budget_lines_insert on public.budget_lines
  for insert to authenticated with check (public.is_household_member());
create policy budget_lines_update on public.budget_lines
  for update to authenticated
  using (public.is_household_member()) with check (public.is_household_member());
create policy budget_lines_delete on public.budget_lines
  for delete to authenticated using (public.is_household_member());

create policy budget_drobne_members_select on public.budget_drobne_members
  for select to authenticated using (public.is_household_member());
create policy budget_drobne_members_insert on public.budget_drobne_members
  for insert to authenticated with check (public.is_household_member());
create policy budget_drobne_members_update on public.budget_drobne_members
  for update to authenticated
  using (public.is_household_member()) with check (public.is_household_member());
create policy budget_drobne_members_delete on public.budget_drobne_members
  for delete to authenticated using (public.is_household_member());

-- budget_line_months: no delete; a line's months go only by the cascade from the line.
create policy budget_line_months_select on public.budget_line_months
  for select to authenticated using (public.is_household_member());
create policy budget_line_months_insert on public.budget_line_months
  for insert to authenticated with check (public.is_household_member());
create policy budget_line_months_update on public.budget_line_months
  for update to authenticated
  using (public.is_household_member()) with check (public.is_household_member());

create policy budget_items_select on public.budget_items
  for select to authenticated using (public.is_household_member());
create policy budget_items_insert on public.budget_items
  for insert to authenticated with check (public.is_household_member());
create policy budget_items_update on public.budget_items
  for update to authenticated
  using (public.is_household_member()) with check (public.is_household_member());
create policy budget_items_delete on public.budget_items
  for delete to authenticated using (public.is_household_member());

create policy budget_item_payments_select on public.budget_item_payments
  for select to authenticated using (public.is_household_member());
create policy budget_item_payments_insert on public.budget_item_payments
  for insert to authenticated with check (public.is_household_member());
create policy budget_item_payments_update on public.budget_item_payments
  for update to authenticated
  using (public.is_household_member()) with check (public.is_household_member());
create policy budget_item_payments_delete on public.budget_item_payments
  for delete to authenticated using (public.is_household_member());

create policy budget_item_refunds_select on public.budget_item_refunds
  for select to authenticated using (public.is_household_member());
create policy budget_item_refunds_insert on public.budget_item_refunds
  for insert to authenticated with check (public.is_household_member());
create policy budget_item_refunds_update on public.budget_item_refunds
  for update to authenticated
  using (public.is_household_member()) with check (public.is_household_member());
create policy budget_item_refunds_delete on public.budget_item_refunds
  for delete to authenticated using (public.is_household_member());

revoke all on table public.budget_plans from public, anon, authenticated, service_role;
revoke all on table public.budget_category_sides from public, anon, authenticated, service_role;
revoke all on table public.budget_lines from public, anon, authenticated, service_role;
revoke all on table public.budget_drobne_members from public, anon, authenticated, service_role;
revoke all on table public.budget_line_months from public, anon, authenticated, service_role;
revoke all on table public.budget_items from public, anon, authenticated, service_role;
revoke all on table public.budget_item_payments from public, anon, authenticated, service_role;
revoke all on table public.budget_item_refunds from public, anon, authenticated, service_role;

grant select, insert, update on table public.budget_plans to authenticated;
grant select, insert, update, delete on table public.budget_category_sides to authenticated;
grant select, insert, update, delete on table public.budget_lines to authenticated;
grant select, insert, update, delete on table public.budget_drobne_members to authenticated;
grant select, insert, update on table public.budget_line_months to authenticated;
grant select, insert, update, delete on table public.budget_items to authenticated;
grant select, insert, update, delete on table public.budget_item_payments to authenticated;
grant select, insert, update, delete on table public.budget_item_refunds to authenticated;

grant select on table
  public.budget_plans, public.budget_category_sides, public.budget_lines,
  public.budget_drobne_members, public.budget_line_months, public.budget_items,
  public.budget_item_payments, public.budget_item_refunds
  to service_role;

-- ---------------------------------------------------------------------------
-- 2. The activity log (AC42)
-- ---------------------------------------------------------------------------

alter table public.activity_log drop constraint activity_log_entity_check;
alter table public.activity_log add constraint activity_log_entity_check
  check (entity in (
    'transaction', 'merchant_category', 'merchant_setting', 'month', 'comment', 'category',
    'manual_item', 'manual_balance',
    'budget_plan', 'budget_side', 'budget_line', 'budget_line_month', 'budget_drobne',
    'budget_item', 'budget_item_payment', 'budget_item_refund'
  ));

-- Each function below: an insert is one whole-row entry; an update one field-level entry per
-- changed watched column, old -> new; a delete one whole-row entry of the old row.

create function public.log_budget_plan_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_watched constant text[] := array['year', 'status', 'approved_at', 'approved_by'];
  v_field text;
  v_old jsonb;
  v_new jsonb;
begin
  if tg_op = 'INSERT' then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (auth.uid(), 'budget_plan', new.id::text, 'insert', null, null, to_jsonb(new),
            public.activity_log_source('manual'));
  elsif tg_op = 'DELETE' then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (auth.uid(), 'budget_plan', old.id::text, 'delete', null, to_jsonb(old), null,
            public.activity_log_source('manual'));
  else
    foreach v_field in array v_watched loop
      v_old := to_jsonb(old) -> v_field;
      v_new := to_jsonb(new) -> v_field;
      if v_old is distinct from v_new then
        insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
        values (auth.uid(), 'budget_plan', new.id::text, 'update', v_field,
                nullif(v_old, 'null'::jsonb), nullif(v_new, 'null'::jsonb),
                public.activity_log_source('manual'));
      end if;
    end loop;
  end if;
  return null;
end;
$$;

create function public.log_budget_side_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_watched constant text[] := array['side', 'plan_id', 'category_id'];
  v_field text;
  v_old jsonb;
  v_new jsonb;
begin
  if tg_op = 'INSERT' then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (auth.uid(), 'budget_side', new.plan_id::text || ':' || new.category_id::text, 'insert',
            null, null, to_jsonb(new), public.activity_log_source('manual'));
  elsif tg_op = 'DELETE' then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (auth.uid(), 'budget_side', old.plan_id::text || ':' || old.category_id::text, 'delete',
            null, to_jsonb(old), null, public.activity_log_source('manual'));
  else
    foreach v_field in array v_watched loop
      v_old := to_jsonb(old) -> v_field;
      v_new := to_jsonb(new) -> v_field;
      if v_old is distinct from v_new then
        insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
        values (auth.uid(), 'budget_side', new.plan_id::text || ':' || new.category_id::text, 'update',
                v_field, nullif(v_old, 'null'::jsonb), nullif(v_new, 'null'::jsonb),
                public.activity_log_source('manual'));
      end if;
    end loop;
  end if;
  return null;
end;
$$;

create function public.log_budget_line_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_watched constant text[] := array[
    'mode', 'refunded', 'refund_percent', 'refund_delay', 'kind', 'category_id', 'plan_id'
  ];
  v_field text;
  v_old jsonb;
  v_new jsonb;
begin
  if tg_op = 'INSERT' then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (auth.uid(), 'budget_line', new.id::text, 'insert', null, null, to_jsonb(new),
            public.activity_log_source('manual'));
  elsif tg_op = 'DELETE' then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (auth.uid(), 'budget_line', old.id::text, 'delete', null, to_jsonb(old), null,
            public.activity_log_source('manual'));
  else
    foreach v_field in array v_watched loop
      v_old := to_jsonb(old) -> v_field;
      v_new := to_jsonb(new) -> v_field;
      if v_old is distinct from v_new then
        insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
        values (auth.uid(), 'budget_line', new.id::text, 'update', v_field,
                nullif(v_old, 'null'::jsonb), nullif(v_new, 'null'::jsonb),
                public.activity_log_source('manual'));
      end if;
    end loop;
  end if;
  return null;
end;
$$;

create function public.log_budget_line_month_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_watched constant text[] := array[
    'amount_minor', 'edited', 'refund_minor', 'refund_edited', 'month', 'line_id', 'currency'
  ];
  v_field text;
  v_old jsonb;
  v_new jsonb;
begin
  if tg_op = 'INSERT' then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (auth.uid(), 'budget_line_month', new.line_id::text || ':' || new.month::text, 'insert',
            null, null, to_jsonb(new), public.activity_log_source('manual'));
  elsif tg_op = 'DELETE' then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (auth.uid(), 'budget_line_month', old.line_id::text || ':' || old.month::text, 'delete',
            null, to_jsonb(old), null, public.activity_log_source('manual'));
  else
    foreach v_field in array v_watched loop
      v_old := to_jsonb(old) -> v_field;
      v_new := to_jsonb(new) -> v_field;
      if v_old is distinct from v_new then
        insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
        values (auth.uid(), 'budget_line_month', new.line_id::text || ':' || new.month::text, 'update',
                v_field, nullif(v_old, 'null'::jsonb), nullif(v_new, 'null'::jsonb),
                public.activity_log_source('manual'));
      end if;
    end loop;
  end if;
  return null;
end;
$$;

create function public.log_budget_drobne_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_watched constant text[] := array['plan_id', 'category_id'];
  v_field text;
  v_old jsonb;
  v_new jsonb;
begin
  if tg_op = 'INSERT' then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (auth.uid(), 'budget_drobne', new.plan_id::text || ':' || new.category_id::text, 'insert',
            null, null, to_jsonb(new), public.activity_log_source('manual'));
  elsif tg_op = 'DELETE' then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (auth.uid(), 'budget_drobne', old.plan_id::text || ':' || old.category_id::text, 'delete',
            null, to_jsonb(old), null, public.activity_log_source('manual'));
  else
    foreach v_field in array v_watched loop
      v_old := to_jsonb(old) -> v_field;
      v_new := to_jsonb(new) -> v_field;
      if v_old is distinct from v_new then
        insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
        values (auth.uid(), 'budget_drobne', new.plan_id::text || ':' || new.category_id::text, 'update',
                v_field, nullif(v_old, 'null'::jsonb), nullif(v_new, 'null'::jsonb),
                public.activity_log_source('manual'));
      end if;
    end loop;
  end if;
  return null;
end;
$$;

create function public.log_budget_item_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_watched constant text[] := array['name', 'kind', 'category_id', 'suggestion', 'plan_id'];
  v_field text;
  v_old jsonb;
  v_new jsonb;
begin
  if tg_op = 'INSERT' then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (auth.uid(), 'budget_item', new.id::text, 'insert', null, null, to_jsonb(new),
            public.activity_log_source('manual'));
  elsif tg_op = 'DELETE' then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (auth.uid(), 'budget_item', old.id::text, 'delete', null, to_jsonb(old), null,
            public.activity_log_source('manual'));
  else
    foreach v_field in array v_watched loop
      v_old := to_jsonb(old) -> v_field;
      v_new := to_jsonb(new) -> v_field;
      if v_old is distinct from v_new then
        insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
        values (auth.uid(), 'budget_item', new.id::text, 'update', v_field,
                nullif(v_old, 'null'::jsonb), nullif(v_new, 'null'::jsonb),
                public.activity_log_source('manual'));
      end if;
    end loop;
  end if;
  return null;
end;
$$;

create function public.log_budget_item_payment_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_watched constant text[] := array['month', 'amount_minor', 'item_id', 'currency'];
  v_field text;
  v_old jsonb;
  v_new jsonb;
begin
  if tg_op = 'INSERT' then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (auth.uid(), 'budget_item_payment', new.id::text, 'insert', null, null, to_jsonb(new),
            public.activity_log_source('manual'));
  elsif tg_op = 'DELETE' then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (auth.uid(), 'budget_item_payment', old.id::text, 'delete', null, to_jsonb(old), null,
            public.activity_log_source('manual'));
  else
    foreach v_field in array v_watched loop
      v_old := to_jsonb(old) -> v_field;
      v_new := to_jsonb(new) -> v_field;
      if v_old is distinct from v_new then
        insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
        values (auth.uid(), 'budget_item_payment', new.id::text, 'update', v_field,
                nullif(v_old, 'null'::jsonb), nullif(v_new, 'null'::jsonb),
                public.activity_log_source('manual'));
      end if;
    end loop;
  end if;
  return null;
end;
$$;

create function public.log_budget_item_refund_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_watched constant text[] := array['month', 'amount_minor', 'item_id', 'currency'];
  v_field text;
  v_old jsonb;
  v_new jsonb;
begin
  if tg_op = 'INSERT' then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (auth.uid(), 'budget_item_refund', new.id::text, 'insert', null, null, to_jsonb(new),
            public.activity_log_source('manual'));
  elsif tg_op = 'DELETE' then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (auth.uid(), 'budget_item_refund', old.id::text, 'delete', null, to_jsonb(old), null,
            public.activity_log_source('manual'));
  else
    foreach v_field in array v_watched loop
      v_old := to_jsonb(old) -> v_field;
      v_new := to_jsonb(new) -> v_field;
      if v_old is distinct from v_new then
        insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
        values (auth.uid(), 'budget_item_refund', new.id::text, 'update', v_field,
                nullif(v_old, 'null'::jsonb), nullif(v_new, 'null'::jsonb),
                public.activity_log_source('manual'));
      end if;
    end loop;
  end if;
  return null;
end;
$$;

revoke all on function public.log_budget_plan_changes() from public, anon, authenticated, service_role;
revoke all on function public.log_budget_side_changes() from public, anon, authenticated, service_role;
revoke all on function public.log_budget_line_changes() from public, anon, authenticated, service_role;
revoke all on function public.log_budget_line_month_changes() from public, anon, authenticated, service_role;
revoke all on function public.log_budget_drobne_changes() from public, anon, authenticated, service_role;
revoke all on function public.log_budget_item_changes() from public, anon, authenticated, service_role;
revoke all on function public.log_budget_item_payment_changes() from public, anon, authenticated, service_role;
revoke all on function public.log_budget_item_refund_changes() from public, anon, authenticated, service_role;

create trigger budget_plans_activity_log
  after insert or update or delete on public.budget_plans
  for each row execute function public.log_budget_plan_changes();
create trigger budget_category_sides_activity_log
  after insert or update or delete on public.budget_category_sides
  for each row execute function public.log_budget_side_changes();
create trigger budget_lines_activity_log
  after insert or update or delete on public.budget_lines
  for each row execute function public.log_budget_line_changes();
create trigger budget_line_months_activity_log
  after insert or update or delete on public.budget_line_months
  for each row execute function public.log_budget_line_month_changes();
create trigger budget_drobne_members_activity_log
  after insert or update or delete on public.budget_drobne_members
  for each row execute function public.log_budget_drobne_changes();
create trigger budget_items_activity_log
  after insert or update or delete on public.budget_items
  for each row execute function public.log_budget_item_changes();
create trigger budget_item_payments_activity_log
  after insert or update or delete on public.budget_item_payments
  for each row execute function public.log_budget_item_payment_changes();
create trigger budget_item_refunds_activity_log
  after insert or update or delete on public.budget_item_refunds
  for each row execute function public.log_budget_item_refund_changes();

-- ---------------------------------------------------------------------------
-- 3. BEFORE triggers: pinned fields and validation (invoker); Drobne or a line (definer)
-- ---------------------------------------------------------------------------

create function public.guard_budget_plan()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if current_user = 'authenticated' then
    if tg_op = 'INSERT' then
      -- Refused, not corrected: a member creates only a draft.
      if new.status is distinct from 'draft' or new.approved_at is not null or new.approved_by is not null then
        raise exception 'budget_plans: a member creates a plan only as a draft' using errcode = '42501';
      end if;
      new.created_at := now();
    else
      if new.id is distinct from old.id or new.year is distinct from old.year
         or new.created_at is distinct from old.created_at then
        raise exception 'budget_plans: id, year and created_at cannot be changed' using errcode = '42501';
      end if;
      if new.status is distinct from old.status or new.approved_at is distinct from old.approved_at
         or new.approved_by is distinct from old.approved_by then
        raise exception 'budget_plans: status, approved_at and approved_by are set only by the approval'
          using errcode = '42501';
      end if;
    end if;
  end if;
  return new;
end;
$$;

create function public.guard_budget_category_side()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if current_user = 'authenticated'
     and (new.plan_id is distinct from old.plan_id or new.category_id is distinct from old.category_id) then
    raise exception 'budget_category_sides: plan_id and category_id cannot be changed' using errcode = '42501';
  end if;
  return new;
end;
$$;

create function public.guard_budget_line()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if current_user = 'authenticated'
     and (new.id is distinct from old.id or new.plan_id is distinct from old.plan_id
          or new.kind is distinct from old.kind or new.category_id is distinct from old.category_id) then
    raise exception 'budget_lines: id, plan_id, kind and category_id cannot be changed' using errcode = '42501';
  end if;
  -- The other side of BU005: the UPDATE holds this line's row lock, so a month's refund written
  -- under FOR SHARE on the line has either committed (and is seen here) or waits.
  if old.refunded and not new.refunded
     and exists (select 1 from public.budget_line_months as m where m.line_id = old.id and m.refund_minor <> 0) then
    raise exception 'BU006: the line has months with a refund; zero them before turning the refund off'
      using errcode = 'BU006';
  end if;
  return new;
end;
$$;

create function public.guard_budget_drobne_member()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if current_user = 'authenticated'
     and (new.plan_id is distinct from old.plan_id or new.category_id is distinct from old.category_id) then
    raise exception 'budget_drobne_members: plan_id and category_id cannot be changed' using errcode = '42501';
  end if;
  return new;
end;
$$;

create function public.guard_budget_line_month()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_refunded boolean;
begin
  if tg_op = 'UPDATE' and current_user = 'authenticated'
     and (new.line_id is distinct from old.line_id or new.month is distinct from old.month
          or new.currency is distinct from old.currency) then
    raise exception 'budget_line_months: line_id, month and currency cannot be changed' using errcode = '42501';
  end if;
  if new.refund_minor is distinct from 0
     and (tg_op = 'INSERT' or new.refund_minor is distinct from old.refund_minor
          or new.line_id is distinct from old.line_id) then
    -- FOR SHARE: turning the refund off (an update of the line) cannot slip between this check and
    -- the write, while two writers of one line's months do not block each other.
    select l.refunded into v_refunded from public.budget_lines as l where l.id = new.line_id for share;
    -- A missing line is left to the foreign key (23503).
    if found and not v_refunded then
      raise exception 'BU005: a refund on a line that is not refunded' using errcode = 'BU005';
    end if;
  end if;
  return new;
end;
$$;

create function public.guard_budget_item()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  -- Trim every edge whitespace, the no-break space an iPhone paste carries included.
  new.name := regexp_replace(coalesce(new.name, ''), '^[[:space:] ]+|[[:space:] ]+$', '', 'g');
  if new.name = '' then
    raise exception 'BU001: the item name is empty' using errcode = 'BU001';
  end if;
  if char_length(new.name) > 80 then
    raise exception 'BU002: the item name is longer than 80 characters' using errcode = 'BU002';
  end if;

  if current_user = 'authenticated' then
    if tg_op = 'INSERT' then
      new.created_at := now();
    elsif new.id is distinct from old.id or new.plan_id is distinct from old.plan_id
          or new.created_at is distinct from old.created_at then
      raise exception 'budget_items: id, plan_id and created_at cannot be changed' using errcode = '42501';
    end if;
  end if;

  -- The other side of BU007: the UPDATE holds this item's row lock, so a refund inserted under
  -- FOR SHARE on the item has either committed (and is seen here) or waits.
  if tg_op = 'UPDATE' and new.kind is distinct from 'wydatek' and old.kind = 'wydatek'
     and exists (select 1 from public.budget_item_refunds as r where r.item_id = old.id) then
    raise exception 'BU008: the item has refunds; only a wydatek has refunds' using errcode = 'BU008';
  end if;
  return new;
end;
$$;

create function public.guard_budget_item_payment()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if current_user = 'authenticated'
     and (new.id is distinct from old.id or new.item_id is distinct from old.item_id
          or new.currency is distinct from old.currency) then
    raise exception 'budget_item_payments: id, item_id and currency cannot be changed' using errcode = '42501';
  end if;
  return new;
end;
$$;

create function public.guard_budget_item_refund()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_kind text;
begin
  if tg_op = 'UPDATE' and current_user = 'authenticated'
     and (new.id is distinct from old.id or new.item_id is distinct from old.item_id
          or new.currency is distinct from old.currency) then
    raise exception 'budget_item_refunds: id, item_id and currency cannot be changed' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' or new.item_id is distinct from old.item_id then
    -- FOR SHARE: a kind change (an update of the item) cannot slip between this check and the write.
    select i.kind into v_kind from public.budget_items as i where i.id = new.item_id for share;
    -- A missing item is left to the foreign key (23503).
    if found and v_kind is distinct from 'wydatek' then
      raise exception 'BU007: only a wydatek item has refunds' using errcode = 'BU007';
    end if;
  end if;
  return new;
end;
$$;

-- Drobne or a line: definer, so that it sees and locks every row whoever writes.
create function public.budget_line_drobne_exclusive()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.kind = 'category' and new.category_id is not null then
    -- The side row is the pair's lock (header: never FOR UPDATE on the plan row).
    perform 1 from public.budget_category_sides as s
     where s.plan_id = new.plan_id and s.category_id = new.category_id
       for no key update;
    if exists (
      select 1 from public.budget_drobne_members as d
       where d.plan_id = new.plan_id and d.category_id = new.category_id
    ) then
      raise exception 'BU003: the category is in Drobne wydatki in this plan' using errcode = 'BU003';
    end if;
  end if;
  return new;
end;
$$;

create function public.budget_drobne_line_exclusive()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform 1 from public.budget_category_sides as s
   where s.plan_id = new.plan_id and s.category_id = new.category_id
     for no key update;
  if exists (
    select 1 from public.budget_lines as l
     where l.plan_id = new.plan_id and l.category_id = new.category_id and l.kind = 'category'
  ) then
    raise exception 'BU004: the category has its own line in this plan' using errcode = 'BU004';
  end if;
  return new;
end;
$$;

revoke all on function public.guard_budget_plan() from public, anon, authenticated, service_role;
revoke all on function public.guard_budget_category_side() from public, anon, authenticated, service_role;
revoke all on function public.guard_budget_line() from public, anon, authenticated, service_role;
revoke all on function public.guard_budget_drobne_member() from public, anon, authenticated, service_role;
revoke all on function public.guard_budget_line_month() from public, anon, authenticated, service_role;
revoke all on function public.guard_budget_item() from public, anon, authenticated, service_role;
revoke all on function public.guard_budget_item_payment() from public, anon, authenticated, service_role;
revoke all on function public.guard_budget_item_refund() from public, anon, authenticated, service_role;
revoke all on function public.budget_line_drobne_exclusive() from public, anon, authenticated, service_role;
revoke all on function public.budget_drobne_line_exclusive() from public, anon, authenticated, service_role;

-- BEFORE triggers fire in name order: each table's `_guard` before its `_line_or_drobne`.
create trigger budget_plans_guard
  before insert or update on public.budget_plans
  for each row execute function public.guard_budget_plan();
create trigger budget_category_sides_guard
  before update on public.budget_category_sides
  for each row execute function public.guard_budget_category_side();
create trigger budget_lines_guard
  before update on public.budget_lines
  for each row execute function public.guard_budget_line();
create trigger budget_lines_line_or_drobne
  before insert or update of plan_id, kind, category_id on public.budget_lines
  for each row execute function public.budget_line_drobne_exclusive();
create trigger budget_drobne_members_guard
  before update on public.budget_drobne_members
  for each row execute function public.guard_budget_drobne_member();
create trigger budget_drobne_members_line_or_drobne
  before insert or update of plan_id, category_id on public.budget_drobne_members
  for each row execute function public.budget_drobne_line_exclusive();
create trigger budget_line_months_guard
  before insert or update on public.budget_line_months
  for each row execute function public.guard_budget_line_month();
create trigger budget_items_guard
  before insert or update on public.budget_items
  for each row execute function public.guard_budget_item();
create trigger budget_item_payments_guard
  before update on public.budget_item_payments
  for each row execute function public.guard_budget_item_payment();
create trigger budget_item_refunds_guard
  before insert or update on public.budget_item_refunds
  for each row execute function public.guard_budget_item_refund();

-- ---------------------------------------------------------------------------
-- 4. No item without a payment (AC29, the database side)
-- ---------------------------------------------------------------------------

create function public.check_budget_item_has_payment()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_item uuid;
begin
  if tg_table_name = 'budget_items' then
    -- INSERT or UPDATE OF id: the item's id as it is now.
    v_item := new.id;
  else
    v_item := old.item_id;
  end if;
  -- Lock first, then count (header): two transactions each deleting one of two payments queue
  -- here, and the second counts none. A gone item (deleted, its payments by cascade) passes.
  perform 1 from public.budget_items as i where i.id = v_item for no key update;
  if not found then
    return null;
  end if;
  if not exists (select 1 from public.budget_item_payments as p where p.item_id = v_item) then
    raise exception 'BU009: an item needs at least one payment' using errcode = 'BU009';
  end if;
  return null;
end;
$$;

revoke all on function public.check_budget_item_has_payment() from public, anon, authenticated, service_role;

-- One name on both tables: `set constraints budget_items_need_payment immediate` switches both.
create constraint trigger budget_items_need_payment
  after insert or update of id on public.budget_items
  deferrable initially deferred
  for each row execute function public.check_budget_item_has_payment();
create constraint trigger budget_items_need_payment
  after delete or update of item_id on public.budget_item_payments
  deferrable initially deferred
  for each row execute function public.check_budget_item_has_payment();

-- ---------------------------------------------------------------------------
-- 5. Categories: a new or restored category in every plan (AC11, AC26)
-- ---------------------------------------------------------------------------

create function public.budget_add_category_to_plans()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_side text := case
    when new.color_group = 'przychody' then 'przychody'
    when new.is_own_transfer then 'poza_planem'
    else 'wydatki'
  end;
begin
  -- A plan created concurrently either commits first (and is seen below) or waits for this one.
  lock table public.budget_plans in share mode;

  insert into public.budget_category_sides (plan_id, category_id, side)
  select p.id, new.id, v_side from public.budget_plans as p order by p.id;

  if v_side <> 'poza_planem' then
    with lines as (
      insert into public.budget_lines (plan_id, kind, category_id)
      select p.id, 'category', new.id from public.budget_plans as p order by p.id
      returning id
    )
    insert into public.budget_line_months (line_id, month)
    select l.id, m.month from lines as l cross join generate_series(1, 12) as m(month);
  end if;
  return null;
end;
$$;

create function public.budget_restore_category_in_plans()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_side text := case
    when new.color_group = 'przychody' then 'przychody'
    when new.is_own_transfer then 'poza_planem'
    else 'wydatki'
  end;
  v_plan record;
  v_line uuid;
begin
  lock table public.budget_plans in share mode;

  -- Plans where the category has no side yet (created while it was retired, or never given one).
  insert into public.budget_category_sides (plan_id, category_id, side)
  select p.id, new.id, v_side
    from public.budget_plans as p
   where not exists (
     select 1 from public.budget_category_sides as s where s.plan_id = p.id and s.category_id = new.id
   )
   order by p.id
  on conflict (plan_id, category_id) do nothing;

  -- Each side row locked first, as the Drobne-or-line triggers lock it, so the check below and a
  -- member's concurrent Drobne move queue instead of both passing.
  for v_plan in
    select s.plan_id, s.side
      from public.budget_category_sides as s
     where s.category_id = new.id
     order by s.plan_id
       for no key update
  loop
    if v_plan.side <> 'poza_planem'
       and not exists (
         select 1 from public.budget_lines as l
          where l.plan_id = v_plan.plan_id and l.category_id = new.id
       )
       and not exists (
         select 1 from public.budget_drobne_members as d
          where d.plan_id = v_plan.plan_id and d.category_id = new.id
       ) then
      insert into public.budget_lines (plan_id, kind, category_id)
      values (v_plan.plan_id, 'category', new.id)
      returning id into v_line;
      insert into public.budget_line_months (line_id, month)
      select v_line, m.month from generate_series(1, 12) as m(month);
    end if;
  end loop;
  return null;
end;
$$;

revoke all on function public.budget_add_category_to_plans() from public, anon, authenticated, service_role;
revoke all on function public.budget_restore_category_in_plans() from public, anon, authenticated, service_role;

create trigger categories_budget_add
  after insert on public.categories
  for each row execute function public.budget_add_category_to_plans();

-- Restore only: retiring (true -> false) does nothing here.
create trigger categories_budget_restore
  after update of active on public.categories
  for each row
  when (old.active is false and new.active is true)
  execute function public.budget_restore_category_in_plans();

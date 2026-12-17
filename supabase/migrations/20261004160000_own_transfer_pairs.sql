-- Sosna 4 (.ai/specs/2026-10-03-sosna-upload-and-own-transfer-pairs.md, board #78, epic #73):
-- own-transfer pairs in the database, the switch and the window, the writer, the category carry
-- and the activity-log entries. Satisfies, at the database, AC21 (the write of a planned pair),
-- AC25 (broken pairs are never re-paired automatically; HOLD and pre-2026 rows are refused), AC26
-- (the writer the runs call), AC27 (a pair is its own transaction), AC29, AC30, AC34 (the switch),
-- AC41 and AC42. The pure rule is `_shared/pairs/match.ts` (#77); the run is
-- `_shared/pairs/run.ts`. NOT here: excluding pairs from totals (AC28), the "↔" display (AC31),
-- "Rozłącz"/"Połącz" (AC32/AC33), gaps and the checklist (AC35-AC38), own numbers of synced
-- accounts and counterparty numbers from the sync (AC39/AC40).
--
-- Sections: 1. vocabulary (`pair` source); 2. the switch; 3. the pair tables and their guards;
-- 4. the writer `apply_own_transfer_pairs`; 5. the category carry; 6. the log of a formed pair.
--
-- THE SWITCH (AC34). `public.pairing_settings`, one row seeded (enabled = false, window_days =
-- null). Members and the sync may SELECT it, so the app knows whether to run; no application role
-- can write it. The owner toggles it as `postgres`:
--     update public.pairing_settings set window_days = <n>, enabled = true;
-- It lives in `public`, not `private` like `private.carry_settings`, because reading `private`
-- would need an `authenticated`-executable definer function, which
-- `tests/rls/household-access.test.ts` forbids. Pairing never runs while `window_days` is null; the
-- window is set when the owner switches pairing on (after #74's measurement).
--
-- AC41. `transaction_pair_members (transaction_id primary key, pair_id)`: a transaction can be in
-- one row at most, so under two overlapping runs the second insert of a transaction either waits
-- for the first run's commit and fails (unique_violation) or fails at once. `transaction_pairs`
-- and the members are kept consistent by a guard on each: a pair is inserted first (its own guard
-- re-checks it), a member must be the debit or the credit of its pair, and a deferred constraint
-- trigger refuses, at commit, a pair that does not have exactly its two members.
--
-- HOW A DIRECT FORGED PAIR IS REFUSED (choice, and why). `authenticated` has INSERT on the pair
-- tables through an `is_household_member()` policy, because the writer below is a `security
-- invoker` function (no new definer function executable by `authenticated`) and so runs with the
-- caller's own privileges. Everything the writer re-checks is therefore enforced a second time,
-- by the same function (`own_transfer_pair_problem`), in BEFORE INSERT guard triggers, so a direct
-- `insert into transaction_pairs` passes only if the writer would have accepted that pair: both
-- rows booked, on two different accounts, opposite directions, the same amount and currency, both
-- unpaired; for an automatic pair also not broken by a member, and the switch on. For every pair
-- the 2026-01-01 floor and `window_days`. For an automatic pair (evidence `number` or
-- `category`) the guard also enforces the EVIDENCE rule of spec 4.5 (AC22, AC23), because a
-- violation that must be impossible lives in the database: a counterparty number on either side
-- must equal the other side's account `own_number` (as stored, normalised); `number` needs at
-- least one such number; `category` needs no number on either side and an active
-- `is_own_transfer` category on both. The label must be the evidence that holds (a mismatch is
-- refused, so a pair with a matching number cannot be labelled `category`). TypeScript
-- (`_shared/pairs/match.ts`) stays the planner; THIS SQL AND THAT FILE MUST CHANGE TOGETHER.
-- `formed_at` and `formed_by` are the database's (a forged `formed_by` is overwritten).
-- A pair with evidence `manual` ("Połącz", a later task) skips the switch, the evidence rule and
-- the break mark (it may link rows a member unpaired, AC33), but keeps the window and the 2026
-- floor, and must carry the caller as `formed_by`. With `window_days` null a manual pair is
-- refused with PR003 (the writer, which is automatic-only, refuses with PR001 first).
--
-- ERROR CODES of `apply_own_transfer_pairs`: 42501 not a household member nor `service_role`;
-- PR001 pairing is off (switch off or window null); PR002 malformed argument (not an array, an
-- element without debitId / creditId, or an evidence other than `number` / `category`);
-- 22P02 a malformed uuid. A pair that no longer fits (taken meanwhile, broken, changed) is
-- skipped whole, not an error.
--
-- THE CARRY (AC29, AC30) is two triggers, both `security invoker`, both writing under
-- `finhub.source = 'pair'` (restored afterwards), which `activity_log_source` reads first, so the
-- log says `pair`, as the hold carries say `hold` (20261003130000). It never overwrites a
-- category. `clear_transaction_for_caller` is told that a `pair` write is not the member's own
-- act, as it already is for `merchant`.

-- ---------------------------------------------------------------------------
-- 1. Vocabulary
-- ---------------------------------------------------------------------------

alter table public.transactions drop constraint transactions_category_source_check;
alter table public.transactions
  add constraint transactions_category_source_check
    check (category_source in ('merchant', 'import', 'manual', 'pair'));

alter table public.activity_log drop constraint activity_log_source_check;
alter table public.activity_log
  add constraint activity_log_source_check
    check (source in ('manual', 'merchant', 'import', 'app', 'hold', 'pair'));

-- ---------------------------------------------------------------------------
-- 2. The switch and the window
-- ---------------------------------------------------------------------------

create table public.pairing_settings (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default false,
  window_days integer constraint pairing_settings_window_days_check check (window_days is null or window_days >= 0)
);

insert into public.pairing_settings (singleton, enabled, window_days) values (true, false, null);

alter table public.pairing_settings enable row level security;
create policy pairing_settings_select on public.pairing_settings
  for select to authenticated using (public.is_household_member());

revoke all on table public.pairing_settings from anon, authenticated, service_role;
grant select on table public.pairing_settings to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. The pair tables
-- ---------------------------------------------------------------------------

create table public.transaction_pairs (
  id uuid primary key default gen_random_uuid(),
  debit_id uuid not null references public.transactions (id) on delete cascade,
  credit_id uuid not null references public.transactions (id) on delete cascade,
  evidence text not null constraint transaction_pairs_evidence_check
    check (evidence in ('number', 'category', 'manual')),
  formed_at timestamptz not null default now(),
  -- Null for an automatic run; the member for a manual pair. No foreign key, like
  -- `uploaded_by`: a removed user must not remove history.
  formed_by uuid,
  constraint transaction_pairs_distinct check (debit_id <> credit_id),
  constraint transaction_pairs_formed_by_check check ((evidence = 'manual') = (formed_by is not null))
);

create table public.transaction_pair_members (
  -- AC41: the primary key is the rule.
  transaction_id uuid primary key references public.transactions (id) on delete cascade,
  pair_id uuid not null references public.transaction_pairs (id) on delete cascade
);
create index transaction_pair_members_pair_idx on public.transaction_pair_members (pair_id);

-- AC25: "a member unpaired it". Written by "Rozłącz" (a later task); only the table is here.
create table public.transaction_pair_breaks (
  transaction_id uuid primary key references public.transactions (id) on delete cascade,
  broken_at timestamptz not null default now(),
  broken_by uuid
);

alter table public.transaction_pairs enable row level security;
alter table public.transaction_pair_members enable row level security;
alter table public.transaction_pair_breaks enable row level security;

create policy transaction_pairs_select on public.transaction_pairs
  for select to authenticated using (public.is_household_member());
create policy transaction_pairs_insert on public.transaction_pairs
  for insert to authenticated with check (public.is_household_member());
create policy transaction_pair_members_select on public.transaction_pair_members
  for select to authenticated using (public.is_household_member());
create policy transaction_pair_members_insert on public.transaction_pair_members
  for insert to authenticated with check (public.is_household_member());
create policy transaction_pair_breaks_select on public.transaction_pair_breaks
  for select to authenticated using (public.is_household_member());

revoke all on table public.transaction_pairs, public.transaction_pair_members,
  public.transaction_pair_breaks from anon, authenticated, service_role;
grant select, insert on table public.transaction_pairs, public.transaction_pair_members
  to authenticated, service_role;
grant select on table public.transaction_pair_breaks to authenticated, service_role;

-- The one copy of "may these two rows be a pair". Null when they may, else the reason. `security
-- invoker`: it reads with the caller's own rights (RLS applies). It is callable by the roles that
-- write pairs and by nobody else.
create function public.own_transfer_pair_problem(p_debit uuid, p_credit uuid, p_evidence text)
returns text
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  d public.transactions;
  c public.transactions;
  s public.pairing_settings;
  d_own text;
  c_own text;
  d_cp text;
  c_cp text;
  v_number boolean;
begin
  select * into d from public.transactions as t where t.id = p_debit;
  select * into c from public.transactions as t where t.id = p_credit;
  if d.id is null or c.id is null then return 'unknown transaction'; end if;
  if d.status <> 'BOOK' or c.status <> 'BOOK' then return 'both rows must be booked'; end if;
  if d.account_id is null or c.account_id is null then return 'both rows must be on an account'; end if;
  if d.account_id = c.account_id then return 'the rows are on the same account'; end if;
  if d.direction <> 'DBIT' or c.direction <> 'CRDT' then return 'opposite directions, debit first'; end if;
  if d.amount_minor <> c.amount_minor or d.currency <> c.currency then
    return 'amount or currency differ';
  end if;
  if exists (
    select 1 from public.transaction_pair_members as m where m.transaction_id in (p_debit, p_credit)
  ) then
    return 'already paired';
  end if;
  select * into s from public.pairing_settings;
  if p_evidence <> 'manual' then
    if not coalesce(s.enabled, false) or s.window_days is null then return 'pairing is off'; end if;
    if exists (
      select 1 from public.transaction_pair_breaks as b where b.transaction_id in (p_debit, p_credit)
    ) then
      return 'broken by a member';
    end if;
  elsif s.window_days is null then
    -- A manual pair skips the switch but not the window; with no window there is nothing to hold it to.
    return 'PR003: the pairing window is not set';
  end if;
  if d.transaction_date_resolved < date '2026-01-01' or c.transaction_date_resolved < date '2026-01-01' then
    return 'resolved before 2026-01-01';
  end if;
  if abs(d.transaction_date_resolved - c.transaction_date_resolved) > s.window_days then
    return 'outside the pairing window';
  end if;

  if p_evidence <> 'manual' then
    -- The evidence rule of spec 4.5 (AC22, AC23), enforced here and planned in
    -- `_shared/pairs/match.ts`: THE TWO MUST CHANGE TOGETHER.
    select a.own_number into d_own from public.accounts as a where a.id = d.account_id;
    select a.own_number into c_own from public.accounts as a where a.id = c.account_id;
    d_cp := nullif(btrim(d.counterparty_number), '');
    c_cp := nullif(btrim(c.counterparty_number), '');
    -- A counterparty number restricts its row to the one account it names.
    if d_cp is not null and d_cp is distinct from c_own then return 'a counterparty number names another account'; end if;
    if c_cp is not null and c_cp is distinct from d_own then return 'a counterparty number names another account'; end if;
    v_number := d_cp is not null or c_cp is not null;
    if p_evidence = 'number' then
      if not v_number then return 'no counterparty number evidence'; end if;
    else
      -- `category`: no number on either side, an own-transfer category on both (S12). The label
      -- must be the evidence that holds, so a pair with a matching number is not labelled `category`.
      if v_number then return 'category evidence needs no counterparty number'; end if;
      if not exists (select 1 from public.categories as k where k.id = d.category_id and k.active and k.is_own_transfer)
         or not exists (select 1 from public.categories as k where k.id = c.category_id and k.active and k.is_own_transfer) then
        return 'category evidence needs an own-transfer category on both sides';
      end if;
    end if;
  end if;
  return null;
end;
$$;

revoke all on function public.own_transfer_pair_problem(uuid, uuid, text) from public, anon;
grant execute on function public.own_transfer_pair_problem(uuid, uuid, text) to authenticated, service_role;

create function public.guard_transaction_pair()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_problem text := public.own_transfer_pair_problem(new.debit_id, new.credit_id, new.evidence);
begin
  if v_problem is not null then
    if v_problem like 'PR003:%' then
      raise exception 'transaction_pairs: %', v_problem using errcode = 'PR003';
    end if;
    raise exception 'transaction_pairs: %', v_problem using errcode = '23514';
  end if;
  if current_user = 'authenticated' then
    new.formed_at := now();
    new.formed_by := case when new.evidence = 'manual' then auth.uid() end;
  end if;
  return new;
end;
$$;

revoke all on function public.guard_transaction_pair() from public, anon, authenticated;

create trigger transaction_pairs_guard
  before insert on public.transaction_pairs
  for each row execute function public.guard_transaction_pair();

create function public.guard_transaction_pair_member()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  perform 1 from public.transaction_pairs as p
   where p.id = new.pair_id and new.transaction_id in (p.debit_id, p.credit_id);
  if not found then
    raise exception 'transaction_pair_members: the transaction is not a side of the pair'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke all on function public.guard_transaction_pair_member() from public, anon, authenticated;

create trigger transaction_pair_members_guard
  before insert on public.transaction_pair_members
  for each row execute function public.guard_transaction_pair_member();

-- At commit, a pair has exactly its two members. Deferred, so the pair is inserted first. A pair
-- skipped inside the writer's sub-transaction takes its queued check with it.
create function public.check_transaction_pair_complete()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if (
    select count(*) from public.transaction_pair_members as m
     where m.pair_id = new.id and m.transaction_id in (new.debit_id, new.credit_id)
  ) <> 2 then
    raise exception 'transaction_pairs: a pair needs both of its sides as members'
      using errcode = '23514';
  end if;
  return null;
end;
$$;

revoke all on function public.check_transaction_pair_complete() from public, anon, authenticated;

create constraint trigger transaction_pairs_complete
  after insert on public.transaction_pairs
  deferrable initially deferred
  for each row execute function public.check_transaction_pair_complete();

-- ---------------------------------------------------------------------------
-- 4. The writer
-- ---------------------------------------------------------------------------

-- p_pairs: a jsonb array of `PlannedPair` (`_shared/pairs/match.ts`): { debitId, creditId,
-- evidence }. Returns how many pairs formed. One call is one transaction; runs are serialised by
-- an advisory lock (the primary key on the members is what makes AC41 true regardless).
create function public.apply_own_transfer_pairs(p_pairs jsonb)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_item jsonb;
  v_debit uuid;
  v_credit uuid;
  v_evidence text;
  v_pair uuid;
  v_formed integer := 0;
  v_settings public.pairing_settings;
begin
  -- `service_role` cannot execute the membership predicate, so it is asked only of the others.
  if current_user <> 'service_role' then
    if not public.is_household_member() then
      raise exception 'not a household member' using errcode = '42501';
    end if;
  end if;

  select * into v_settings from public.pairing_settings;
  if not coalesce(v_settings.enabled, false) or v_settings.window_days is null then
    raise exception 'PR001: pairing is off' using errcode = 'PR001';
  end if;

  if p_pairs is null or jsonb_typeof(p_pairs) <> 'array' then
    raise exception 'PR002: p_pairs must be an array' using errcode = 'PR002';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('apply_own_transfer_pairs', 0));

  for v_item in select e from jsonb_array_elements(p_pairs) as e loop
    if jsonb_typeof(v_item) <> 'object'
       or v_item ->> 'debitId' is null
       or v_item ->> 'creditId' is null
       or coalesce(v_item ->> 'evidence', '') not in ('number', 'category') then
      raise exception 'PR002: malformed pair' using errcode = 'PR002';
    end if;
    v_debit := (v_item ->> 'debitId')::uuid;
    v_credit := (v_item ->> 'creditId')::uuid;
    v_evidence := v_item ->> 'evidence';

    if public.own_transfer_pair_problem(v_debit, v_credit, v_evidence) is not null then
      continue;
    end if;

    -- The whole pair or nothing: a failure of either insert leaves neither.
    begin
      insert into public.transaction_pairs (debit_id, credit_id, evidence)
      values (v_debit, v_credit, v_evidence)
      returning id into v_pair;
      insert into public.transaction_pair_members (transaction_id, pair_id)
      select x.id, v_pair from (values (v_debit), (v_credit)) as x (id) order by x.id;
      v_formed := v_formed + 1;
    exception when unique_violation then
      null;
    end;
  end loop;

  return v_formed;
end;
$$;

revoke all on function public.apply_own_transfer_pairs(jsonb) from public, anon;
grant execute on function public.apply_own_transfer_pairs(jsonb) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. The category carry (AC29, AC30)
-- ---------------------------------------------------------------------------

-- AC29: when a pair is complete, a categorised side gives its category to an uncategorised one.
-- Fires per member row; the first member of a pair finds one member and does nothing.
create function public.carry_category_on_pair()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_pair public.transaction_pairs;
  v_previous text;
begin
  if (select count(*) from public.transaction_pair_members as m where m.pair_id = new.pair_id) < 2 then
    return null;
  end if;
  select * into v_pair from public.transaction_pairs as p where p.id = new.pair_id;

  v_previous := current_setting('finhub.source', true);
  perform set_config('finhub.source', 'pair', true);
  update public.transactions as t
     set category_id = o.category_id, category_source = 'pair'
    from public.transactions as o
   where t.id in (v_pair.debit_id, v_pair.credit_id)
     and o.id in (v_pair.debit_id, v_pair.credit_id)
     and o.id <> t.id
     and t.category_id is null
     and o.category_id is not null;
  perform set_config('finhub.source', coalesce(v_previous, ''), true);
  return null;
end;
$$;

revoke all on function public.carry_category_on_pair() from public, anon, authenticated;

create trigger transaction_pair_members_carry
  after insert on public.transaction_pair_members
  for each row execute function public.carry_category_on_pair();

-- AC30: a category set on a paired row goes to its partner when the partner has none. Never
-- overwrites; a carry (source `pair`) does not carry again.
create function public.carry_category_to_partner()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_partner uuid;
  v_previous text;
begin
  if coalesce(current_setting('finhub.source', true), '') = 'pair' then
    return null;
  end if;

  select case when p.debit_id = new.id then p.credit_id else p.debit_id end into v_partner
    from public.transaction_pair_members as m
    join public.transaction_pairs as p on p.id = m.pair_id
   where m.transaction_id = new.id;
  if v_partner is null then
    return null;
  end if;

  v_previous := current_setting('finhub.source', true);
  perform set_config('finhub.source', 'pair', true);
  update public.transactions as t
     set category_id = new.category_id, category_source = 'pair'
   where t.id = v_partner and t.category_id is null;
  perform set_config('finhub.source', coalesce(v_previous, ''), true);
  return null;
end;
$$;

revoke all on function public.carry_category_to_partner() from public, anon, authenticated;

create trigger transactions_carry_category_to_partner
  after update of category_id on public.transactions
  for each row
  when (new.category_id is not null and old.category_id is distinct from new.category_id)
  execute function public.carry_category_to_partner();

-- Job 2: a `pair` write, like a `merchant` one, is not the member's own act. Body otherwise as in
-- 20261004140000.
create or replace function public.clear_transaction_for_caller()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user = 'authenticated'
     and coalesce(current_setting('finhub.source', true), '') not in ('merchant', 'pair')
     and (new.category_id is distinct from old.category_id
          or new.excluded_from_totals is distinct from old.excluded_from_totals) then
    insert into public.transaction_cleared (user_id, transaction_id)
    values (auth.uid(), new.id)
    on conflict do nothing;
  end if;
  return null;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. The log of a formed pair (AC42)
-- ---------------------------------------------------------------------------

-- One entry per side: entity `transaction`, field `pair`, new value the partner's id. Source
-- `manual` for a hand-made pair, `pair` for an automatic one; the actor is the member of a manual
-- pair and null (the app) otherwise. `security definer` like every log trigger: `activity_log` has
-- no write grant for any application role; the function is revoked from them.
create function public.log_transaction_pair_formed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_source text := case when new.evidence = 'manual' then 'manual' else 'pair' end;
begin
  insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
  values
    (new.formed_by, 'transaction', new.debit_id::text, 'update', 'pair', null, to_jsonb(new.credit_id), v_source),
    (new.formed_by, 'transaction', new.credit_id::text, 'update', 'pair', null, to_jsonb(new.debit_id), v_source);
  return null;
end;
$$;

revoke all on function public.log_transaction_pair_formed() from public, anon, authenticated;

create trigger transaction_pairs_activity_log
  after insert on public.transaction_pairs
  for each row execute function public.log_transaction_pair_formed();

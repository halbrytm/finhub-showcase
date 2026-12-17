-- Push P4 round 2 (.ai/specs/2026-10-24-push-notifications.md AC17; board #150; /cto 2026-10-25:
-- „gotowy do zamknięcia” means every item of Miesiąc's closing checklist): the two reads the
-- scheduled check (`supabase/functions/notify-checks/`, as `service_role`) needs for the checklist
-- items it could not read before — the stale manual balances (manual-balances spec AC19) and the
-- uploaded accounts' „dane do” (sosna spec AC37). The other inputs (transactions, accounts,
-- connections, pairing tables, categories, closed_months) are already readable by `service_role`.
--
-- WHY FUNCTIONS, NOT GRANTS (/cto, 2026-10-25). `manual_items`, `manual_balances` and
-- `account_uploads` are touched by `authenticated` only (tests/manual-balances-70 asserts it for the
-- manual tables). Their privileges stay exactly as they are: no table or column grant to
-- `service_role`. Instead two `security definer` functions, owned by `postgres`, return exactly what
-- the checklist reads and nothing else — no amount, note, author, balance or file. Both:
-- `language sql`, `stable`, `set search_path = ''`, every name schema-qualified, executable by
-- `service_role` only (revoked from public, anon, authenticated — so the definer allow-list for
-- `authenticated` in tests/rls/household-access.test.ts, `is_household_member()` only, is unchanged).
-- They return every household row, as `service_role` reads the other tables; there is no caller
-- identity to filter by.
--
--   public.notify_checklist_manual_items()
--     returns (name text, position bigint, latest_as_of date): the ACTIVE manual items
--     (`archived_at is null`), each with its newest `manual_balances.as_of` (null with no entry),
--     ordered by `position`, then `id` — what `readManualItems` in src/lib/miesiac/data.ts reads.
--   public.notify_checklist_upload_dates()
--     returns (account_id uuid, newest_booking_date date): one row per `account_uploads` row of an
--     uploaded account (`accounts.kind = 'savings'` and no connection), ordered by account, then
--     date. „dane do” is folded from them by `_shared/sosna/uploads.ts` (`dataThroughOf`), the rule
--     the app's reader uses too, so it is not restated here.
--
-- NOT HERE: no table, policy, privilege or schedule change (the schedule is 20261025160000).

create function public.notify_checklist_manual_items()
returns table (name text, "position" bigint, latest_as_of date)
language sql
stable
security definer
set search_path = ''
as $$
  select
    i.name,
    i.position,
    (select max(b.as_of) from public.manual_balances as b where b.item_id = i.id)
  from public.manual_items as i
  where i.archived_at is null
  order by i.position, i.id;
$$;

revoke all on function public.notify_checklist_manual_items() from public, anon, authenticated, service_role;
grant execute on function public.notify_checklist_manual_items() to service_role;

create function public.notify_checklist_upload_dates()
returns table (account_id uuid, newest_booking_date date)
language sql
stable
security definer
set search_path = ''
as $$
  select u.account_id, u.newest_booking_date
  from public.account_uploads as u
  join public.accounts as a on a.id = u.account_id
  where a.kind = 'savings' and a.connection_id is null
  order by u.account_id, u.newest_booking_date;
$$;

revoke all on function public.notify_checklist_upload_dates() from public, anon, authenticated, service_role;
grant execute on function public.notify_checklist_upload_dates() to service_role;

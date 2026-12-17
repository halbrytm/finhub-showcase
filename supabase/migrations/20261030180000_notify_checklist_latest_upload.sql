-- #200 (notify): expose the latest upload instant to the shared closing checklist without
-- granting service_role access to account_uploads. Keep one row per upload and the existing
-- booking-date read; the latest instant is per account, independently of the file's dates.
drop function public.notify_checklist_upload_dates();

create function public.notify_checklist_upload_dates()
returns table (account_id uuid, newest_booking_date date, last_uploaded_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select u.account_id, u.newest_booking_date,
    max(u.uploaded_at) over (partition by u.account_id) as last_uploaded_at
  from public.account_uploads as u
  join public.accounts as a on a.id = u.account_id
  where a.kind = 'savings' and a.connection_id is null
  order by u.account_id, u.newest_booking_date;
$$;

alter function public.notify_checklist_upload_dates() owner to postgres;
revoke all on function public.notify_checklist_upload_dates() from public, anon, authenticated, service_role;
grant execute on function public.notify_checklist_upload_dates() to service_role;

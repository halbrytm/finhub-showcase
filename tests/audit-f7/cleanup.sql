-- Only this verification's local full-suite window (check.log). No application rows are deleted.
-- Run only through docker exec supabase_db_FinHubClaude psql -v ON_ERROR_STOP=1.
begin;
with removed as (
  delete from public.activity_log
  where at >= timestamptz '2026-10-29T18:45:12Z'
    and at <= timestamptz '2026-10-29T18:55:32Z'
  returning id
) select count(*) as full_suite_fixture_logs_removed from removed;
commit;

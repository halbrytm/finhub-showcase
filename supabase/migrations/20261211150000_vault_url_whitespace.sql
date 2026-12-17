-- Handoff item (verifier, #269 round 1): the sync and notify-checks senders pass their Vault URL to
-- net.http_post unchecked, so a value with a trailing newline (pasted with the URL) is rejected by
-- pg_net, whose error quotes the whole value. The values are Edge Function URLs, not keys, so the
-- leak is low; the fix is the whitespace refusal `private.trigger_warm_ping()` already has: a value that contains any
-- whitespace or control character raises naming the secret, never its value, before anything is queued (the AC48 reasoning: a raise leaves a failed row in
-- cron.job_run_details, a silent skip leaves nothing).
--
-- No https:// requirement here, unlike the warm ping: the local tests point these senders at a local
-- http:// server. Only the URL gains the check. The publishable key and the trigger secret go into headers, where
-- pg_net does not echo them in this way; their existing missing/empty checks stay as they are.
--
-- Bodies are otherwise identical to 20260923110000_scheduled_sync.sql and
-- 20261025160000_notify_checks_schedule.sql (see those files for the reasoning behind headers, body
-- and timeout). `create or replace` keeps the owner and privileges; the revokes are repeated anyway.
--
-- Production: the live values work today (both jobs succeed), so they hold no whitespace; the owner
-- can confirm before the push with scripts/owner-sql/vault-url-whitespace-check.sql.

create or replace function private.trigger_scheduled_sync()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
  v_publishable_key text;
  v_trigger_secret text;
begin
  select decrypted_secret into v_url
  from vault.decrypted_secrets where name = 'finhub_sync_url';

  select decrypted_secret into v_publishable_key
  from vault.decrypted_secrets where name = 'finhub_publishable_key';

  select decrypted_secret into v_trigger_secret
  from vault.decrypted_secrets where name = 'finhub_sync_trigger_secret';

  if v_url is null or v_url = '' then
    raise exception
      'private.trigger_scheduled_sync: missing Vault secret "finhub_sync_url"';
  end if;
  if v_publishable_key is null or v_publishable_key = '' then
    raise exception
      'private.trigger_scheduled_sync: missing Vault secret "finhub_publishable_key"';
  end if;
  if v_trigger_secret is null or v_trigger_secret = '' then
    raise exception
      'private.trigger_scheduled_sync: missing Vault secret "finhub_sync_trigger_secret"';
  end if;
  if v_url ~ '[[:space:][:cntrl:]]' then
    raise exception
      'private.trigger_scheduled_sync: Vault secret "finhub_sync_url" must not contain whitespace or control characters';
  end if;

  perform net.http_post(
    url := v_url,
    body := '{}'::jsonb,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'apikey', v_publishable_key,
      'Authorization', 'Bearer ' || v_publishable_key,
      'X-Finhub-Sync-Trigger', v_trigger_secret
    ),
    timeout_milliseconds := 60000
  );
end;
$$;

revoke all on function private.trigger_scheduled_sync()
  from public, anon, authenticated, service_role;

create or replace function private.trigger_notify_checks(p_evening boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
  v_publishable_key text;
  v_trigger_secret text;
begin
  if p_evening is null then
    raise exception 'private.trigger_notify_checks: p_evening must be true or false';
  end if;

  select decrypted_secret into v_url
  from vault.decrypted_secrets where name = 'finhub_notify_checks_url';

  select decrypted_secret into v_publishable_key
  from vault.decrypted_secrets where name = 'finhub_publishable_key';

  select decrypted_secret into v_trigger_secret
  from vault.decrypted_secrets where name = 'finhub_sync_trigger_secret';

  if v_url is null or v_url = '' then
    raise exception
      'private.trigger_notify_checks: missing Vault secret "finhub_notify_checks_url"';
  end if;
  if v_publishable_key is null or v_publishable_key = '' then
    raise exception
      'private.trigger_notify_checks: missing Vault secret "finhub_publishable_key"';
  end if;
  if v_trigger_secret is null or v_trigger_secret = '' then
    raise exception
      'private.trigger_notify_checks: missing Vault secret "finhub_sync_trigger_secret"';
  end if;
  if v_url ~ '[[:space:][:cntrl:]]' then
    raise exception
      'private.trigger_notify_checks: Vault secret "finhub_notify_checks_url" must not contain whitespace or control characters';
  end if;

  perform net.http_post(
    url := v_url,
    body := jsonb_build_object('evening', p_evening),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'apikey', v_publishable_key,
      'Authorization', 'Bearer ' || v_publishable_key,
      'X-Finhub-Sync-Trigger', v_trigger_secret
    ),
    timeout_milliseconds := 60000
  );
end;
$$;

revoke all on function private.trigger_notify_checks(boolean)
  from public, anon, authenticated, service_role;

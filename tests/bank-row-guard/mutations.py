"""Task 21: mutate a schema copy in a disposable local database, never the implementation tree."""
import os
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = Path('/tmp/finhub-21-mutations')
OUT.mkdir(exist_ok=True)
DB = 'guard_21_mutation'
ENV = {**os.environ, 'FINHUB_GUARD_TEST_DB': DB}

def psql(sql, database=DB):
    result = subprocess.run(['docker','exec','-i','supabase_db_FinHubClaude','psql','-U','postgres','-v','ON_ERROR_STOP=1','-d',database],input=sql,text=True,capture_output=True)
    if result.returncode:
        raise RuntimeError(result.stderr)
    return result.stdout

def run(name, pattern='.'):
    result = subprocess.run(['npx','vitest','run','tests/bank-row-guard/guard.test.ts','-t',pattern],cwd=ROOT,env=ENV,text=True,capture_output=True)
    output = result.stdout + result.stderr
    (OUT / (name + '.log')).write_text(output)
    print(name + ': exit=' + str(result.returncode), flush=True)
    print('\n'.join(line for line in output.splitlines() if 'Test Files' in line or 'Tests ' in line or 'AssertionError:' in line or 'PostgresError:' in line), flush=True)
    return result.returncode

psql(f'DROP DATABASE IF EXISTS {DB}; CREATE DATABASE {DB};', 'postgres')
try:
    psql('CREATE SCHEMA extensions; CREATE EXTENSION pgcrypto WITH SCHEMA extensions; CREATE EXTENSION "uuid-ossp" WITH SCHEMA extensions; CREATE EXTENSION pg_trgm WITH SCHEMA extensions; CREATE EXTENSION unaccent WITH SCHEMA extensions;')
    dump = subprocess.run(['docker','exec','supabase_db_FinHubClaude','pg_dump','-U','postgres','--schema-only','--schema=auth','--schema=public','--schema=private','postgres'],text=True,capture_output=True,check=True).stdout
    dump = '\n'.join(line for line in dump.splitlines() if not re.match(r'ALTER .* OWNER TO |ALTER DEFAULT PRIVILEGES FOR ROLE ', line))
    psql('DROP SCHEMA public;' + dump)
    psql('GRANT USAGE ON SCHEMA extensions TO authenticated,service_role;')
    psql('INSERT INTO private.carry_settings(singleton,carry) VALUES(true,false); INSERT INTO public.pairing_settings(singleton,enabled,window_days) VALUES(true,false,null);')
    source = (ROOT / 'supabase/migrations/20261025120000_transactions_imported_data_guard.sql').read_text()
    original = re.search(r'create function public\.guard_transactions_imported_data\(\)[\s\S]*?\n\$\$;', source).group().replace('create function','create or replace function',1)
    trigger = 'create trigger transactions_00_imported_data_guard before insert or update or delete on public.transactions for each row execute function public.guard_transactions_imported_data();'
    mutations = [
        ('allow-amount-rewrite', original.replace("'excluded_from_totals']", "'excluded_from_totals', 'amount_minor']"), original, 'bank: refuses changing pinned amount_minor'),
        ('bank-only-guard', original.replace("elsif old.origin is distinct from 'manual' or new.origin is distinct from 'manual' then", "elsif old.origin = 'bank' then"), original, 'upload: refuses changing pinned description_raw'),
        ('allow-member-bank-insert', original.replace("if new.origin = 'manual' then", "if new.origin in ('manual','bank') then"), original, 'refuses bank INSERT'),
        ('skip-upload-account-check', original.replace('a.connection_id is null', 'true'), original, 'refuses bank INSERT'),
        ('allow-imported-delete', original.replace("if old.origin is distinct from 'manual' then", 'if false then'), original, 'permits category fields, exclusion and a no-op, but refuses DELETE'),
        ('allow-manual-origin-escape', original.replace("old.origin is distinct from 'manual' or new.origin is distinct from 'manual'", "old.origin is distinct from 'manual'"), original, 'allows manual create/edit/delete'),
        ('trust-forged-marker', original.replace("if current_user = 'authenticated' then", "if current_user = 'authenticated' and coalesce(current_setting('finhub.pair_hold',true),'') = '' then"), original, 'forged JWT role'),
        ('skip-nested-trigger', original.replace("if current_user = 'authenticated' then", "if current_user = 'authenticated' and pg_trigger_depth() = 0 then"), original, 'authenticated-owned definer'),
        ('guard-becomes-definer', original.replace('security invoker', 'security definer'), original, 'authenticated-owned definer'),
        ('guard-service-role-too', original.replace("if current_user = 'authenticated' then", "if current_user in ('authenticated','service_role') then"), original, 'authenticated-owned definer'),
        ('trigger-runs-too-late', 'DROP TRIGGER transactions_00_imported_data_guard ON public.transactions;' + trigger.replace('transactions_00_imported_data_guard','transactions_zz_imported_data_guard'), 'DROP TRIGGER transactions_zz_imported_data_guard ON public.transactions;' + trigger, 'bank: refuses changing pinned created_by'),
    ]
    if run('unmodified-copy'):
        raise RuntimeError('Unmodified copy failed')
    for name, broken, restore, pattern in mutations:
        if broken == restore:
            raise RuntimeError('No mutation: ' + name)
        (OUT / (name + '.sql')).write_text(broken)
        try:
            psql(broken)
            if run(name, pattern) == 0:
                raise RuntimeError('Mutation survived: ' + name)
        finally:
            psql(restore)
finally:
    psql(f'DROP DATABASE {DB};', 'postgres')

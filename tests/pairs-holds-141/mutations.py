"""#141 verifier. Mutate only a disposable local DB, never repository or ordinary postgres."""
import os
import re
import subprocess
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = Path('/private/tmp/finhub-141-mutations')
OUT.mkdir(exist_ok=True)
DB = 'pairs_141_mutation'
ENV = {**os.environ, 'FINHUB_141_DB': DB}

def psql(sql, db=DB):
    result = subprocess.run(['docker','exec','-i','supabase_db_FinHubClaude','psql','-U','postgres','-v','ON_ERROR_STOP=1','-d',db],input=sql,text=True,capture_output=True)
    if result.returncode: raise RuntimeError(result.stderr)
    return result.stdout

# A schema-only copy, no household or auth data; omit owner/default-role commands
# which local postgres cannot apply for internal Supabase roles.
psql(f'DROP DATABASE IF EXISTS {DB}; CREATE DATABASE {DB};','postgres')
psql('CREATE SCHEMA extensions; CREATE EXTENSION pgcrypto WITH SCHEMA extensions; CREATE EXTENSION "uuid-ossp" WITH SCHEMA extensions; CREATE EXTENSION pg_trgm WITH SCHEMA extensions; CREATE EXTENSION unaccent WITH SCHEMA extensions;')
dump = subprocess.run(['docker','exec','supabase_db_FinHubClaude','pg_dump','-U','postgres','--schema-only','--schema=auth','--schema=public','--schema=private','postgres'],text=True,capture_output=True,check=True).stdout
dump = '\n'.join(line for line in dump.splitlines() if not re.match(r'ALTER .* OWNER TO |ALTER DEFAULT PRIVILEGES FOR ROLE ',line))
psql("DROP SCHEMA public;" + dump)
psql('INSERT INTO private.carry_settings(singleton,carry) VALUES(true,false); INSERT INTO public.pairing_settings(singleton,enabled,window_days) VALUES(true,false,null);')
source=(ROOT/'supabase/migrations/20261025100000_pairs_pending_holds.sql').read_text()
def fn(name):
    m=re.search(r'create(?: or replace)? function public\.'+name+r'\([\s\S]*?\n\$\$;',source)
    if not m: raise RuntimeError(name)
    return m.group().replace('create function','create or replace function',1)
pair,stale,remove=fn('pair_hold'),fn('budget_drop_stale_hold_marks'),fn('record_transaction_pair_break')
trigger_original = psql("select pg_get_triggerdef(oid)||';' from pg_trigger where tgrelid='public.transaction_pairs'::regclass and tgname in ('transaction_pairs_record_break','transaction_pairs_record_removal') order by tgname;")
# psql's formatted table output isn't SQL: use explicit original definitions for this probe.
trigger_original = """DROP TRIGGER transaction_pairs_record_break ON public.transaction_pairs;
DROP TRIGGER transaction_pairs_record_removal ON public.transaction_pairs;
CREATE TRIGGER transaction_pairs_record_break BEFORE DELETE ON public.transaction_pairs FOR EACH ROW
WHEN (current_user IS DISTINCT FROM 'postgres' OR coalesce(current_setting('finhub.pair_removal',true),'') IS DISTINCT FROM old.id::text)
EXECUTE FUNCTION public.record_transaction_pair_break();
CREATE TRIGGER transaction_pairs_record_removal BEFORE DELETE ON public.transaction_pairs FOR EACH ROW
WHEN (current_user='postgres' AND coalesce(current_setting('finhub.pair_removal',true),'')=old.id::text)
EXECUTE FUNCTION public.record_transaction_pair_break();"""
trigger_broken = trigger_original.replace("current_user IS DISTINCT FROM 'postgres' OR ", '').replace("current_user='postgres' AND ",'')
mutations=[
 ('trust-session-marker-without-owner',trigger_broken,trigger_original,'AC32 security:'),
 ('pair-obeys-carry-switch',pair.replace('  if v_pair.id is not null then','  if v_pair.id is not null and v_carry then'),pair,'AC45/29/41/42 move'),
 ('pair-keeps-old-member',pair.replace('set transaction_id = booked_id\n         where m.transaction_id = hold_id','set transaction_id = hold_id\n         where m.transaction_id = hold_id'),pair,'AC45/29/41/42 move'),
 ('move-skips-partner-amount',pair.replace('       and v_booked_now.amount_minor = v_partner.amount_minor\n',''),pair,'AC46.*partner-amount'),
 ('move-skips-split-refusal',pair.replace('       and not exists (select 1 from public.transaction_split_parts as s where s.transaction_id = booked_id)',''),pair,'AC46.*split'),
 ('move-omits-category-carry',pair.replace("           and t.category_id is null","           and false and t.category_id is null"),pair,'AC45/29/41/42 move: carry=false'),
 ('mark-left-on-hidden-hold',pair.replace('select booked_id, b.broken_at, b.broken_by','select hold_id, b.broken_at, b.broken_by'),pair,'AC48'),
 ('expiry-inclusive-boundary',stale.replace(' < p_expired_before',' <= p_expired_before'),stale,'AC47 expired window age 7'),
 ('cleanup-counts-pairs',stale.replace('return v_pins + v_flags;','return v_pins + v_flags + 1;'),stale,'AC47 expired window age 8'),
 ('system-removal-is-member-break',remove.replace("if tg_name = 'transaction_pairs_record_removal' then",'if false then'),remove,'AC46'),
 ('amount-change-trigger-disabled','ALTER TABLE public.transactions DISABLE TRIGGER transactions_pair_hold_amount_change;','ALTER TABLE public.transactions ENABLE TRIGGER transactions_pair_hold_amount_change;','hold fetch update: amount'),
]
def run(name,pattern):
    r=subprocess.run(['npx','vitest','run','tests/pairs-holds-141/database.test.ts','-t',pattern],cwd=ROOT,env=ENV,text=True,capture_output=True)
    output=r.stdout+r.stderr;(OUT/(name+'.log')).write_text(output)
    print(name+': exit='+str(r.returncode),flush=True)
    print('\n'.join(x for x in output.splitlines() if 'Test Files' in x or 'Tests ' in x or 'AssertionError:' in x or 'PostgresError:' in x),flush=True)
    return r.returncode
try:
    if run('unmodified-clone','.')!=0: raise RuntimeError('Unmodified baseline failed')
    for name,broken,original,test in mutations:
        if broken==original: raise RuntimeError('No mutation: '+name)
        (OUT/(name+'.sql')).write_text(broken)
        try:
            psql(broken)
            if run(name,test)==0: raise RuntimeError('Mutation survived: '+name)
        finally: psql(original)
finally:
    psql(f'DROP DATABASE {DB};','postgres')

# The pure status predicate is mutated only in a source copy outside the repository.
copy=OUT/'source'
(copy/'tests/pairs-holds-141').mkdir(parents=True,exist_ok=True)
shutil.copytree(ROOT/'supabase/functions/_shared',copy/'supabase/functions/_shared',dirs_exist_ok=True)
for file in ['vitest.config.ts','package.json']:
    shutil.copy2(ROOT/file,copy/file)
shutil.copy2(ROOT/'tests/pairs-holds-141/candidates.test.ts',copy/'tests/pairs-holds-141/candidates.test.ts')
if not (copy/'node_modules').exists(): (copy/'node_modules').symlink_to(ROOT/'node_modules',target_is_directory=True)
path=copy/'supabase/functions/_shared/pairs/match.ts'
original=path.read_text()
command=['npx','vitest','run','tests/pairs-holds-141/candidates.test.ts']
r=subprocess.run(command,cwd=copy,text=True,capture_output=True)
(OUT/'pure-baseline.log').write_text(r.stdout+r.stderr)
if r.returncode: raise RuntimeError('Pure source copy baseline failed')
print('unmodified-pure-copy: exit=0',flush=True)
path.write_text(original.replace('(row.status === "HOLD" && row.holdState === "pending")','row.status === "HOLD"'))
try:
    r=subprocess.run(command,cwd=copy,text=True,capture_output=True)
    (OUT/'all-holds-are-candidates.log').write_text(r.stdout+r.stderr)
    print('all-holds-are-candidates: exit='+str(r.returncode),flush=True)
    print('\n'.join(x for x in (r.stdout+r.stderr).splitlines() if 'Test Files' in x or 'Tests ' in x or 'AssertionError:' in x),flush=True)
    if r.returncode==0: raise RuntimeError('Pure candidate mutation survived')
finally: path.write_text(original)

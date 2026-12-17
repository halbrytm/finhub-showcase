"""#124 mutations: ONLY the disposable local budget_b2_mutation database.
No repository SQL or ordinary test database is modified. Replays each original in finally.
Prerequisite: schema-only public/auth clone with original object ACLs, extensions pgcrypto,
uuid-ossp, pg_trgm, unaccent and the migration-defined pairing_settings seed. Source-role ownership/default-privilege statements omitted on the clone.
"""
import os
import re
import subprocess
from pathlib import Path
DB = 'budget_b2_mutation'
OUT = Path('/tmp/b2-mutations')
OUT.mkdir(exist_ok=True)
SOURCE = Path('supabase/migrations/20261024110000_budget_approval.sql').read_text()
ENV = {**os.environ, 'FINHUB_B2_TEST_DB_URL': f'postgresql://postgres:postgres@127.0.0.1:54322/{DB}'}
def apply(sql):
    subprocess.run(['docker','exec','-i','supabase_db_FinHubClaude','psql','-U','postgres','-v','ON_ERROR_STOP=1','-d',DB],input=sql,text=True,check=True,capture_output=True)
def function(name):
    match=re.search(r'create function public\.'+name+r'\([\s\S]*?\n\$\$;',SOURCE)
    if not match: raise RuntimeError(name)
    return match.group().replace('create function','create or replace function',1)
a=function('apply_budget_approve_request')
start=a.index('  with counted_lines as (')
end=a.index('  -- Owner context')
block=a[start:end]
pos=block.index('  insert into public.budget_baseline')
cte=block[:pos]
m=re.search(r'  insert into public.budget_baseline \([\s\S]*?\n  \)\n',block[pos:])
columns=m.group()
selects=block[pos+len(columns):].strip().rstrip(';').split('\n  union all\n')
split=a[:start]+'\n'.join(cte+columns+s+';\n' for s in selects)+a[end:]
mutations=[
 ('wrong-approver',a.replace('approved_by = auth.uid()',"approved_by = '00000000-0000-0000-0000-000000000099'::uuid"),a,'AC3:'),
 ('member-gate-removed',a.replace('if not public.is_household_member() then','if false then'),a,'role matrix: aal1'),
 ('count-check-removed',a.replace('if v_discarded is distinct from new.expected_discarded then','if false then'),a,'wrong/null confirmed count 1 '),
 ('second-approval-allowed',a.replace("if v_plan.status = 'approved' then",'if false then'),a,'AC6: second approval'),
 ('refund-on-wrong-side',a.replace("m.month, 'line_refund', l.side", "m.month, 'line_refund', 'wydatki'"),a,'12-month side invariant'),
 ('retired-zero-included',a.replace('and (c.active or exists (','and (true or exists ('),a,'12-month side invariant'),
 ('baseline-row-guard-disabled','alter table public.budget_baseline disable trigger budget_baseline_immutable;', 'alter table public.budget_baseline enable trigger budget_baseline_immutable;','postgres cannot update'),
 ('baseline-truncate-guard-disabled','alter table public.budget_baseline disable trigger budget_baseline_no_truncate;', 'alter table public.budget_baseline enable trigger budget_baseline_no_truncate;','postgres cannot update'),
 ('approval-log-disabled','alter table public.budget_plans disable trigger budget_plans_activity_log;', 'alter table public.budget_plans enable trigger budget_plans_activity_log;','AC42:'),
 ('cascade-pin-log-disabled','alter table public.budget_pins disable trigger budget_pins_activity_log;', 'alter table public.budget_pins enable trigger budget_pins_activity_log;','AC42:'),
 ('strong-plan-lock',a.replace('for no key update;', 'for update;'),a,'add_category commits'),
 ('four-snapshot-inserts',split,a,'concurrent multirow plan edit'),
]
for name,broken,original,testname in mutations:
    if broken==original: raise RuntimeError('Ineffective mutation '+name)
    (OUT/f'{name}.sql').write_text(broken)
    try:
        apply(broken)
        result=subprocess.run(['npm','test','--','budget-b2','-t',testname],env=ENV,text=True,capture_output=True)
        output=result.stdout+result.stderr
        (OUT/f'{name}.log').write_text(output)
        print(f'{name}: exit={result.returncode}',flush=True)
        print('\n'.join(output.splitlines()[-14:]),flush=True)
        if result.returncode==0 or 'FAIL  tests/budget-b2/' not in output or ('AssertionError' not in output and name!='strong-plan-lock'): raise RuntimeError('Mutation survived or infrastructure error: '+name)
    finally:
        apply(original)

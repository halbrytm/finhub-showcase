from pathlib import Path
import subprocess, shutil, os, json
repo=Path(__file__).resolve().parents[2]; copy=Path('/private/tmp/list-3a-copy')
copy.mkdir(exist_ok=True)
for rel in ['src','supabase/functions/_shared','tests/rls','tests/support','tests/list-3a-data','tests/split-s1']:
 shutil.copytree(repo/rel,copy/rel,dirs_exist_ok=True)
shutil.copy2(repo/'vitest.config.ts',copy/'vitest.config.ts')
if not (copy/'node_modules').exists(): (copy/'node_modules').symlink_to(repo/'node_modules',target_is_directory=True)
p=copy/'tests/support/real-household.ts'
p.write_text(p.read_text().replace('["supabase", "status", "-o", "env"]','["supabase", "status", "--workdir", '+json.dumps(str(repo))+', "-o", "env"]'))
# These controls must pass. Never count either independently failing regression as a mutation kill.
for file,pattern in [('stream.test.ts',r'^(?!.*categories read cap)'),('search-db.test.ts','security|folding parity:|migration:')]:
 cmd=[str(copy/'node_modules/.bin/vitest'),'run','tests/list-3a-data/'+file]
 if pattern: cmd+=['-t',pattern]
 out=Path('/private/tmp/list-3a-control-'+file+'.log')
 with out.open('w') as log: result=subprocess.run(cmd,cwd=copy,stdout=log,stderr=subprocess.STDOUT)
 print('control',file,'exit',result.returncode,flush=True)
 if result.returncode: raise RuntimeError('Control failed; see '+str(out))
mutants=[
 ('keyset', 'src/lib/transakcje/stream.ts', 'if (edge !== null) query = query.or(keyset(edge, direction));', 'if (false && edge !== null) query = query.or(keyset(edge!, direction));'),
 ('newer-farthest','src/lib/transakcje/stream.ts','page = read.kept.slice(0, PAGE_SIZE).reverse();','page = read.kept.slice(-PAGE_SIZE).reverse();'),
 ('comment','src/lib/transakcje/data.ts','comment: comment?.body ?? null,','comment: null,'),
 ('summary-cap','src/lib/transakcje/stream.ts','return buildSearchSummary(await collectAll(supabase, await scope, keep));','return buildSearchSummary((await collectAll(supabase, await scope, keep)).slice(0, 1000));'),
 ('uncategorised-page-only','src/lib/transakcje/stream.ts','const rows = await collectAll(supabase, scope, keep);','const rows = (await collectAll(supabase, scope, keep)).slice(0,50);'),
 ('account-first','src/lib/transakcje/stream.ts','const accounts = selectedAccounts(filters);','const accounts = new Set([...selectedAccounts(filters)].slice(0,1));'),
 ('day-page-only','src/lib/transakcje/stream.ts','return buildListPage(data, page, sameDays, query.filters, { next, previous });','return buildListPage(data, page, page, query.filters, { next, previous });'),
]
for name,rel,old,new in mutants:
 p=copy/rel;original=(repo/rel).read_text(); assert old in original; p.write_text(original.replace(old,new))
 out=Path('/private/tmp/list-3a-mutant-'+name+'.log')
 with out.open('w') as log:
  run=subprocess.run([str(copy/'node_modules/.bin/vitest'),'run','tests/list-3a-data/stream.test.ts','-t',r'^(?!.*categories read cap)'],cwd=copy,stdout=log,stderr=subprocess.STDOUT)
 print(name,'exit',run.returncode,flush=True)
 if run.returncode != 1: raise RuntimeError('Unexpected mutation outcome for '+name)
 print('\n'.join(line for line in out.read_text().splitlines() if ' FAIL ' in line or 'Tests ' in line),flush=True)
 p.write_text(original)
s=(repo/'supabase/migrations/20261014100000_list_search.sql').read_text()
fold=s[s.index('create function public.fold_for_search'):s.index('revoke all on function public.fold_for_search')].strip().replace('create function','create or replace function',1)
search=s[s.index('create function public.search_transactions'):s.index('revoke all on function public.search_transactions')].strip().replace('create function','create or replace function',1)
sql_mutants={
 'definer': search.replace('security invoker','security definer'),
 'fold-no-unaccent': fold.replace("extensions.unaccent('extensions.unaccent'::regdictionary, p_text)",'p_text'),
 'extension-missing': 'drop extension pg_trgm cascade;',
 'fold-service-revoked':'revoke execute on function public.fold_for_search(text) from service_role;',
}
for name,body in sql_mutants.items():
 p=Path('/private/tmp/list-3a-'+name+'.sql');p.write_text(body)
 out=Path('/private/tmp/list-3a-mutant-'+name+'.log');env=dict(os.environ,LIST3A_SQL_MUTATION=str(p))
 with out.open('w') as log:
  run=subprocess.run([str(copy/'node_modules/.bin/vitest'),'run','tests/list-3a-data/search-db.test.ts','-t','security|folding parity:|migration:'],cwd=copy,env=env,stdout=log,stderr=subprocess.STDOUT)
 print(name,'exit',run.returncode,flush=True)
 if run.returncode != 1: raise RuntimeError('Unexpected mutation outcome for '+name)
 print('\n'.join(line for line in out.read_text().splitlines() if ' FAIL ' in line or 'Tests ' in line),flush=True)

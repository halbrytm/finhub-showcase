/**
 * #175 I4: the function's privileges and the budget tables' policies and grants are unchanged.
 * Asserted against the standing B4b2 contract (invoker, empty search_path, EXECUTE for authenticated
 * only) and printed in full so the same file, run before and after the migration, compares them.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Sql } from 'postgres';
import { connect } from '../rls/support.ts';

let sql: Sql;
beforeAll(async () => { sql = await connect(); });
afterAll(async () => { await sql.end(); });

it('budget_save_item: one overload, invoker, empty search_path, EXECUTE for authenticated only; policies and grants printed', async () => {
  const fns = await sql`select pg_get_function_identity_arguments(p.oid) as args, pg_get_userbyid(p.proowner) as owner,
      p.prosecdef, p.proconfig, p.provolatile, p.proacl::text as acl,
      has_function_privilege('anon', p.oid, 'execute') as anon,
      has_function_privilege('service_role', p.oid, 'execute') as service,
      has_function_privilege('authenticated', p.oid, 'execute') as member,
      has_function_privilege('public', p.oid, 'execute') as "public",
      position('creationKey' in p.prosrc) > 0 as knows_creation_key
    from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'budget_save_item'`;
  expect(fns).toHaveLength(1);
  expect(fns[0]).toMatchObject({ args: 'p_item jsonb', prosecdef: false, anon: false, service: false, member: true, public: false });
  expect(fns[0]!.proconfig).toEqual(['search_path=""']);
  const policies = await sql`select tablename, policyname, cmd, roles::text, qual, with_check from pg_policies
    where schemaname = 'public' and tablename in ('budget_items','budget_item_payments','budget_item_refunds','budget_pins') order by tablename, policyname`;
  const grants = await sql`select table_name, grantee, string_agg(privilege_type, ',' order by privilege_type) as privs
    from information_schema.role_table_grants where table_schema = 'public'
      and table_name in ('budget_items','budget_item_payments','budget_item_refunds','budget_pins')
      and grantee in ('anon','authenticated','service_role','public') group by table_name, grantee order by table_name, grantee`;
  const rls = await sql`select relname, relrowsecurity, relforcerowsecurity from pg_class
    where relnamespace = 'public'::regnamespace and relname in ('budget_items','budget_item_payments','budget_item_refunds','budget_pins') order by relname`;
  console.log('#175 PRIVS ' + JSON.stringify({ fn: fns[0], policies, grants, rls }));
  for (const r of rls) expect(r.relrowsecurity).toBe(true);
});

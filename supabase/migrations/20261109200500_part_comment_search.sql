-- CZĘŚCI, step 1.5 (§7, AC64): search also reads part-comment bodies.
-- Based on the latest definition in 20261014100000_list_search.sql:108-143.
-- Keep the signature, invoker security, literal LIKE matching and grants. The
-- fourth UNION predicate matches the index expression from step 1.1 (§6).
-- Visibility, ordering, paging, filters and figures remain with the callers.

create or replace function public.search_transactions(p_query text)
returns setof public.transactions
language sql
stable
security invoker
set search_path = ''
as $$
  with search as (
    select '%'
           || pg_catalog.replace(
                pg_catalog.replace(
                  pg_catalog.replace(public.fold_for_search(p_query), '\', '\\'),
                  '%', '\%'),
                '_', '\_')
           || '%' as pattern
     where public.fold_for_search(p_query) <> ''
  )
  select t.*
    from public.transactions as t
   where t.id in (
           select m.id
             from public.transactions as m
            where public.fold_for_search(m.merchant_display) like (select s.pattern from search as s)
           union
           select d.id
             from public.transactions as d
            where public.fold_for_search(d.description_raw) like (select s.pattern from search as s)
           union
           select c.transaction_id
             from public.transaction_comments as c
            where public.fold_for_search(c.body) like (select s.pattern from search as s)
           union
           select p.transaction_id
             from public.transaction_part_comments as p
            where public.fold_for_search(p.body) like (select s.pattern from search as s)
         )
$$;

revoke all on function public.search_transactions(text) from public, anon, service_role;
grant execute on function public.search_transactions(text) to authenticated;

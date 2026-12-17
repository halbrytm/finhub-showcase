-- Package 3, task 3a (#106; .ai/specs/2026-10-13-transaction-list.md §4.8, §5;
-- docs/decisions/2026-10-14-list-search-matches-text-in-the-database.md): the list's whole-history
-- search matches text in the database. The database answers one question only -- which
-- transactions' merchant, bank description or comment contains the folded text -- and the
-- application applies every filter, count and sum to what comes back (`_shared/transactions/`).
--
-- Sections: 1. the extensions; 2. the fold; 3. the indexes; 4. `search_transactions`.
--
-- SQL NARROWS, `_shared` DECIDES. The only duty of this file is never to drop a row that
-- `matchesSearch` (`supabase/functions/_shared/transactions/filter.ts`) keeps: the application runs
-- `applyFilters` with the real query over what this returns, so a row let through here that
-- `_shared` would not keep is still dropped there.

-- ---------------------------------------------------------------------------
-- 1. The extensions
-- ---------------------------------------------------------------------------

create extension if not exists unaccent with schema extensions;
create extension if not exists pg_trgm with schema extensions;

-- ---------------------------------------------------------------------------
-- 2. The fold
-- ---------------------------------------------------------------------------

-- `public.fold_for_search(text)`: text as search compares it, mirroring `foldForSearch`:
--   1. `unaccent` first, through the two-argument form with the function and the dictionary both
--      schema-qualified, so the result does not depend on `search_path` (it is `''` here) and the
--      wrapper can be declared immutable, as an index expression requires. It removes Polish
--      diacritics, precomposed or NFD-decomposed (a letter followed by a combining mark).
--   2. `ł`/`Ł` -> `l`, as `foldForSearch` maps it by hand (unaccent's rules map it too; kept so the
--      rule does not rest on a rules file).
--   3. lower case, after unaccent, under the built-in `pg_c_utf8` collation: Unicode's own case
--      mapping, the same whatever the database's or the caller's locale (under a Turkish ICU
--      collation `lower('I')` is `ı`, and JavaScript's `toLowerCase` is `i`). Found by the 3a verifier.
--   4. every run of whitespace -> one space, ends trimmed. The class is JavaScript's `\s`, written
--      out -- U+0009-U+000D, U+0020, U+00A0, U+1680, U+2000-U+200A, U+2028, U+2029, U+202F,
--      U+205F, U+3000, U+FEFF -- not Postgres' locale-dependent `\s`: Polish amounts use a
--      non-breaking (U+00A0) or narrow non-breaking (U+202F) space as the thousands separator, and
--      „1 000" typed with a plain space must find them.
--
-- EXECUTE. The indexes below evaluate this function on every insert and update of `transactions`
-- and `transaction_comments`, as the role that writes, so every role that writes those tables must
-- be able to run it: `authenticated` (cash entries, comments, picks, splits), `service_role` (the
-- sync) and `postgres`, the owner (definer triggers, migrations, scripts). Revoked from `public` and
-- `anon`, which write neither table.
create function public.fold_for_search(p_text text)
returns text
language sql
immutable
strict
parallel safe
set search_path = ''
as $$
  select pg_catalog.btrim(
    pg_catalog.regexp_replace(
      pg_catalog.lower(
        pg_catalog.translate(
          extensions.unaccent('extensions.unaccent'::regdictionary, p_text),
          'łŁ',
          'll'
        ) collate pg_catalog.pg_c_utf8
      ),
      '[\u0009-\u000d    -     　﻿]+',
      ' ',
      'g'
    ),
    ' '
  )
$$;

revoke all on function public.fold_for_search(text) from public, anon;
grant execute on function public.fold_for_search(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. The indexes
-- ---------------------------------------------------------------------------

-- One trigram GIN index per searched field, on the folded text. `search_transactions` writes each
-- predicate exactly as its index expression, so the planner can answer each with a bitmap scan.
create index transactions_merchant_search_idx on public.transactions
  using gin (public.fold_for_search(merchant_display) extensions.gin_trgm_ops);
create index transactions_description_search_idx on public.transactions
  using gin (public.fold_for_search(description_raw) extensions.gin_trgm_ops);
create index transaction_comments_body_search_idx on public.transaction_comments
  using gin (public.fold_for_search(body) extensions.gin_trgm_ops);

-- ---------------------------------------------------------------------------
-- 4. search_transactions
-- ---------------------------------------------------------------------------

-- `public.search_transactions(p_query text) returns setof public.transactions`: every transaction
-- whose folded merchant, folded bank description or folded comment body CONTAINS the folded query.
--   - Each field on its own, never a concatenation: a match must not span two fields.
--   - `%`, `_` and `\` in the query are literal: escaped for `LIKE`, whose default escape character
--     is `\`.
--   - A query that folds to nothing (empty, only whitespace, or null) returns no rows.
--   - The ids are the UNION of three predicates, each written exactly as its index expression: an
--     `OR` with an `EXISTS` could not be answered by a bitmap OR of the three indexes.
--
-- SECURITY INVOKER, on purpose. The caller's row-level security applies to `transactions` and to
-- `transaction_comments` (`is_household_member()`: a membership row and an `aal2` session), so a
-- caller who may not see a row gets nothing from here, and a comment the caller may not see cannot
-- make its row appear. A `security definer` here would hand every row to anyone who can call it.
--
-- Returns the table's own row type, so PostgREST embeds through it: the application selects the
-- same columns and embeds, applies the same visibility filter, order and range as a plain read of
-- `transactions` (`src/lib/transakcje/stream.ts`). Nothing here decides visibility, order or paging.
create function public.search_transactions(p_query text)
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
         )
$$;

revoke all on function public.search_transactions(text) from public, anon, service_role;
grant execute on function public.search_transactions(text) to authenticated;

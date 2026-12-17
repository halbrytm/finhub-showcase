-- Closes the remaining default-privileges hole for future public tables.
--
-- 20260919162115_connection_access_budget.sql already revoked the table
-- default from anon, leaving anon unable to read every future public table.
-- This migration does the same for the two roles that statement did not
-- touch: authenticated and service_role.
--
-- Same reasoning as that earlier block, same shape: migrations run as
-- postgres and every public table is owned by postgres, so
-- "for role postgres in schema public" is the form that covers every
-- migration that runs after this one. Supabase grants ALL on every future
-- public table to anon, authenticated, service_role and postgres; an
-- explicit revoke block on each table created earlier fixes only the
-- tables that remember to include one, so the default is what a future
-- table inherits when its own migration forgets the revoke.
--
-- A bare
--
--   alter default privileges for role postgres in schema public
--     revoke all on tables from <role>;
--
-- removes every table privilege (select, insert, update, delete,
-- truncate, references, trigger, maintain) the named role would otherwise
-- have gained by default. It touches only the named role, so the owner
-- postgres keeps its normal privileges, and the existing defaults for
-- functions, sequences, schemas and types are untouched.

alter default privileges for role postgres in schema public revoke all on tables from authenticated;
alter default privileges for role postgres in schema public revoke all on tables from service_role;

-- raw_payloads gains the HTTP status of the response it stored, for step
-- 1.4 of .ai/specs/2026-09-16-eb-sync-and-history-import.md (AC4): "WHEN
-- the sync receives ANY response from Enable Banking, the system shall
-- persist that response verbatim before deriving anything from it" — any
-- response, not only a successful one. A refusal is now stored the same
-- way a page of transactions is, and without a column saying which kind of
-- response a row holds, step 1.5's normalisation would have to guess by
-- sniffing the payload's shape — exactly the kind of guess that goes wrong
-- quietly.
--
-- not null, with no default: the table has no real rows to backfill yet in
-- any environment (this migration ships alongside the code that first
-- writes to raw_payloads, in a step not yet verified), so `not null` costs
-- nothing today and forces every future insert to say what HTTP status the
-- response it is storing actually had, rather than leaving the question
-- open by omission.
alter table public.raw_payloads
  add column http_status integer not null;

-- No privilege change needed. This is a new column on an existing table,
-- not a new table: public.raw_payloads already carries
-- `grant select, insert ... to authenticated, service_role` from the
-- initial migration (20260918210515_initial_schema.sql) — deliberately no
-- update or delete to any role (AC5) — and this schema never uses
-- column-level grants, so that existing table-level grant already covers
-- reading and writing this column.

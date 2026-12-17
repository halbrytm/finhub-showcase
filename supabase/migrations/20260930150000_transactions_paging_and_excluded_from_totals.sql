-- Step 1.3 of .ai/specs/2026-09-29-job1-close-the-month.md: the keyset-paging
-- index (§6.6) and `transactions.excluded_from_totals` (§6.1a).
--
-- PAGING. Transakcje asks for 50 rows after the last one it holds, ordered by
-- `transaction_date_resolved desc, id desc` (docs/decisions.md, 2026-09-29).
-- The index matches that order exactly, `id` included, so the cursor
-- comparison `(transaction_date_resolved, id) < (last_date, last_id)` is one
-- index range scan. It also serves every query that filters on the date
-- alone, so the initial schema's single-column index on
-- `transaction_date_resolved` is now redundant and is dropped.
--
-- EXCLUDED FROM TOTALS. Owner's D31: a row can be kept out of every total,
-- day net and list count without deleting it. Existing rows become `false`
-- through the default. Only job 2's switch writes it. Its activity-log entry
-- and the month lock over it arrive with those steps (§6.3, step 4.3); this
-- migration adds the column only. Table-level privileges are unchanged: the
-- existing grants on `public.transactions` already cover a new column.

alter table public.transactions
  add column excluded_from_totals boolean not null default false;

create index transactions_resolved_date_id_desc_idx
  on public.transactions (transaction_date_resolved desc, id desc);

drop index public.transactions_transaction_date_resolved_idx;

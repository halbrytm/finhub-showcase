-- CZĘŚCI step 1.2 (.ai/specs/2026-11-09-czesci-card-in-details.md, §4.7, §6 "The whole comment goes to 2000",
-- AC66, AC67): the whole-transaction comment holds up to 2000 characters, counted after trimming.
--
-- The only place the database enforces the length of `transaction_comments.body` is the column's own check
-- (20261002120000, `body text not null check (char_length(body) between 1 and 500)`, auto-named
-- `transaction_comments_body_check`). `save_comment` (20261030160000) re-checks nothing: it
-- trims and lets this constraint raise 23514, so no function body changes here.
--
-- Not in this migration, on purpose: the `v_room := 500` in `pair_hold`'s comment carry moves to 2000 in step 1.3, inside
-- that step's single rewrite of `pair_hold`; `drop_split_on_amount_change` and the older carry bodies are not touched.
--
-- Widening a check cannot reject an existing row (all are <= 500), so a plain drop-and-add inside the migration's
-- transaction is safe; the table is small and the add validates against the stored rows once.
alter table public.transaction_comments
  drop constraint transaction_comments_body_check,
  add constraint transaction_comments_body_check check (char_length(body) between 1 and 2000);

-- Budżet B4b part 2 (.ai/specs/2026-10-19-budget-2027.md §4.2-§4.7, §7, §8, §11; board #129,
-- epic #122): editing a plan. The database side of AC2 (an edit is stored and reloads), AC5 (an
-- approved plan is edited through the same writes; the baseline is never touched), AC17-AC19
-- (B4a's computed refunds stored resolved, this year's and year Y+1's first n months), AC23-AC25
-- (Drobne moves, only on a member's action), AC29 (BU009 forced inside the item RPC so the action
-- can map it) and AC42 (every write goes through B1's log triggers; nothing here logs itself).
--
-- NOT HERE: creating a plan (part 1, 20261024130000), approval (B2), pins and flags (B3a/B3b), the
-- month loader (B5b), the 2026 import (B6), any screen or copy. No earlier migration changes. The
-- formulas (prefill, refund rows, Drobne sums) stay solely in supabase/functions/_shared/budget/;
-- every RPC writes what its payload says, after checking the stored rows against the payload's
-- BASIS (what the action computed from), and never computes an amount.
--
-- Sections, in this order:
--   1. the side rules, as BEFORE triggers on budget_category_sides and budget_lines;
--   2. budget_save_line (an amount, a refund month, p/n, a mode switch, refunded on/off);
--   3. budget_move_drobne (AC23-AC25);
--   4. budget_set_side;
--   5. budget_save_item (AC29's BU009 raised inside it);
--   6. the direct-write invariants (rounds 2-4, after the verifiers' direct-write holes): a
--      member's INSERT of a refunded line or of a Drobne membership for a category that is not
--      Wydatki (BU057, BU055), and the deferred end-state check of every stored-plan invariant a
--      member's direct write could otherwise break (BU062; header, THE MEMBER WRITE MATRIX).
-- Deleting an item and keeping a suggestion are single-row direct writes through B1's RLS, not
-- RPCs (src/lib/budget/items.ts); B1's/B3a's triggers log them and cascade an item's pins.
--
-- ACCESS. Every RPC is SECURITY INVOKER with an empty search_path, refuses a caller who is not a
-- household member with an aal2 session up front (42501), and is executable by `authenticated`
-- only (PUBLIC, anon and service_role revoked). It writes with the member's own B1 table
-- privileges and RLS. The two trigger functions of section 1 and section 6's
-- check_budget_category_placed() and check_budget_plan_total() are SECURITY DEFINER (like B1's Drobne-or-line invariant and
-- no-payment check: they must see and lock every row whoever writes); section 6's two INSERT guards
-- are SECURITY INVOKER and test `current_user = 'authenticated'`, B1's guard rule (inside a definer
-- function current_user is always the owner, so a definer guard could not tell a member from
-- `postgres`). The two section 6 check functions never test current_user themselves: their
-- constraint triggers carry `when (current_user = 'authenticated' ...)`, which PostgreSQL evaluates at the
-- row event, in the statement's role, even for a deferred constraint trigger (only the function
-- call is deferred). All six are revoked from PUBLIC, anon, authenticated and service_role, so the
-- definer allow-list (tests/rls/household-access.test.ts: only is_household_member()) is
-- unchanged. No marker, request setting or owner-run path is introduced.
--
-- WRITE PATHS x ROLES (known trap 1), for the tables these RPCs write:
--   - a member (aal2) through an RPC: the RPC's checks, then B1's/B2's/B3a's constraints and
--     triggers, then section 1's triggers;
--   - a member (aal2) through direct PostgREST or a direct SQL session as `authenticated`: B1's
--     grants and RLS let them write budget_category_sides, budget_lines, budget_line_months,
--     budget_drobne_members and the item tables directly. The rules the spec puts in the database
--     hold there too: section 1's triggers (a Drobne member or a refunded line stays Wydatki;
--     refunded turned on only on a Wydatki line), section 6's (a refunded line or a Drobne
--     membership INSERTed only for a Wydatki category, BU057/BU055; at commit, every invariant of
--     THE MEMBER WRITE MATRIX below that the transaction's writes touched, BU062), B1's
--     BU003-BU009, checks and pinned fields. Every cell of that matrix is either enforced or
--     cannot break an invariant. The basis and the overwrite confirmation are orchestration of computed
--     figures, not an authority boundary over figures a member may edit directly anyway (as part
--     1's header says of creation);
--   - a non-member, or a member at aal1: RLS refuses every row and every RPC refuses up front
--     (42501); anon has no privilege at all;
--   - service_role: SELECT only on the plan tables, no RPC execute;
--   - postgres (owner, repair and B6): bypasses RLS but not the triggers; section 1's triggers
--     apply to it too. None of section 6 does — the two INSERT guards nor the BU062 check — by
--     B1's PINNED FIELDS rule: `postgres` keeps repair access. A repair or an import writes
--     intermediate states in steps (B2's committed fixture tests/budget-b2/support.ts inserts a
--     refunded line on a Przychody category as `postgres` to prove the baseline keeps its refund
--     on its own side; committed tests delete a line or a membership as `postgres` to build a
--     state), and the owner answers for a repair's end state. Calling an RPC still needs a
--     member's claims, so every RPC write is a member's and is checked.
--
-- LOCK ORDER (READ COMMITTED, as PostgREST runs). One global order, so no two of these writes can
-- deadlock: by plan year ascending; within one plan, the side row (plan_id, category_id) before
-- the Drobne line before a category line. Year Y-1's line is locked FOR SHARE (read only), every
-- row written FOR NO KEY UPDATE (FOR UPDATE for a line about to be deleted).
--   budget_save_line(Y, category): Y-1's line of the category FOR SHARE -> Y's side row FOR NO KEY
--     UPDATE -> the line FOR NO KEY UPDATE -> Y+1's line of the category FOR NO KEY UPDATE.
--     (Saving Y writes Y+1's months; saving Y+1 at the same time first asks Y's line FOR SHARE,
--     which waits while holding nothing, so B1's guard_budget_line_month FOR SHARE cannot close a
--     cycle.) The Drobne line: that line only.
--   budget_move_drobne(Y, category): Y's side row FOR NO KEY UPDATE -> Y's Drobne line FOR NO KEY
--     UPDATE -> the category's own line FOR UPDATE (a concurrent save on it commits first or
--     waits; the basis is compared only after this) -> Y+1's line FOR NO KEY UPDATE.
--   budget_set_side(Y, category): the side row FOR NO KEY UPDATE, then (maybe) a zero line insert,
--     whose B1 trigger locks the same side row.
--   budget_save_item: the item FOR NO KEY UPDATE (B3a's pin guard locks it FOR SHARE, so a pin and
--     an item save queue).
--   Section 1's line trigger locks the side row after the line row; the RPCs have already taken
--     the side row first, so only a direct PATCH racing an RPC can deadlock (40P01, one side
--     fails, nothing is half-written).
--   Lines and memberships are inserted one category at a time, after the side row lock, so B1's
--   "insert in category_id order" requirement holds trivially.
--   Section 6's INSERT guards lock the side row FOR NO KEY UPDATE, the row B1's Drobne-or-line
--     trigger on the same INSERT has already locked (it fires first, by name), so they add no new
--     lock to the order.
--   Section 6's BU062 check, at commit: the category row FOR SHARE, then the side row FOR NO KEY
--     UPDATE, then it reads the line and the membership. Category before side is the order B1's
--     restore trigger takes (it updates the category row, then locks the side rows), so a restore
--     and a line delete racing on a retired category queue instead of both passing. The side
--     row is the one every line or membership insert and every side change locks, so a side
--     change and a line delete racing on one pair queue too, and the later check sees the
--     earlier commit. A direct DELETE holds the line's row and then, at commit, the side row (the
--     inverse of the RPCs' side-before-line order), and an RPC that already holds the side row
--     asks for the category row at commit; either can deadlock only with a concurrent writer of the
--     same pair or a concurrent restore (40P01, one side fails, nothing is half-written; the
--     actions map 40P01 to "retry"). budget_create_plan's commit runs this check once per counted
--     side it inserted, so it takes those categories FOR SHARE at commit: a concurrent restore of
--     one of them (which holds the category row and waits for SHARE on budget_plans, B1) and the
--     creation can deadlock — one gets 40P01, which the create action maps to "retry".
--   The Drobne line: a member's DELETE of it holds the row FOR UPDATE until commit; the check queued
--     by a member's membership INSERT takes the plan's Drobne line FOR SHARE at commit, after the
--     side row B1's Drobne-or-line trigger took at the INSERT — side row before Drobne line,
--     budget_move_drobne's order. So a direct membership INSERT and a direct Drobne-line DELETE
--     queue on that row: if the DELETE commits first, the INSERT's check re-reads, finds no line
--     and raises BU062; if the INSERT's commit holds FOR SHARE first, the DELETE waits, and its own
--     check then sees the committed membership and raises BU062. The DELETE's check itself takes
--     no further lock (the row it removed is the lock). FOR SHARE also queues behind an RPC holding
--     the Drobne line FOR NO KEY UPDATE (a Drobne save or move), only until that RPC commits. A
--     cycle needs the inserting transaction to hold a row that RPC asks for after the Drobne line
--     (e.g. it also deleted the moving category's line); then 40P01, one side fails, nothing is
--     half-written, and the actions map 40P01 to "retry".
--   Section 6's I1 and I2 checks take no lock. A new plan or a new line is invisible to every
--     other transaction until it commits, so nobody can add sides or months to it, or remove them,
--     meanwhile; a category added concurrently waits for SHARE on budget_plans (B1) and seeds the
--     plan after it commits. A deleted side row stays locked FOR UPDATE until commit, so a second
--     DELETE waits on it and a second INSERT of the pair waits on its primary key.
--   Section 6's I12 check (check_budget_plan_total), at commit: a transaction-scoped advisory lock
--     on the plan ('budget_plan_total:' || plan id), then the plan-wide sum. Two members raising
--     one plan's amounts at once queue there, and the later sum counts the earlier commit. It
--     never waits on a row: not the plan row, which B2's approval holds FOR NO KEY UPDATE while it
--     copies the baseline (a member's edit must not wait for an approval, B2 races AC4).
--
-- THE BASIS (brief decision 2; §8: last write wins for one cell, not for its neighbours). Each
-- line or move payload carries `basis`, the stored state the action computed from. After taking
-- its locks the RPC compares the stored rows with it, in a canonical JSON form (no casts, so a
-- malformed basis is a mismatch, not an exception), and raises BU051 on any difference; the action
-- re-reads, recomputes and retries once, then reports "changed meanwhile". Two members on one cell:
-- the later write wins, through that retry.
--
-- PAYLOADS (camelCase, as B4a's pure output and part 1's payload).
--   Months: [{amountMinor, refundMinor, edited, refundEdited}] x 12, January first.
--   budget_save_line(p_line_id, p_line):
--     p_line.line       {mode, refund: null | {percent, delay}, months}  -- the line's new state
--     p_line.basis      {line: {mode, refund, months},                  -- the line as read
--                        previous: null | [12 amounts],                 -- Y-1's line, same category
--                        next: null | {lineId, refund, refundEdited: [12 booleans]},  -- Y+1's
--                        members: absent | null | [category ids]}       -- Drobne line only
--     p_line.nextYear   null | [{month, refundMinor}]   -- Y+1's months 1..its own delay, not edited
--     p_line.confirmedOverwrites  required (the confirmed count of hand-edited amounts plus
--                       hand-edited refunds) when the mode changes or refunded goes on
--   budget_move_drobne(p_plan_id, p_category_id, p_direction 'in' | 'out', p_payload):
--     p_payload.basis   {category: null | [12 amounts], drobne: null | [12 amounts], next: as above}
--     p_payload.drobne  [12 amounts] for 'in' (moveIntoDrobne's result); ignored for 'out'
--     p_payload.category [12 amounts] for 'out' (moveOutOfDrobne's categoryAmounts); ignored for 'in'
--     p_payload.nextYear as above
--   budget_save_item(p_item): {id: null | uuid, planId (insert), name, kind, categoryId,
--     suggestion: absent | boolean, payments: [{month, amountMinor}], refunds: [...]}.
--
-- ORDER OF WRITES (B1's constraints refuse the other orders — known trap 2):
--   - refunded off: the months (refunds zeroed) first, then the line (BU006); refunded on: the line
--     (refunded, p, n) first, then the months (BU005). refund_edited flags are kept when the refund
--     is turned off (they survive, and a later re-prefill counts them).
--   - Drobne in: delete the category's line (months cascade), then insert the membership (BU004),
--     then Drobne's amounts, creating the Drobne line when the plan has none (two concurrent first
--     moves: the loser's budget_lines_one_drobne_key 23505 becomes BU051, the single retry).
--     Drobne out: delete the membership, then insert the category's line (BU003).
--   - an item update: lock the item, delete its refunds and payments, update name/kind/category/
--     suggestion (BU008 sees no refunds), insert payments, then refunds (BU007 sees the new kind),
--     then `set constraints budget_items_need_payment immediate` (BU009 inside the RPC).
--
-- THE DIRECT-WRITE INVARIANTS (section 6; .ai/review/budget-b4b2.round2-impl.md). month.ts keeps
-- only Wydatki Drobne members and throws on an active counted category with no line; prefillPlan
-- throws on a refunded non-Wydatki line, so year Y+1 could never be created. Section 1 guards the
-- UPDATE routes; section 6 closes the INSERT and DELETE routes:
--   - guard_budget_line_refund_insert() (BEFORE INSERT on budget_lines): a member's refunded
--     `category` line whose category's side in that plan is not Wydatki -> BU057, the UPDATE path's
--     code and message. `authenticated` only.
--   - guard_budget_drobne_member_side() (BEFORE INSERT on budget_drobne_members): a member's
--     membership for a category whose side in that plan is not Wydatki -> BU055. `authenticated`
--     only.
--   - check_budget_category_placed(), the constraint trigger `budget_category_needs_placement`,
--     `deferrable initially deferred`, one name on four tables (so `set constraints
--     budget_category_needs_placement immediate` switches them all, as B1's no-payment trigger):
--     budget_plans AFTER INSERT; budget_category_sides AFTER INSERT OR UPDATE OF side OR DELETE;
--     budget_lines AFTER INSERT OR DELETE; budget_drobne_members AFTER INSERT OR DELETE. Under the
--     same name, check_budget_plan_total() (I12, round 5) on budget_line_months AFTER INSERT OR
--     UPDATE OF amount_minor, refund_minor (WHEN also: the new row is not all zero) and on
--     budget_item_payments and budget_item_refunds AFTER INSERT OR UPDATE OF amount_minor. At commit
--     it checks the end state of the invariant each event could break (THE MEMBER WRITE MATRIX),
--     else BU062 — one code for the whole end-state family (the verifiers' tests require BU062
--     where they name a code). `authenticated` only (/cto, round 2): every trigger's WHEN is
--     `current_user = 'authenticated'`, evaluated at the row event, so a member's direct write and
--     every RPC (invoker, so run as the member) queue the check, and a `postgres` write queues
--     nothing (WRITE PATHS: repair access). Filters that need OLD or NEW live in the function,
--     because one trigger per table serves several events and a WHEN cannot read OLD for an INSERT
--     or NEW for a DELETE: a side INSERT or change is checked only for a counted side, and a change
--     only out of poza_planem (a move between the two counted sides keeps whatever line or
--     membership the pair had; removing one is a DELETE, which queues its own check). Deferred, so
--     a legal replacement inside one transaction passes: the Drobne move deletes the line before
--     inserting the membership (B1's BU004 refuses both at once), a side or a line is inserted
--     before what completes it, a side row is replaced by DELETE and INSERT. Every RPC ends legal:
--     budget_move_drobne deletes and inserts in one transaction, and 'in' creates the Drobne line
--     (with its twelve months) when the plan has none; budget_set_side inserts a zero line with
--     twelve months when a counted side has neither; budget_save_line and budget_save_item add or
--     remove no line, side or membership. budget_create_plan inserts the plan, every side (the
--     payload's, then every category still missing one), the payload's lines each with its twelve
--     months (BU042 refuses another count), the Drobne line before the memberships (prefillPlan
--     gives one whenever it gives members), then a zero line with twelve months for every active
--     counted category with neither, all before it returns. B1's category triggers are SECURITY
--     DEFINER, so inside them current_user is the owner, WHEN is false and nothing is queued (they
--     insert a side with a twelve-month line anyway; a category added while a member's plan is
--     uncommitted waits for SHARE on budget_plans and then seeds it).
--   budget_create_plan (part 1) runs as the member, so the INSERT guards see its writes. Its
--   payload's sides and lines come from one map (src/lib/budget/create.ts sends loaded.sides, and
--   prefillPlan's categories carry the same sides), and prefillPlan's categoryLine throws on a
--   refunded line whose side is not Wydatki, so its payload never carries a refunded non-Wydatki
--   line and BU057 cannot fire there.
--
-- THE STORED-PLAN INVARIANTS (round 4, /cto: every `throw` a stored plan can reach in
-- supabase/functions/_shared/budget/{pieces,month,prefill,refund,drobne,grid,items}.ts and
-- src/lib/budget/data.ts; there is no src/lib/budget/assemble.ts). For each plan:
--   I1  every category, retired included, has exactly one side row (pieces.ts toPiece, month.ts
--       sideOf, prefill.ts sideOf: "has no side in the plan"; one by the primary key).
--   I2  every line has exactly the months 1..12 (month.ts checkMonths, prefill.ts prepare,
--       refund.ts, drobne.ts: "a line has 12 months"; month.ts monthOf).
--   I3  an active category on a counted side has a `category` line or a Drobne membership
--       (month.ts placementOf: "is on the ... side but has no line").
--   I4  never both a line and a membership (month.ts: "is a Drobne member and has its own line").
--   I5  Drobne members imply the Drobne line (month.ts: "has Drobne members but no Drobne line").
--   I6  at most one Drobne line, at most one line per category, a `category` line has a category
--       and the Drobne line none (month.ts and prefill.ts: "more than one Drobne line", "has two
--       lines", "a category line has no category").
--   I7  a refunded line is a `category` line on Wydatki, the Drobne line is never refunded, p and
--       n are set iff refunded, p 0..100 and n 0..6 (prefill.ts categoryLine "only a Wydatki line is
--       refunded"; refund.ts checkRefund); a month's refund is 0 on a line that is not refunded.
--   I8  a Drobne member is on Wydatki (month.ts filters the others out; with I5 and I3 a
--       non-Wydatki member is an unplaced counted category).
--   I9  every amount is an integer within +-999999999999999 grosze, below 2^53 (month.ts,
--       refund.ts, drobne.ts, prefill.ts "an amount is a safe integer"); a mode is average or
--       last_year (prefill.ts checkMode).
--   I10 an item has at least one payment; every payment and refund is > 0, at most
--       999999999999999 and in month 1..12; a wpływ has no refund; a name is 1..80 trimmed
--       characters (items.ts checkItem, checkAmounts; grid.ts payment/refund month).
--   I11 a plan's year is 2000..2100 (pieces.ts monthKeyOf wants four digits).
--   I12 (round 5) Σ|amount_minor| + Σ|refund_minor| over the plan's line months, plus Σ
--       amount_minor over its items' payments and refunds, is at most 9007199254740991 (2^53 - 1).
--       Each row is within +-999999999999999 (I9, B1's checks, kept: B1, B2 and B5a assert that
--       boundary), but ten rows can pass 2^53 and pieces.ts exactSum throws ("a sum of grosze is
--       outside the safe integer range"). Every sum the pure code forms over stored amounts of one
--       plan has a magnitude at most that total, so it stays safe: month.ts plannedMinor =
--       amount - refund per line month, and plannedExpensesMinor / plannedInflowsMinor (lines'
--       planned plus the month's item payments minus item refunds); grid.ts every row total
--       (twelve months of a line, of the planned figures, of item payments and refunds), net and
--       cumulativeNet; items.ts plannedMinor, refundsPlannedMinor, dueMinor, refundsDueMinor (one
--       item's payments or refunds); drobne.ts moveIntoDrobne (Drobne's plus a category's amount,
--       same plan and month); refund.ts refundOf (exact in bigint, |result| <= |amount|). prefill.ts
--       reads year Y-1's stored amounts only one row at a time or as Drobne's sum of members'
--       prefilled months, which are bounded by Y-1's own I12. Out of scope, because they are sums
--       of transactions, not of stored plan amounts: every actual figure (pieces.ts baseNets and
--       debit/credit, month.ts actualMinor, items.ts spentMinor, refundedMinor, receivedMinor),
--       month.ts differenceMinor = actual - planned (plain subtraction of a transaction sum and a
--       bounded plan figure), and B4a's averages in prefill.ts (from Y-1's transactions). B2's
--       baseline is a copy taken at approval, when I12 held, and no pure code sums it with the plan.
--   Not plan rows, so not in the matrix: a Drobne member named twice (I6's primary key covers it),
--   "category ... is unknown" (every line, side and membership references `categories`), a piece
--   pinned twice or both pinned and flagged (B3a: budget_pins_piece_key, budget_one_offs_piece_key,
--   BU012), a pin's item kind (read through the pin's item), "the plan's lines differ between
--   months" (grid.ts; placement does not depend on the month), and prefill.ts's "nothing to
--   average" (a loader timing case: a Y-1 plan exists but no month of Y-1 is complete yet, and a
--   category has no Y-1 line — not a state a write makes; reported to /cto, not enforced here).
--
-- THE MEMBER WRITE MATRIX (round 4). The eight B1 tables x INSERT / UPDATE / DELETE by a member
-- (aal2) through PostgREST or a direct SQL session as `authenticated`. Each cell: the invariants
-- it could break and what enforces them. "pinned" is B1's 42501 guard on key columns, BU0xx are
-- the codes of B1 and this migration, "s1"/"s6" this migration's sections; BU062 is s6's deferred
-- end-state check (above).
--   budget_plans
--     INSERT  I1 (a plan with no sides): BU062 at commit, every category has a side in it. I11:
--             budget_plans_year_check. Status: B1's guard (draft only, 42501).
--     UPDATE  cannot break any: id, year, created_at, status and approval columns are pinned
--             (42501); nothing else is stored.
--     DELETE  cannot: no privilege and no policy (42501).
--   budget_category_sides
--     INSERT  I1: primary key (one per pair), FK to plan and category. I3: BU062 at commit for a
--             counted side.
--     UPDATE  I3: BU062 at commit, out of poza_planem to a counted side. I7/I8: s1 BU055/BU056
--             (every role). Side value: budget_category_sides_side_check. Keys pinned.
--     DELETE  I1: BU062 at commit, the pair has a side row again. A side still used by a line or a
--             membership cannot go at all (B1's NO ACTION foreign keys, 23503).
--   budget_lines
--     INSERT  I2: BU062 at commit, the line has twelve months. I4: BU003. I6: budget_lines_plan_
--             category_key, budget_lines_one_drobne_key, budget_lines_category_kind_check. I7: s6
--             BU057 (BEFORE INSERT), budget_lines_drobne_not_refunded_check, _refund_set_check,
--             _refund_percent_check, _refund_delay_check. I9: budget_lines_mode_check. A line needs
--             its side row (FK).
--     UPDATE  id, plan_id, kind, category_id pinned (42501), so I1-I6 cannot move. I7: s1 BU057
--             (refunded on), BU006 (off with a refund left), the four checks above. I9: mode check.
--     DELETE  I3: BU062 at commit for the category's line. I5: BU062 at commit for the Drobne line
--             while the plan has members. Months go by cascade with their line only.
--   budget_line_months
--     INSERT  I2: cannot exceed twelve (primary key (line_id, month), budget_line_months_month_check
--             1..12); a short line is the line INSERT's cell. I7: BU005. I9: amount and refund
--             checks. I12: BU062 at commit. Currency: budget_line_months_currency_check.
--     UPDATE  line_id, month, currency pinned (42501), so I2 cannot move. I7: BU005. I9: checks.
--             I12: BU062 at commit.
--     DELETE  cannot: no privilege and no policy (42501).
--   budget_drobne_members
--     INSERT  I4: BU004. I5: BU062 at commit, the plan has its Drobne line. I8: s6 BU055 (BEFORE
--             INSERT). Duplicate: primary key. Needs its side row (FK).
--     UPDATE  cannot break any: plan_id and category_id, the only columns, are pinned (42501).
--     DELETE  I3: BU062 at commit, the category has a line again (or is retired, or poza_planem).
--   budget_items
--     INSERT  I10: BU009 at commit (B1, every role), BU001/BU002 and budget_items_name_check,
--             budget_items_kind_check. Category FK.
--     UPDATE  I10: BU008 (to wpływ with refunds), name and kind checks; id, plan_id, created_at
--             pinned.
--     DELETE  cannot: its payments, refunds and pins go by cascade; no invariant needs an item.
--   budget_item_payments
--     INSERT  I10: amount and month checks (budget_item_payments_amount_check, _month_check).
--             I12: BU062 at commit.
--     UPDATE  I10: the same checks; id, item_id, currency pinned (42501). I12: BU062 at commit.
--     DELETE  I10: BU009 at commit (B1, every role).
--   budget_item_refunds
--     INSERT  I10: BU007 (only a wydatek), amount and month checks. I12: BU062 at commit.
--     UPDATE  I10: the same checks; id, item_id, currency pinned (42501). I12: BU062 at commit.
--     DELETE  cannot: an item may have no refund, and a removal only lowers I12's total.
--   (Any other DELETE — a line, an item and its cascades — can only lower I12's total.)
--   `categories` (not a budget table, but I1/I3 read it): a member adds a category only through
--   add_category, whose B1 trigger gives it a side and a twelve-month line in every plan; restoring
--   one gives back what I3 needs (B1's restore trigger); retiring one relaxes I3; nobody deletes
--   one. B3a's budget_pins and budget_one_offs are B3a's own matrix.
--
-- ERROR CODES (continue part 1's BU040-BU043):
--   BU050  the line no longer exists (e.g. removed by a move into Drobne meanwhile)
--   BU051  the stored rows differ from the payload's basis (changed meanwhile; retry once), or a
--          concurrent first Drobne line was created (budget_lines_one_drobne_key)
--   BU052  a mode switch or refunded-on whose confirmedOverwrites is missing or differs from the
--          stored count of hand-edited amounts plus hand-edited refunds
--   BU053  a malformed payload, direction or side
--   BU055  a side other than Wydatki for a category that is a Drobne member of that plan (trigger),
--          or a member's INSERT of a Drobne membership for a category whose side in that plan is
--          not Wydatki (section 6; `authenticated` only)
--   BU056  a side other than Wydatki for a category with a refunded line in that plan (trigger)
--   BU057  refunded turned on (false -> true) while the category's side is not Wydatki (trigger),
--          or a member's INSERT of a refunded line for such a category (section 6; `authenticated`
--          only)
--   BU058  a Drobne move that does not fit the state: in — not Wydatki, no own line, or already a
--          member; out — not a member ("already moved")
--   BU059  unknown plan, or no side row for (plan, category)
--   BU060  the item to update does not exist
--   BU061  a payload that would make an item a suggestion (only part 1 writes suggestions)
--   BU062  at commit (deferred; `authenticated` only), the stored-plan end state a member's write
--          broke (THE MEMBER WRITE MATRIX): a new plan without a side for every category, or a
--          side row deleted and not replaced (I1); a new line without its twelve months (I2); an
--          active category on a counted side with neither a `category` line nor a Drobne
--          membership, after a line or membership DELETE, a counted side INSERT, or a side change
--          out of poza_planem (I3); Drobne members and no Drobne line, after the Drobne line's
--          DELETE or a membership's INSERT (I5); a plan whose amounts add up to more than
--          9007199254740991 grosze, after a line month's, payment's or refund's INSERT or UPDATE
--          (I12)
--   42501  not a household member with aal2, or no privilege
-- B1's codes and checks keep theirs (BU001/BU002 name, BU003-BU009, 23514, 23503, 23505).

-- ---------------------------------------------------------------------------
-- 1. The side rules, in BEFORE triggers (every route, every role)
-- ---------------------------------------------------------------------------

-- A Drobne member, or a category with a refunded line, stays Wydatki. month.ts keeps only Wydatki
-- members (and placementOf throws on an active counted category with no line); prefillPlan throws
-- on a refunded non-Wydatki line, so Y+1 could never be created. The UPDATE already holds the side
-- row's lock (taken before BEFORE row triggers run), the same row a move and refunded-on lock
-- first, so the checks below see their committed rows.
create function public.budget_side_rules()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.side is distinct from 'wydatki' then
    if exists (
      select 1 from public.budget_drobne_members as d
       where d.plan_id = new.plan_id and d.category_id = new.category_id
    ) then
      raise exception 'BU055: the category is in Drobne wydatki; move it out first'
        using errcode = 'BU055';
    end if;
    if exists (
      select 1 from public.budget_lines as l
       where l.plan_id = new.plan_id and l.category_id = new.category_id and l.refunded
    ) then
      raise exception 'BU056: the category''s line is refunded; turn the refund off first'
        using errcode = 'BU056';
    end if;
  end if;
  return new;
end;
$$;

-- Refunded only on a Wydatki line: when refunded goes false -> true (or a postgres repair moves a
-- refunded line to another pair). The side row is locked FOR NO KEY UPDATE first, the lock moves
-- and side changes take. A missing side row is left to the foreign key (23503); a refunded Drobne
-- line to B1's budget_lines_drobne_not_refunded_check. A member's INSERT is section 6's
-- (`authenticated` only: B2's committed fixture tests/budget-b2/support.ts inserts a refunded line
-- on a Przychody category as `postgres` to prove the baseline keeps its refund on its own side).
create function public.budget_line_refund_side()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_side text;
begin
  if new.refunded and new.kind = 'category'
     and (not old.refunded
          or new.plan_id is distinct from old.plan_id or new.category_id is distinct from old.category_id) then
    select s.side into v_side
      from public.budget_category_sides as s
     where s.plan_id = new.plan_id and s.category_id = new.category_id
       for no key update;
    if found and v_side is distinct from 'wydatki' then
      raise exception 'BU057: only a Wydatki line can be refunded' using errcode = 'BU057';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.budget_side_rules() from public, anon, authenticated, service_role;
revoke all on function public.budget_line_refund_side() from public, anon, authenticated, service_role;

create trigger budget_category_sides_rules
  before update on public.budget_category_sides
  for each row execute function public.budget_side_rules();

create trigger budget_lines_refund_side
  before update on public.budget_lines
  for each row execute function public.budget_line_refund_side();

-- ---------------------------------------------------------------------------
-- 2. budget_save_line
-- ---------------------------------------------------------------------------

create function public.budget_save_line(p_line_id uuid, p_line jsonb)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_int constant text := '^-?[0-9]{1,15}$';
  v_plan uuid;
  v_kind text;
  v_category uuid;
  v_year integer;
  v_line public.budget_lines;
  v_next public.budget_lines;
  v_next_found boolean := false;
  v_prev_line uuid;
  v_basis jsonb;
  v_new jsonb;
  v_next_months jsonb;
  v_count integer;
  v_stored jsonb;
  v_given jsonb;
begin
  if not public.is_household_member() then
    raise exception 'budget_save_line: not a household member with a TOTP session'
      using errcode = '42501';
  end if;

  -- Shape. The new state is cast below, so it is checked strictly; the basis is only compared.
  if jsonb_typeof(p_line) is distinct from 'object'
     or jsonb_typeof(p_line -> 'line') is distinct from 'object'
     or jsonb_typeof(p_line -> 'basis') is distinct from 'object'
     or jsonb_typeof(p_line -> 'basis' -> 'line') is distinct from 'object' then
    raise exception 'BU053: expected {line, basis: {line}}' using errcode = 'BU053';
  end if;
  v_basis := p_line -> 'basis';
  v_new := p_line -> 'line';
  if jsonb_typeof(v_new -> 'mode') is distinct from 'string'
     or jsonb_typeof(v_new -> 'refund') not in ('null', 'object')
     or jsonb_typeof(v_new -> 'refund') is null
     or jsonb_typeof(v_new -> 'months') is distinct from 'array' then
    raise exception 'BU053: expected a line {mode, refund, months}' using errcode = 'BU053';
  end if;
  if jsonb_array_length(v_new -> 'months') <> 12 then
    raise exception 'BU053: expected twelve months' using errcode = 'BU053';
  end if;
  if exists (
    select 1 from jsonb_array_elements(v_new -> 'months') as x(e)
     where not coalesce(
       jsonb_typeof(e -> 'amountMinor') = 'number' and (e ->> 'amountMinor') ~ v_int
       and jsonb_typeof(e -> 'refundMinor') = 'number' and (e ->> 'refundMinor') ~ v_int
       and jsonb_typeof(e -> 'edited') = 'boolean' and jsonb_typeof(e -> 'refundEdited') = 'boolean',
       false)
  ) then
    raise exception 'BU053: a month is {amountMinor, refundMinor, edited, refundEdited}' using errcode = 'BU053';
  end if;
  if jsonb_typeof(v_new -> 'refund') = 'object'
     and not coalesce(
       jsonb_typeof(v_new -> 'refund' -> 'percent') = 'number' and (v_new -> 'refund' ->> 'percent') ~ '^[0-9]{1,3}$'
       and jsonb_typeof(v_new -> 'refund' -> 'delay') = 'number' and (v_new -> 'refund' ->> 'delay') ~ '^[0-9]{1,3}$',
       false) then
    raise exception 'BU053: a refund is {percent, delay}, whole numbers' using errcode = 'BU053';
  end if;
  v_next_months := coalesce(p_line -> 'nextYear', 'null'::jsonb);
  if jsonb_typeof(v_next_months) not in ('null', 'array') then
    raise exception 'BU053: nextYear is null or an array' using errcode = 'BU053';
  end if;
  if jsonb_typeof(v_next_months) = 'array' and exists (
    select 1 from jsonb_array_elements(v_next_months) as x(e)
     where not coalesce(
       jsonb_typeof(e -> 'month') = 'number' and (e ->> 'month') ~ '^[0-9]{1,2}$'
       and jsonb_typeof(e -> 'refundMinor') = 'number' and (e ->> 'refundMinor') ~ v_int,
       false)
  ) then
    raise exception 'BU053: a next-year month is {month, refundMinor}' using errcode = 'BU053';
  end if;

  -- Which line, plan and year; no lock yet (the locks below follow the global order).
  select l.plan_id, l.kind, l.category_id, p.year into v_plan, v_kind, v_category, v_year
    from public.budget_lines as l join public.budget_plans as p on p.id = l.plan_id
   where l.id = p_line_id;
  if not found then
    raise exception 'BU050: the line no longer exists' using errcode = 'BU050';
  end if;

  if v_kind = 'category' then
    -- Y-1's line of the same category, read by refundRows.
    select l.id into v_prev_line
      from public.budget_lines as l join public.budget_plans as p on p.id = l.plan_id
     where p.year = v_year - 1 and l.kind = 'category' and l.category_id = v_category
       for share of l;
    perform 1 from public.budget_category_sides as s
     where s.plan_id = v_plan and s.category_id = v_category
       for no key update;
  end if;

  select l.* into v_line from public.budget_lines as l where l.id = p_line_id for no key update;
  if not found then
    raise exception 'BU050: the line no longer exists' using errcode = 'BU050';
  end if;

  if v_kind = 'category' then
    select l.* into v_next
      from public.budget_lines as l join public.budget_plans as p on p.id = l.plan_id
     where p.year = v_year + 1 and l.kind = 'category' and l.category_id = v_category
       for no key update of l;
    v_next_found := found;
  end if;

  -- The basis: the line as read.
  select jsonb_build_object(
           'mode', v_line.mode,
           'refund', case when v_line.refunded
                          then jsonb_build_object('percent', v_line.refund_percent, 'delay', v_line.refund_delay)
                          else 'null'::jsonb end,
           'months', coalesce(jsonb_agg(jsonb_build_object(
                       'amountMinor', m.amount_minor, 'refundMinor', m.refund_minor,
                       'edited', m.edited, 'refundEdited', m.refund_edited) order by m.month), '[]'::jsonb))
    into v_stored
    from public.budget_line_months as m where m.line_id = p_line_id;
  select jsonb_build_object(
           'mode', v_basis -> 'line' -> 'mode',
           'refund', case when jsonb_typeof(v_basis -> 'line' -> 'refund') = 'object'
                          then jsonb_build_object('percent', v_basis -> 'line' -> 'refund' -> 'percent',
                                                  'delay', v_basis -> 'line' -> 'refund' -> 'delay')
                          else v_basis -> 'line' -> 'refund' end,
           'months', coalesce((
             select jsonb_agg(jsonb_build_object(
                      'amountMinor', e -> 'amountMinor', 'refundMinor', e -> 'refundMinor',
                      'edited', e -> 'edited', 'refundEdited', e -> 'refundEdited') order by n)
               from jsonb_array_elements(case when jsonb_typeof(v_basis -> 'line' -> 'months') = 'array'
                                              then v_basis -> 'line' -> 'months' else '[]'::jsonb end)
                    with ordinality as x(e, n)), '[]'::jsonb))
    into v_given;
  if v_stored is distinct from v_given then
    raise exception 'BU051: the line changed meanwhile' using errcode = 'BU051';
  end if;

  if v_kind = 'category' then
    -- Y-1's amounts (null: no such plan or line).
    if v_prev_line is null then
      v_stored := 'null'::jsonb;
    else
      select coalesce(jsonb_agg(m.amount_minor order by m.month), '[]'::jsonb) into v_stored
        from public.budget_line_months as m where m.line_id = v_prev_line;
    end if;
    if v_stored is distinct from coalesce(v_basis -> 'previous', 'null'::jsonb) then
      raise exception 'BU051: the previous year''s line changed meanwhile' using errcode = 'BU051';
    end if;

    -- Y+1's p, n and refund_edited flags (null: no such plan or line).
    if not v_next_found then
      v_stored := 'null'::jsonb;
    else
      select jsonb_build_object(
               'lineId', v_next.id,
               'refund', case when v_next.refunded
                              then jsonb_build_object('percent', v_next.refund_percent, 'delay', v_next.refund_delay)
                              else 'null'::jsonb end,
               'refundEdited', coalesce(jsonb_agg(m.refund_edited order by m.month), '[]'::jsonb))
        into v_stored
        from public.budget_line_months as m where m.line_id = v_next.id;
    end if;
    v_given := coalesce(v_basis -> 'next', 'null'::jsonb);
    if jsonb_typeof(v_given) = 'object' then
      v_given := jsonb_build_object(
        'lineId', v_given -> 'lineId',
        'refund', case when jsonb_typeof(v_given -> 'refund') = 'object'
                       then jsonb_build_object('percent', v_given -> 'refund' -> 'percent',
                                               'delay', v_given -> 'refund' -> 'delay')
                       else v_given -> 'refund' end,
        'refundEdited', v_given -> 'refundEdited');
    end if;
    if v_stored is distinct from v_given then
      raise exception 'BU051: the next year''s line changed meanwhile' using errcode = 'BU051';
    end if;
  elsif jsonb_typeof(v_basis -> 'members') = 'array'
        or (v_new ->> 'mode') is distinct from v_line.mode then
    -- The Drobne line: a re-prefill reads the members, so their set is part of its basis.
    if jsonb_typeof(v_basis -> 'members') is distinct from 'array' then
      raise exception 'BU053: a Drobne re-prefill carries its members' using errcode = 'BU053';
    end if;
    select coalesce(jsonb_agg(d.category_id::text order by d.category_id::text collate "C"), '[]'::jsonb)
      into v_stored
      from public.budget_drobne_members as d where d.plan_id = v_plan;
    select coalesce(jsonb_agg(x.e order by (x.e #>> '{}') collate "C"), '[]'::jsonb) into v_given
      from jsonb_array_elements(v_basis -> 'members') as x(e);
    if v_stored is distinct from v_given then
      raise exception 'BU051: Drobne''s members changed meanwhile' using errcode = 'BU051';
    end if;
  end if;

  -- A re-prefill (mode switch, refunded on) overwrites every month: the member confirmed a count.
  if (v_new ->> 'mode') is distinct from v_line.mode
     or (not v_line.refunded and jsonb_typeof(v_new -> 'refund') = 'object') then
    select (count(*) filter (where m.edited) + count(*) filter (where m.refund_edited))::integer
      into v_count
      from public.budget_line_months as m where m.line_id = p_line_id;
    if (p_line -> 'confirmedOverwrites') is distinct from to_jsonb(v_count) then
      raise exception 'BU052: the number of hand-edited months to overwrite differs from the confirmed one'
        using errcode = 'BU052';
    end if;
  end if;

  if jsonb_typeof(v_new -> 'refund') = 'null' then
    -- Refunds zeroed (if they were not) before refunded goes off (BU006).
    update public.budget_line_months as m
       set amount_minor = (e ->> 'amountMinor')::bigint, refund_minor = (e ->> 'refundMinor')::bigint,
           edited = (e ->> 'edited')::boolean, refund_edited = (e ->> 'refundEdited')::boolean
      from jsonb_array_elements(v_new -> 'months') with ordinality as x(e, n)
     where m.line_id = p_line_id and m.month = x.n
       and (m.amount_minor, m.refund_minor, m.edited, m.refund_edited) is distinct from
           ((e ->> 'amountMinor')::bigint, (e ->> 'refundMinor')::bigint,
            (e ->> 'edited')::boolean, (e ->> 'refundEdited')::boolean);
    update public.budget_lines as l
       set mode = v_new ->> 'mode', refunded = false, refund_percent = null, refund_delay = null
     where l.id = p_line_id
       and (l.mode, l.refunded, l.refund_percent, l.refund_delay) is distinct from
           (v_new ->> 'mode', false, null::smallint, null::smallint);
  else
    -- refunded, p and n before any non-zero refund (BU005).
    update public.budget_lines as l
       set mode = v_new ->> 'mode', refunded = true,
           refund_percent = (v_new -> 'refund' ->> 'percent')::smallint,
           refund_delay = (v_new -> 'refund' ->> 'delay')::smallint
     where l.id = p_line_id
       and (l.mode, l.refunded, l.refund_percent, l.refund_delay) is distinct from
           (v_new ->> 'mode', true, (v_new -> 'refund' ->> 'percent')::smallint,
            (v_new -> 'refund' ->> 'delay')::smallint);
    update public.budget_line_months as m
       set amount_minor = (e ->> 'amountMinor')::bigint, refund_minor = (e ->> 'refundMinor')::bigint,
           edited = (e ->> 'edited')::boolean, refund_edited = (e ->> 'refundEdited')::boolean
      from jsonb_array_elements(v_new -> 'months') with ordinality as x(e, n)
     where m.line_id = p_line_id and m.month = x.n
       and (m.amount_minor, m.refund_minor, m.edited, m.refund_edited) is distinct from
           ((e ->> 'amountMinor')::bigint, (e ->> 'refundMinor')::bigint,
            (e ->> 'edited')::boolean, (e ->> 'refundEdited')::boolean);
  end if;

  -- Y+1's months 1..its own delay that are not hand-edited (nextYearRefundRows' result).
  if jsonb_typeof(v_next_months) = 'array' and jsonb_array_length(v_next_months) > 0 then
    if not v_next_found or not v_next.refunded then
      raise exception 'BU053: next-year months for a line that is not refunded' using errcode = 'BU053';
    end if;
    if exists (select 1 from jsonb_array_elements(v_next_months) as x(e)
                where (e ->> 'month')::integer not between 1 and v_next.refund_delay)
       or exists (select 1 from jsonb_array_elements(v_next_months) as x(e)
                   group by e ->> 'month' having count(*) > 1) then
      raise exception 'BU053: a next-year month outside 1..its delay, or twice' using errcode = 'BU053';
    end if;
    update public.budget_line_months as m
       set refund_minor = (e ->> 'refundMinor')::bigint
      from jsonb_array_elements(v_next_months) as x(e)
     where m.line_id = v_next.id and m.month = (e ->> 'month')::smallint
       and not m.refund_edited and m.refund_minor is distinct from (e ->> 'refundMinor')::bigint;
  end if;
end;
$$;

revoke all on function public.budget_save_line(uuid, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.budget_save_line(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. budget_move_drobne (AC23-AC25)
-- ---------------------------------------------------------------------------

create function public.budget_move_drobne(
  p_plan_id uuid, p_category_id uuid, p_direction text, p_payload jsonb
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_int constant text := '^-?[0-9]{1,15}$';
  v_year integer;
  v_side text;
  v_drobne public.budget_lines;
  v_drobne_found boolean;
  v_line public.budget_lines;
  v_line_found boolean;
  v_next public.budget_lines;
  v_next_found boolean;
  v_member boolean;
  v_basis jsonb;
  v_next_months jsonb;
  v_amounts jsonb;
  v_new_line uuid;
  v_stored jsonb;
  v_given jsonb;
begin
  if not public.is_household_member() then
    raise exception 'budget_move_drobne: not a household member with a TOTP session'
      using errcode = '42501';
  end if;

  if p_direction is null or p_direction not in ('in', 'out') then
    raise exception 'BU053: the direction is in or out' using errcode = 'BU053';
  end if;
  if jsonb_typeof(p_payload) is distinct from 'object'
     or jsonb_typeof(p_payload -> 'basis') is distinct from 'object' then
    raise exception 'BU053: expected {basis, ...}' using errcode = 'BU053';
  end if;
  v_basis := p_payload -> 'basis';
  -- The amounts this move writes: Drobne's for in, the category's new line for out.
  v_amounts := case when p_direction = 'in' then p_payload -> 'drobne' else p_payload -> 'category' end;
  if jsonb_typeof(v_amounts) is distinct from 'array' then
    raise exception 'BU053: expected twelve amounts' using errcode = 'BU053';
  end if;
  if jsonb_array_length(v_amounts) <> 12
     or exists (select 1 from jsonb_array_elements(v_amounts) as x(e)
                 where not coalesce(jsonb_typeof(e) = 'number' and (e #>> '{}') ~ v_int, false)) then
    raise exception 'BU053: expected twelve whole amounts' using errcode = 'BU053';
  end if;
  v_next_months := coalesce(p_payload -> 'nextYear', 'null'::jsonb);
  if jsonb_typeof(v_next_months) not in ('null', 'array') then
    raise exception 'BU053: nextYear is null or an array' using errcode = 'BU053';
  end if;
  if jsonb_typeof(v_next_months) = 'array' and exists (
    select 1 from jsonb_array_elements(v_next_months) as x(e)
     where not coalesce(
       jsonb_typeof(e -> 'month') = 'number' and (e ->> 'month') ~ '^[0-9]{1,2}$'
       and jsonb_typeof(e -> 'refundMinor') = 'number' and (e ->> 'refundMinor') ~ v_int,
       false)
  ) then
    raise exception 'BU053: a next-year month is {month, refundMinor}' using errcode = 'BU053';
  end if;

  select p.year into v_year from public.budget_plans as p where p.id = p_plan_id;
  if not found then
    raise exception 'BU059: unknown plan' using errcode = 'BU059';
  end if;

  -- 1. Locks, in the global order.
  select s.side into v_side
    from public.budget_category_sides as s
   where s.plan_id = p_plan_id and s.category_id = p_category_id
     for no key update;
  if not found then
    raise exception 'BU059: the category has no side in this plan' using errcode = 'BU059';
  end if;
  select l.* into v_drobne from public.budget_lines as l
   where l.plan_id = p_plan_id and l.kind = 'drobne'
     for no key update;
  v_drobne_found := found;
  select l.* into v_line from public.budget_lines as l
   where l.plan_id = p_plan_id and l.kind = 'category' and l.category_id = p_category_id
     for update;
  v_line_found := found;
  select l.* into v_next
    from public.budget_lines as l join public.budget_plans as p on p.id = l.plan_id
   where p.year = v_year + 1 and l.kind = 'category' and l.category_id = p_category_id
     for no key update of l;
  v_next_found := found;
  v_member := exists (select 1 from public.budget_drobne_members as d
                       where d.plan_id = p_plan_id and d.category_id = p_category_id);

  -- 2. The state for the direction.
  if p_direction = 'in' and (v_side <> 'wydatki' or not v_line_found or v_member) then
    raise exception 'BU058: the category cannot move into Drobne from its current state'
      using errcode = 'BU058';
  end if;
  if p_direction = 'out' and not v_member then
    raise exception 'BU058: the category is not in Drobne' using errcode = 'BU058';
  end if;

  -- The basis: the category's amounts (in), Drobne's, Y+1's p, n and refund_edited flags.
  if v_line_found then
    select coalesce(jsonb_agg(m.amount_minor order by m.month), '[]'::jsonb) into v_stored
      from public.budget_line_months as m where m.line_id = v_line.id;
  else
    v_stored := 'null'::jsonb;
  end if;
  if v_stored is distinct from coalesce(v_basis -> 'category', 'null'::jsonb) then
    raise exception 'BU051: the category''s line changed meanwhile' using errcode = 'BU051';
  end if;
  if v_drobne_found then
    select coalesce(jsonb_agg(m.amount_minor order by m.month), '[]'::jsonb) into v_stored
      from public.budget_line_months as m where m.line_id = v_drobne.id;
  else
    v_stored := 'null'::jsonb;
  end if;
  if v_stored is distinct from coalesce(v_basis -> 'drobne', 'null'::jsonb) then
    raise exception 'BU051: Drobne changed meanwhile' using errcode = 'BU051';
  end if;
  if not v_next_found then
    v_stored := 'null'::jsonb;
  else
    select jsonb_build_object(
             'lineId', v_next.id,
             'refund', case when v_next.refunded
                            then jsonb_build_object('percent', v_next.refund_percent, 'delay', v_next.refund_delay)
                            else 'null'::jsonb end,
             'refundEdited', coalesce(jsonb_agg(m.refund_edited order by m.month), '[]'::jsonb))
      into v_stored
      from public.budget_line_months as m where m.line_id = v_next.id;
  end if;
  v_given := coalesce(v_basis -> 'next', 'null'::jsonb);
  if jsonb_typeof(v_given) = 'object' then
    v_given := jsonb_build_object(
      'lineId', v_given -> 'lineId',
      'refund', case when jsonb_typeof(v_given -> 'refund') = 'object'
                     then jsonb_build_object('percent', v_given -> 'refund' -> 'percent',
                                             'delay', v_given -> 'refund' -> 'delay')
                     else v_given -> 'refund' end,
      'refundEdited', v_given -> 'refundEdited');
  end if;
  if v_stored is distinct from v_given then
    raise exception 'BU051: the next year''s line changed meanwhile' using errcode = 'BU051';
  end if;

  -- 3. The writes.
  if p_direction = 'in' then
    -- The line first (its months cascade), then the membership (BU004 refuses it while the line exists).
    delete from public.budget_lines as l where l.id = v_line.id;
    insert into public.budget_drobne_members (plan_id, category_id) values (p_plan_id, p_category_id);
    if v_drobne_found then
      update public.budget_line_months as m
         set amount_minor = (x.e #>> '{}')::bigint
        from jsonb_array_elements(v_amounts) with ordinality as x(e, n)
       where m.line_id = v_drobne.id and m.month = x.n
         and m.amount_minor is distinct from (x.e #>> '{}')::bigint;
    else
      begin
        insert into public.budget_lines (plan_id, kind) values (p_plan_id, 'drobne') returning id into v_new_line;
      exception when unique_violation then
        -- Another member's first move created Drobne meanwhile: the single retry re-reads it.
        raise exception 'BU051: Drobne was created meanwhile' using errcode = 'BU051';
      end;
      insert into public.budget_line_months (line_id, month, amount_minor)
      select v_new_line, x.n, (x.e #>> '{}')::bigint
        from jsonb_array_elements(v_amounts) with ordinality as x(e, n)
       order by x.n;
    end if;
  else
    -- The membership first, then the line (BU003 refuses the line while the membership exists).
    delete from public.budget_drobne_members as d
     where d.plan_id = p_plan_id and d.category_id = p_category_id;
    insert into public.budget_lines (plan_id, kind, category_id)
    values (p_plan_id, 'category', p_category_id) returning id into v_new_line;
    insert into public.budget_line_months (line_id, month, amount_minor)
    select v_new_line, x.n, (x.e #>> '{}')::bigint
      from jsonb_array_elements(v_amounts) with ordinality as x(e, n)
     order by x.n;
  end if;

  -- Y+1's months 1..its own delay that are not hand-edited: Y's line is gone (in) or zeros (out).
  if jsonb_typeof(v_next_months) = 'array' and jsonb_array_length(v_next_months) > 0 then
    if not v_next_found or not v_next.refunded then
      raise exception 'BU053: next-year months for a line that is not refunded' using errcode = 'BU053';
    end if;
    if exists (select 1 from jsonb_array_elements(v_next_months) as x(e)
                where (e ->> 'month')::integer not between 1 and v_next.refund_delay)
       or exists (select 1 from jsonb_array_elements(v_next_months) as x(e)
                   group by e ->> 'month' having count(*) > 1) then
      raise exception 'BU053: a next-year month outside 1..its delay, or twice' using errcode = 'BU053';
    end if;
    update public.budget_line_months as m
       set refund_minor = (e ->> 'refundMinor')::bigint
      from jsonb_array_elements(v_next_months) as x(e)
     where m.line_id = v_next.id and m.month = (e ->> 'month')::smallint
       and not m.refund_edited and m.refund_minor is distinct from (e ->> 'refundMinor')::bigint;
  end if;
end;
$$;

revoke all on function public.budget_move_drobne(uuid, uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.budget_move_drobne(uuid, uuid, text, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. budget_set_side
-- ---------------------------------------------------------------------------

-- The rules are section 1's triggers (BU055, BU056). A line of a category turned poza planem stays
-- stored (not shown, AC12; not in a baseline, B2), so turning it back restores its amounts.
create function public.budget_set_side(p_plan_id uuid, p_category_id uuid, p_side text)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_line uuid;
begin
  if not public.is_household_member() then
    raise exception 'budget_set_side: not a household member with a TOTP session'
      using errcode = '42501';
  end if;
  if p_side is null or p_side not in ('wydatki', 'przychody', 'poza_planem') then
    raise exception 'BU053: the side is wydatki, przychody or poza_planem' using errcode = 'BU053';
  end if;

  perform 1 from public.budget_category_sides as s
   where s.plan_id = p_plan_id and s.category_id = p_category_id
     for no key update;
  if not found then
    raise exception 'BU059: the category has no side in this plan' using errcode = 'BU059';
  end if;

  update public.budget_category_sides as s
     set side = p_side
   where s.plan_id = p_plan_id and s.category_id = p_category_id and s.side is distinct from p_side;

  if p_side <> 'poza_planem'
     and not exists (select 1 from public.budget_lines as l
                      where l.plan_id = p_plan_id and l.category_id = p_category_id)
     and not exists (select 1 from public.budget_drobne_members as d
                      where d.plan_id = p_plan_id and d.category_id = p_category_id) then
    insert into public.budget_lines (plan_id, kind, category_id)
    values (p_plan_id, 'category', p_category_id) returning id into v_line;
    insert into public.budget_line_months (line_id, month)
    select v_line, m from generate_series(1, 12) as x(m) order by m;
  end if;
end;
$$;

revoke all on function public.budget_set_side(uuid, uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.budget_set_side(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 5. budget_save_item (AC29: BU009 raised inside, for the action to map)
-- ---------------------------------------------------------------------------

create function public.budget_save_item(p_item jsonb)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uuid constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  v_id uuid;
  v_item public.budget_items;
  v_suggestion boolean;
  v_key text;
begin
  if not public.is_household_member() then
    raise exception 'budget_save_item: not a household member with a TOTP session'
      using errcode = '42501';
  end if;

  if jsonb_typeof(p_item) is distinct from 'object'
     or jsonb_typeof(p_item -> 'name') is distinct from 'string'
     or jsonb_typeof(p_item -> 'kind') is distinct from 'string'
     or not coalesce(jsonb_typeof(p_item -> 'categoryId') = 'string' and (p_item ->> 'categoryId') ~ v_uuid, false)
     or coalesce(jsonb_typeof(p_item -> 'id'), 'null') not in ('null', 'string')
     or coalesce(jsonb_typeof(p_item -> 'planId'), 'null') not in ('null', 'string')
     or coalesce(jsonb_typeof(p_item -> 'suggestion'), 'null') not in ('null', 'boolean') then
    raise exception 'BU053: expected an item {id, planId, name, kind, categoryId, payments, refunds}'
      using errcode = 'BU053';
  end if;
  if (jsonb_typeof(p_item -> 'id') = 'string' and (p_item ->> 'id') !~ v_uuid)
     or (jsonb_typeof(p_item -> 'planId') = 'string' and (p_item ->> 'planId') !~ v_uuid) then
    raise exception 'BU053: an id is a uuid' using errcode = 'BU053';
  end if;
  foreach v_key in array array['payments', 'refunds'] loop
    if jsonb_typeof(p_item -> v_key) is distinct from 'array' then
      raise exception 'BU053: expected payments and refunds arrays' using errcode = 'BU053';
    end if;
    if exists (
      select 1 from jsonb_array_elements(p_item -> v_key) as x(e)
       where not coalesce(
         jsonb_typeof(e -> 'month') = 'number' and (e ->> 'month') ~ '^-?[0-9]{1,4}$'
         and jsonb_typeof(e -> 'amountMinor') = 'number' and (e ->> 'amountMinor') ~ '^-?[0-9]{1,16}$',
         false)
    ) then
      raise exception 'BU053: a payment or refund is {month, amountMinor}, whole numbers' using errcode = 'BU053';
    end if;
  end loop;

  -- Deferred while assembling, even if the caller set it immediate; forced before returning.
  set constraints public.budget_items_need_payment deferred;

  if coalesce(jsonb_typeof(p_item -> 'id'), 'null') = 'null' then
    if (p_item -> 'suggestion') = 'true'::jsonb then
      raise exception 'BU061: only plan creation writes a suggestion' using errcode = 'BU061';
    end if;
    if coalesce(jsonb_typeof(p_item -> 'planId'), 'null') = 'null' then
      raise exception 'BU053: a new item names its plan' using errcode = 'BU053';
    end if;
    insert into public.budget_items (plan_id, name, kind, category_id, suggestion)
    values ((p_item ->> 'planId')::uuid, p_item ->> 'name', p_item ->> 'kind',
            (p_item ->> 'categoryId')::uuid, false)
    returning id into v_id;
  else
    v_id := (p_item ->> 'id')::uuid;
    select i.* into v_item from public.budget_items as i where i.id = v_id for no key update;
    if not found then
      raise exception 'BU060: the item does not exist' using errcode = 'BU060';
    end if;
    if jsonb_typeof(p_item -> 'planId') = 'string' and (p_item ->> 'planId')::uuid <> v_item.plan_id then
      raise exception 'BU053: an item stays in its plan' using errcode = 'BU053';
    end if;
    -- Only true -> false: a kept item never becomes a suggestion again.
    if (p_item -> 'suggestion') = 'true'::jsonb and not v_item.suggestion then
      raise exception 'BU061: only plan creation writes a suggestion' using errcode = 'BU061';
    end if;
    v_suggestion := case when (p_item -> 'suggestion') = 'false'::jsonb then false else v_item.suggestion end;
    delete from public.budget_item_refunds as r where r.item_id = v_id;
    delete from public.budget_item_payments as p where p.item_id = v_id;
    update public.budget_items as i
       set name = p_item ->> 'name', kind = p_item ->> 'kind',
           category_id = (p_item ->> 'categoryId')::uuid, suggestion = v_suggestion
     where i.id = v_id;
  end if;

  insert into public.budget_item_payments (item_id, month, amount_minor)
  select v_id, (e ->> 'month')::smallint, (e ->> 'amountMinor')::bigint
    from jsonb_array_elements(p_item -> 'payments') with ordinality as x(e, n)
   order by x.n;
  insert into public.budget_item_refunds (item_id, month, amount_minor)
  select v_id, (e ->> 'month')::smallint, (e ->> 'amountMinor')::bigint
    from jsonb_array_elements(p_item -> 'refunds') with ordinality as x(e, n)
   order by x.n;

  -- BU009 here, inside the RPC, so the action can map it to its copy (AC29).
  set constraints public.budget_items_need_payment immediate;
  return v_id;
end;
$$;

revoke all on function public.budget_save_item(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.budget_save_item(jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. The direct-write invariants (round 2; header: THE DIRECT-WRITE INVARIANTS)
-- ---------------------------------------------------------------------------

-- A member's INSERT of a refunded line: only on a Wydatki category (BU057, as the UPDATE path).
-- SECURITY INVOKER and `current_user = 'authenticated'`, B1's guard rule: `postgres` keeps repair
-- access. The side row is locked FOR NO KEY UPDATE before it is read, as section 1's UPDATE trigger
-- does (B1's Drobne-or-line trigger on this INSERT has already locked it). A missing side row is
-- left to the foreign key (23503); a refunded Drobne line to budget_lines_drobne_not_refunded_check.
create function public.guard_budget_line_refund_insert()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_side text;
begin
  if current_user = 'authenticated' and new.refunded and new.kind = 'category' then
    select s.side into v_side
      from public.budget_category_sides as s
     where s.plan_id = new.plan_id and s.category_id = new.category_id
       for no key update;
    if found and v_side is distinct from 'wydatki' then
      raise exception 'BU057: only a Wydatki line can be refunded' using errcode = 'BU057';
    end if;
  end if;
  return new;
end;
$$;

-- A member's INSERT of a Drobne membership: only for a Wydatki category (BU055, the side rule's
-- code: a Drobne member is Wydatki). Invoker, `authenticated` only, side row locked first, as above.
create function public.guard_budget_drobne_member_side()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_side text;
begin
  if current_user = 'authenticated' then
    select s.side into v_side
      from public.budget_category_sides as s
     where s.plan_id = new.plan_id and s.category_id = new.category_id
       for no key update;
    if found and v_side is distinct from 'wydatki' then
      raise exception 'BU055: only a Wydatki category can be in Drobne wydatki' using errcode = 'BU055';
    end if;
  end if;
  return new;
end;
$$;

-- At commit: an active category on a counted side keeps a line or a Drobne membership, and a plan
-- with Drobne members keeps its Drobne line (both BU062). Definer; who is checked is decided by
-- the triggers' WHEN clauses below (`authenticated` only), never by current_user in here (always
-- the owner). Locks: the category row FOR SHARE, then the
-- side row FOR NO KEY UPDATE (header, LOCK ORDER), then a fresh read of the line and the
-- membership.
create function public.check_budget_category_placed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_plan uuid;
  v_category uuid;
  v_active boolean;
  v_side text;
  v_months integer;
begin
  -- I1, a member's new plan: every category, retired included, has a side row in it at commit.
  -- budget_create_plan inserts every side before it returns. A category added meanwhile waits for
  -- this commit (B1's add trigger takes budget_plans in SHARE mode) and then adds its own side.
  if tg_table_name = 'budget_plans' then
    if exists (select 1 from public.budget_plans as p where p.id = new.id)
       and exists (
         select 1 from public.categories as c
          where not exists (select 1 from public.budget_category_sides as s
                             where s.plan_id = new.id and s.category_id = c.id)) then
      raise exception 'BU062: every category needs a side in each plan' using errcode = 'BU062';
    end if;
    return null;
  end if;

  -- I2, a member's new line: it has its twelve months at commit (B1's primary key and month check
  -- bound a line to months 1..12, so twelve rows are exactly 1..12; a member cannot remove a month
  -- or change its key). A line removed again in the same transaction passes. No lock: nobody else
  -- can see, so add months to, a line before it commits.
  if tg_table_name = 'budget_lines' and tg_op = 'INSERT' then
    if exists (select 1 from public.budget_lines as l where l.id = new.id) then
      select count(*)::integer into v_months
        from public.budget_line_months as m where m.line_id = new.id;
      if v_months <> 12 then
        raise exception 'BU062: a line needs its twelve months' using errcode = 'BU062';
      end if;
    end if;
    return null;
  end if;

  -- I5, a member's new Drobne membership: the plan must have its Drobne line at commit (month.ts:
  -- "the plan has Drobne members but no Drobne line"). Only while the membership still exists
  -- (one removed later in the transaction is its own event's business). Lock order as
  -- budget_move_drobne's: the side row (already held, taken by B1's Drobne-or-line trigger on the
  -- INSERT) before the Drobne line, taken FOR SHARE here. A member removing the Drobne line holds
  -- it FOR UPDATE, so the two queue: this check waits for that commit and then finds no line; or
  -- the removal waits for this commit and its own check then sees the new membership.
  if tg_table_name = 'budget_drobne_members' and tg_op = 'INSERT' then
    if exists (select 1 from public.budget_drobne_members as d
                where d.plan_id = new.plan_id and d.category_id = new.category_id) then
      perform 1 from public.budget_lines as l
       where l.plan_id = new.plan_id and l.kind = 'drobne'
         for share;
      if not found then
        raise exception 'BU062: a Drobne member needs the plan''s Drobne line'
          using errcode = 'BU062';
      end if;
    end if;
    return null;
  end if;

  if tg_table_name = 'budget_category_sides' then
    -- I1, a member's side removal: the category has a side row in that plan again at commit (a
    -- replacement inside the transaction passes; a plan that is gone passes).
    if tg_op = 'DELETE' then
      if exists (select 1 from public.budget_plans as p where p.id = old.plan_id)
         and not exists (select 1 from public.budget_category_sides as s
                          where s.plan_id = old.plan_id and s.category_id = old.category_id) then
        raise exception 'BU062: every category needs a side in each plan' using errcode = 'BU062';
      end if;
      return null;
    end if;
    -- I3 on a side INSERT or change: only a counted side, and a change only out of poza_planem (a
    -- move between the counted sides keeps the pair's line or membership). Not in the WHEN clause:
    -- one trigger serves INSERT, UPDATE and DELETE, and a WHEN cannot read OLD for an INSERT or NEW
    -- for a DELETE. OLD and NEW are the event's row images.
    if new.side not in ('wydatki', 'przychody')
       or (tg_op = 'UPDATE' and old.side is distinct from 'poza_planem') then
      return null;
    end if;
    v_plan := new.plan_id;
    v_category := new.category_id;
  else
    -- A line's or a membership's removal.
    v_plan := old.plan_id;
    v_category := old.category_id;
  end if;

  -- I5, the Drobne line (the only row with no category) removed: a plan with Drobne members keeps
  -- one, or month.ts cannot read the plan at all. No further lock: the removed row is what a
  -- concurrent membership INSERT's check waits on (above; header, LOCK ORDER).
  if v_category is null then
    if exists (select 1 from public.budget_drobne_members as d where d.plan_id = v_plan)
       and not exists (select 1 from public.budget_lines as l
                        where l.plan_id = v_plan and l.kind = 'drobne') then
      raise exception 'BU062: Drobne wydatki has members, so the plan keeps its Drobne line'
        using errcode = 'BU062';
    end if;
    return null;
  end if;

  -- I3: an active category on a counted side has a line or a membership.
  select c.active into v_active from public.categories as c where c.id = v_category for share;
  if not found or not v_active then
    return null;
  end if;

  select s.side into v_side
    from public.budget_category_sides as s
   where s.plan_id = v_plan and s.category_id = v_category
     for no key update;
  if not found or v_side not in ('wydatki', 'przychody') then
    return null;
  end if;

  if exists (
       select 1 from public.budget_lines as l
        where l.plan_id = v_plan and l.category_id = v_category and l.kind = 'category')
     or exists (
       select 1 from public.budget_drobne_members as d
        where d.plan_id = v_plan and d.category_id = v_category) then
    return null;
  end if;
  raise exception 'BU062: every counted category needs a line or a Drobne membership'
    using errcode = 'BU062';
end;
$$;

revoke all on function public.guard_budget_line_refund_insert() from public, anon, authenticated, service_role;
revoke all on function public.guard_budget_drobne_member_side() from public, anon, authenticated, service_role;
revoke all on function public.check_budget_category_placed() from public, anon, authenticated, service_role;

-- BEFORE triggers fire in name order: B1's `_line_or_drobne` (which locks the side row) first.
create trigger budget_lines_refund_side_insert
  before insert on public.budget_lines
  for each row execute function public.guard_budget_line_refund_insert();

create trigger budget_drobne_members_side_insert
  before insert on public.budget_drobne_members
  for each row execute function public.guard_budget_drobne_member_side();

-- One name on the four tables: `set constraints budget_category_needs_placement immediate`
-- switches all of them. A constraint trigger's WHEN is evaluated at the row event, not deferred, in
-- the role running the statement: a member (directly, or through an invoker RPC) queues the check,
-- `postgres` does not (header, WRITE PATHS). Events (header, THE MEMBER WRITE MATRIX):
-- budget_plans INSERT (I1); budget_category_sides INSERT and UPDATE OF side (I3, the function
-- keeps a counted side, and a change only out of poza_planem) and DELETE (I1); budget_lines INSERT
-- (I2) and DELETE (I3, or I5 for the Drobne line); budget_drobne_members INSERT (I5) and DELETE
-- (I3).
create constraint trigger budget_category_needs_placement
  after insert on public.budget_plans
  deferrable initially deferred
  for each row
  when (current_user = 'authenticated')
  execute function public.check_budget_category_placed();
create constraint trigger budget_category_needs_placement
  after insert or delete on public.budget_lines
  deferrable initially deferred
  for each row
  when (current_user = 'authenticated')
  execute function public.check_budget_category_placed();
create constraint trigger budget_category_needs_placement
  after insert or delete on public.budget_drobne_members
  deferrable initially deferred
  for each row
  when (current_user = 'authenticated')
  execute function public.check_budget_category_placed();
create constraint trigger budget_category_needs_placement
  after insert or update of side or delete on public.budget_category_sides
  deferrable initially deferred
  for each row
  when (current_user = 'authenticated')
  execute function public.check_budget_category_placed();

-- I12, a plan's total stays summable (round 5; header, THE STORED-PLAN INVARIANTS): at commit, for
-- the plan of each amount a member wrote, Σ|amount_minor| + Σ|refund_minor| over its line months
-- plus Σ amount_minor over its items' payments and refunds is at most 9007199254740991 (2^53 - 1),
-- else BU062. Every sum the pure code forms over one plan is bounded by that total. Definer,
-- member only through the WHEN clauses below. A write that does not raise its row's magnitude
-- cannot raise the total and returns at once (a zero line-month never queues: WHEN). Lock: a
-- transaction-scoped advisory lock on the plan ('budget_plan_total:' || plan id), then the sum —
-- two members raising one plan's amounts at once queue there, and the later check (a new
-- statement, a new snapshot) counts the earlier commit. Not the plan row: B2's approval holds it
-- FOR NO KEY UPDATE while it copies the baseline, and a member's edit must not wait for an
-- approval (tests/budget-b2/races.test.ts, AC4). A caller taking the same advisory lock itself
-- can only make its own or another member's commit wait, never skip this check.
-- Per row, not once per plan: a constraint trigger is row-level, and a transaction-local "already
-- checked" marker is something a caller could set itself (known trap 1). Measured on the local
-- stack (round 5): a member rewriting a whole plan of 80 lines (960 months) and 360 payments queues
-- 1320 checks, and the COMMIT took 355 ms against 1.8 ms for the same writes as postgres; one
-- line's save queues at most twelve.
create function public.check_budget_plan_total()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_plan uuid;
  v_total numeric;
begin
  if tg_op = 'UPDATE' then
    if tg_table_name = 'budget_line_months' then
      if new.line_id = old.line_id
         and abs(new.amount_minor) + abs(new.refund_minor) <= abs(old.amount_minor) + abs(old.refund_minor) then
        return null;
      end if;
    elsif new.item_id = old.item_id and new.amount_minor <= old.amount_minor then
      return null;
    end if;
  end if;

  if tg_table_name = 'budget_line_months' then
    select l.plan_id into v_plan from public.budget_lines as l where l.id = new.line_id;
  else
    select i.plan_id into v_plan from public.budget_items as i where i.id = new.item_id;
  end if;
  -- The line or item is gone again by commit: nothing of it is counted.
  if v_plan is null then
    return null;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('budget_plan_total:' || v_plan::text, 0));

  select coalesce((select sum(abs(m.amount_minor) + abs(m.refund_minor))
                     from public.budget_line_months as m
                     join public.budget_lines as l on l.id = m.line_id
                    where l.plan_id = v_plan), 0)
       + coalesce((select sum(pay.amount_minor)
                     from public.budget_item_payments as pay
                     join public.budget_items as i on i.id = pay.item_id
                    where i.plan_id = v_plan), 0)
       + coalesce((select sum(r.amount_minor)
                     from public.budget_item_refunds as r
                     join public.budget_items as i on i.id = r.item_id
                    where i.plan_id = v_plan), 0)
    into v_total;
  if v_total > 9007199254740991 then
    raise exception 'BU062: a plan''s amounts must add up to at most 9007199254740991 grosze'
      using errcode = 'BU062';
  end if;
  return null;
end;
$$;

revoke all on function public.check_budget_plan_total() from public, anon, authenticated, service_role;

-- Same constraint name, so `set constraints budget_category_needs_placement immediate` switches
-- these too. item_id, line_id and month are pinned for a member (B1), so only the amounts matter.
create constraint trigger budget_category_needs_placement
  after insert or update of amount_minor, refund_minor on public.budget_line_months
  deferrable initially deferred
  for each row
  when (current_user = 'authenticated' and (new.amount_minor <> 0 or new.refund_minor <> 0))
  execute function public.check_budget_plan_total();
create constraint trigger budget_category_needs_placement
  after insert or update of amount_minor on public.budget_item_payments
  deferrable initially deferred
  for each row
  when (current_user = 'authenticated')
  execute function public.check_budget_plan_total();
create constraint trigger budget_category_needs_placement
  after insert or update of amount_minor on public.budget_item_refunds
  deferrable initially deferred
  for each row
  when (current_user = 'authenticated')
  execute function public.check_budget_plan_total();

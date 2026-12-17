/**
 * "New to this member" (step 1.2 of .ai/specs/2026-09-29-job2-stay-current.md, §6.2; AC1, AC3,
 * AC5): the rule that decides which transactions Home highlights for one member, and how that
 * member's seen state moves when they open the app.
 *
 * The rule, in the spec's words (§6.2): a transaction is new to member U iff
 *   - `inserted_at > baseline(U)`, and
 *   - no `transaction_cleared` row exists for (U, the transaction), and
 *   - it is not a cash entry with `created_by = U`.
 * Nothing else. In particular nothing in this file reads the other member: the only member data
 * is the caller's own `member_seen` row and the caller's own cleared ids, so what one member
 * sees cannot depend on the other (AC1, AC2).
 *
 * This is the canonical rule and there is no SQL copy (§6.2): the route handler fetches the
 * candidates (`inserted_at > baseline`, plus the caller's cleared ids) and applies
 * `newToMember` to them. The N of AC8 is the length of what it returns, cut to the rows dated
 * before yesterday by the caller (Home, step 1.3); no second counting rule exists.
 *
 * Seen state moves only in the database: `open_app()` (step 1.1, §6.2) is its one writer, and this
 * file has no TypeScript copy of that transition (AGENTS.md: a rule over stored rows lives in the
 * database). AC3 is verified against `open_app()` at step 1.1.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 */

import { compareInstants } from "./instant.ts";

/** `transactions.origin` (job 1 §6.1): `manual` is a cash entry, `bank` everything the sync wrote,
 * `upload` a row of an uploaded Sosna file (sosna spec §6). Only `manual` is special: an uploaded
 * row is "new" by the same inserted-after-baseline rule as a bank row (AC20). */
export type TransactionOrigin = "bank" | "manual" | "upload";

/** A member's stored row in `member_seen` (§6.2). Both are timestamps as the database returns
 * them. */
export interface SeenState {
  /** When the member last opened the app. */
  seenAt: string;
  /** Anything inserted after this is new to the member; it trails `seenAt`. */
  baseline: string;
}

/** The member the rule is asked about. */
export interface SeenMember {
  /** `auth.uid()` of the member: compared with `created_by` of a cash entry (AC5). */
  userId: string;
  /** Their `member_seen` row, or `null` when they have none: a member added later, before their
   * first opening (AC6). */
  state: SeenState | null;
}

/** What the rule reads of a transaction. */
export interface SeenCandidate {
  id: string;
  /** `transactions.inserted_at` (§6.1), as the database returns it. */
  insertedAt: string;
  /** `transactions.origin` (job 1 §6.1). */
  origin: TransactionOrigin;
  /** `transactions.created_by` (job 1 §6.1): the member who entered a cash row, `null` on a bank
   * row. */
  createdBy: string | null;
}

/**
 * Whether `row` is new to `member` (§6.2).
 *
 * `clearedIds` are the transaction ids for which the member has a `transaction_cleared` row.
 *
 * A member with no seen state sees nothing as new (AC6). Through the route this case is already
 * handled by `open_app()` seeding `baseline = now()` on the first opening; answering "nothing"
 * here as well means a caller that has not yet opened the app can never highlight a row.
 *
 * A cash entry is not new to the member who created it, and is to the other one, subject to the
 * same baseline and cleared tests as any row (AC5). A cash row whose `created_by` is `null` is
 * nobody's own and is therefore new to everyone it is otherwise new to; job 1 §6.1 defaults
 * `created_by` to the caller, so that is a row written outside the app.
 */
export function isNewToMember(
  row: SeenCandidate,
  member: SeenMember,
  clearedIds: ReadonlySet<string>,
): boolean {
  if (member.state === null) return false;
  if (compareInstants(row.insertedAt, member.state.baseline) <= 0) return false;
  if (clearedIds.has(row.id)) return false;
  if (row.origin === "manual" && row.createdBy === member.userId) return false;
  return true;
}

/** The rows of `rows` that are new to `member`, in the order given. */
export function newToMember<T extends SeenCandidate>(
  rows: readonly T[],
  member: SeenMember,
  clearedIds: Iterable<string>,
): T[] {
  const cleared: ReadonlySet<string> = new Set(clearedIds);
  return rows.filter((row) => isNewToMember(row, member, cleared));
}

/**
 * The pure own-transfer pairing rule of
 * .ai/specs/2026-10-03-sosna-upload-and-own-transfer-pairs.md §4.5
 * (AC21-AC25; S7, S8, S12). Dependency-free, no I/O, no clock: the caller
 * reads rows, calls this, and writes whatever it returns. Unlike
 * `_shared/holds/match.ts` it does NOT trust the caller to scope candidates
 * (holds look back 3 days; pairs look at every unpaired candidate) — it drops
 * non-candidates itself, so the caller may pass all rows.
 *
 * Candidates (§4.5, AC25 as amended 2026-10-24, AC43): status `BOOK`, or a
 * card hold that is still pending (`HOLD` with `holdState` `pending`, #141);
 * resolved on or after 2026-01-01, not already paired, not broken by a
 * member. An expired or paired hold, and a `HOLD` whose hold state the
 * caller did not give, is never a candidate. Nor is a row whose category
 * counts in no total (`categoryOutsideTotals`, `categories.counts_in_totals =
 * false`, #145 W6: „Wypłata gotówki”): it is never a side of a pair, so never
 * evidence for one either.
 *
 * Fit of a would-be pair (a, b): different accounts; same amount and
 * currency; opposite directions; |resolvedDate a - resolvedDate b| <=
 * windowDays; each side's counterparty number, if it has one, is the other
 * side's account's own number (§4.5: "a counterparty number restricts its
 * row to the one account it names" - a number naming a third account, or no
 * household account at all, restricts the row away from this pair); and
 * evidence:
 *   - number evidence: a's counterparty number is b's account's own number,
 *     or the reverse; or
 *   - category evidence: at least one side has an own-transfer category, no
 *     side carries a counterparty number naming any account other than the
 *     opposite side's, and, when neither side carries a counterparty number
 *     at all, both sides have an own-transfer category (S12).
 * Amount, direction and date alone never pair (AC22).
 *
 * A unique named fit (AC24a, #164, /pm-cpo 2026-10-25), applied BEFORE the
 * ambiguity rule below. A fit y of a candidate x is NAMED when y's
 * counterparty number is x's account's own number. Precondition (AC24a's
 * WHEN): x fits SEVERAL candidates, two or more. A candidate with a single
 * fit makes no claim and vetoes nothing; it goes through AC21-AC24 as
 * before. A candidate with several fits CLAIMS y when y is its only named
 * fit; a claim is VALID when no other candidate claims the same y. Every valid claim pairs x and y (evidence `number`, the fit's own)
 * and removes both from the graph; mutual valid claims (x claims y, y claims
 * x) are one pair. Two or more named fits, or two claimants of one y, pair
 * nothing here. A row in two different valid claims (x claims y while y
 * claims some z != x, possible only through differing windows) pairs nothing
 * here either, nor does any other claim touching such a row: those rows
 * stay for the ambiguity rule. No same-day condition; the window holds.
 * Everything AC24a does not pair goes through AC21-AC24 unchanged, on the
 * graph without the rows it paired.
 *
 * Ambiguity rule (AC24, S8). Fits form a graph on candidate rows. Each
 * connected component is examined alone:
 *   - let D be its debit rows and C its credit rows (every edge joins a
 *     debit to a credit);
 *   - if |D| = |C| = k AND every debit fits every credit (k*k edges: a
 *     complete k-by-k block), it is paired: both sides sorted by
 *     (resolvedDate, id), the i-th debit with the i-th credit;
 *   - otherwise (counts differ, or not a clean block, e.g. a chain a-b-c)
 *     NOTHING in the component is paired.
 * k = 1 is AC21 itself ("no other candidate fits either side"): a lone fit
 * is a component with one debit and one credit. A candidate that fits a
 * different counterpart than its partner joins the component and makes it
 * not a clean block unless the whole block is mutual - that is the
 * "k on one side and k on the other fit each other" of AC24, and the
 * "counts differ -> none" branch is every other shape. Output is sorted by
 * (debitId, creditId) and independent of input order.
 */
import type { Direction } from "../money.ts";
import { normaliseNumber, sameNumber } from "./number.ts";

export { normaliseNumber, sameNumber } from "./number.ts";

/** §4.5: rows resolved before this day are never candidates. */
export const PAIRING_EARLIEST_DAY = "2026-01-01";

const DAY_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

function dayNumber(day: string): number {
  const match = DAY_PATTERN.exec(day);
  if (!match) throw new Error(`pairs/match: not a date: ${day}`);
  const [, year, month, date] = match;
  return Date.UTC(Number(year), Number(month) - 1, Number(date)) / 86_400_000;
}

export interface PairCandidate {
  id: string;
  accountId: string;
  /** `transactions.status`; `BOOK`, or `HOLD` with `holdState` `pending`, is a candidate. */
  status: string;
  /** `transactions.hold_state` (#141): only a `pending` hold is a candidate. Absent or null for a
   * booked row; a `HOLD` without it is not a candidate. */
  holdState?: string | null;
  direction: Direction;
  /** Unsigned minor units. */
  amountMinor: number;
  currency: string;
  /** The row's resolved date, `YYYY-MM-DD`. */
  resolvedDate: string;
  categoryId: string | null;
  /** Normalised counterparty account number, or null. */
  counterpartyNumber: string | null;
  /** Already in a pair. */
  paired: boolean;
  /** A member unpaired it; never paired automatically again. */
  brokenByMember: boolean;
  /** The row's category has `categories.counts_in_totals = false` (#145 W6, W7): never a pairing
   * candidate, never pair evidence, never a gap. Absent or `false` when the row has no category or
   * its category counts; optional, as `holdState` is, so a caller that predates the flag still
   * builds a candidate. Every reader sets it (`run.ts` `toCandidates`). */
  categoryOutsideTotals?: boolean;
}

export interface HouseholdAccount {
  id: string;
  /** Normalised own number, or null (never named by evidence). */
  ownNumber: string | null;
}

export type PairEvidenceKind = "number" | "category";

export interface PlannedPair {
  debitId: string;
  creditId: string;
  evidence: PairEvidenceKind;
}

export interface PlanOwnTransferPairsInput {
  candidates: PairCandidate[];
  accounts: HouseholdAccount[];
  ownTransferCategoryIds: ReadonlySet<string>;
  windowDays: number;
}

/**
 * The status half of the candidate rule (§4.5 amended, AC43): a booked row, or a card hold that is
 * still pending — the visibility rule (`status = 'BOOK' or hold_state = 'pending'`). The database's
 * `own_transfer_pair_problem` asks the same question; THE TWO MUST CHANGE TOGETHER.
 */
export function isPairableStatus(row: Pick<PairCandidate, "status" | "holdState">): boolean {
  return row.status === "BOOK" || (row.status === "HOLD" && row.holdState === "pending");
}

/**
 * #145 W6: a row whose category counts in no total is never a side of a pair, by any evidence and
 * by either path. The database's `own_transfer_pair_problem` asks the same question; THE TWO MUST
 * CHANGE TOGETHER.
 */
export function isOutsideTotalsCategory(row: Pick<PairCandidate, "categoryOutsideTotals">): boolean {
  return row.categoryOutsideTotals === true;
}

function isCandidate(row: PairCandidate): boolean {
  return (
    isPairableStatus(row) &&
    !isOutsideTotalsCategory(row) &&
    !row.paired &&
    !row.brokenByMember &&
    dayNumber(row.resolvedDate) >= dayNumber(PAIRING_EARLIEST_DAY)
  );
}

function byDateThenId(a: PairCandidate, b: PairCandidate): number {
  const d = dayNumber(a.resolvedDate) - dayNumber(b.resolvedDate);
  if (d !== 0) return d;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function planOwnTransferPairs(input: PlanOwnTransferPairsInput): PlannedPair[] {
  const { accounts, ownTransferCategoryIds, windowDays } = input;
  if (!Number.isInteger(windowDays) || windowDays < 0) {
    throw new Error("pairs/match: windowDays must be a non-negative integer");
  }

  const ownNumberOf = new Map<string, string | null>();
  for (const account of accounts) ownNumberOf.set(account.id, account.ownNumber);

  interface Node {
    row: PairCandidate;
    day: number;
    edges: Map<Node, PairEvidenceKind>;
  }
  // Sorted by (date, id): ascending order of `nodes` is date order.
  const nodes: Node[] = input.candidates
    .filter(isCandidate)
    .sort(byDateThenId)
    .map((row) => ({ row, day: dayNumber(row.resolvedDate), edges: new Map() }));
  const order = new Map<Node, number>(nodes.map((node, idx) => [node, idx]));
  const hasCategory = (r: PairCandidate) =>
    r.categoryId !== null && ownTransferCategoryIds.has(r.categoryId);
  const cpOf = (r: PairCandidate): string | null =>
    r.counterpartyNumber !== null && normaliseNumber(r.counterpartyNumber).length > 0
      ? r.counterpartyNumber
      : null;

  /** The evidence of a fitting pair, or null when the pair does not fit. */
  function fit(x: Node, y: Node): PairEvidenceKind | null {
    const a = x.row;
    const b = y.row;
    if (a.accountId === b.accountId) return null;
    if (a.direction === b.direction) return null;
    if (a.amountMinor !== b.amountMinor || a.currency !== b.currency) return null;
    if (Math.abs(x.day - y.day) > windowDays) return null;

    const aCp = cpOf(a);
    const bCp = cpOf(b);
    const aNamesB = sameNumber(aCp, ownNumberOf.get(b.accountId) ?? null);
    const bNamesA = sameNumber(bCp, ownNumberOf.get(a.accountId) ?? null);
    // A counterparty number restricts its row to the one account it names.
    if (aCp !== null && !aNamesB) return null;
    if (bCp !== null && !bNamesA) return null;

    if (aNamesB || bNamesA) return "number";
    // No number on either side (any number present would have named the
    // opposite account above, or excluded the pair): S12 needs both.
    if (aCp === null && bCp === null && hasCategory(a) && hasCategory(b)) return "category";
    return null;
  }

  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const x = nodes[i] as Node;
      const y = nodes[j] as Node;
      const kind = fit(x, y);
      if (kind !== null) {
        x.edges.set(y, kind);
        y.edges.set(x, kind);
      }
    }
  }

  const planned: PlannedPair[] = [];
  const pushPair = (x: Node, y: Node) => {
    const [d, c] = x.row.direction === "DBIT" ? [x, y] : [y, x];
    planned.push({
      debitId: d.row.id,
      creditId: c.row.id,
      evidence: d.edges.get(c) as PairEvidenceKind,
    });
  };

  // AC24a: a unique named fit pairs before the ambiguity rule (see the header).
  const claimOf = new Map<Node, Node>();
  for (const x of nodes) {
    // AC24a's WHEN: only a candidate that fits SEVERAL candidates claims. A single-fit candidate
    // makes no claim, vetoes nothing, and goes through AC21-AC24 as before (#164 round 2).
    if (x.edges.size < 2) continue;
    const own = ownNumberOf.get(x.row.accountId) ?? null;
    const named = [...x.edges.keys()].filter((y) => sameNumber(cpOf(y.row), own));
    if (named.length === 1) claimOf.set(x, named[0] as Node);
  }
  const claimants = new Map<Node, number>();
  for (const y of claimOf.values()) claimants.set(y, (claimants.get(y) ?? 0) + 1);
  // Valid claims as unordered pairs, keyed by the earlier node first; a mutual claim is one entry.
  const claimed = new Map<string, [Node, Node]>();
  for (const [x, y] of claimOf) {
    if (claimants.get(y) !== 1) continue;
    const [first, second] = (order.get(x) as number) < (order.get(y) as number) ? [x, y] : [y, x];
    claimed.set(`${order.get(first)}:${order.get(second)}`, [first, second]);
  }
  const pairsOf = new Map<Node, number>();
  for (const [x, y] of claimed.values()) {
    pairsOf.set(x, (pairsOf.get(x) ?? 0) + 1);
    pairsOf.set(y, (pairsOf.get(y) ?? 0) + 1);
  }
  const removed = new Set<Node>();
  for (const [x, y] of claimed.values()) {
    if (pairsOf.get(x) !== 1 || pairsOf.get(y) !== 1) continue;
    pushPair(x, y);
    removed.add(x);
    removed.add(y);
  }

  const seen = new Set<Node>(removed);
  for (const start of nodes) {
    if (seen.has(start)) continue;
    if (![...start.edges.keys()].some((next) => !removed.has(next))) continue;
    const component: Node[] = [];
    const stack = [start];
    seen.add(start);
    while (stack.length > 0) {
      const at = stack.pop() as Node;
      component.push(at);
      for (const next of at.edges.keys()) {
        if (!seen.has(next)) {
          seen.add(next);
          stack.push(next);
        }
      }
    }
    component.sort((x, y) => (order.get(x) as number) - (order.get(y) as number));
    const debits = component.filter((x) => x.row.direction === "DBIT");
    const credits = component.filter((x) => x.row.direction === "CRDT");
    if (debits.length !== credits.length) continue;
    if (!debits.every((d) => credits.every((c) => d.edges.has(c)))) continue;
    debits.forEach((d, idx) => pushPair(d, credits[idx] as Node));
  }

  return planned.sort((x, y) =>
    x.debitId !== y.debitId
      ? x.debitId < y.debitId
        ? -1
        : 1
      : x.creditId < y.creditId
        ? -1
        : x.creditId > y.creditId
          ? 1
          : 0,
  );
}

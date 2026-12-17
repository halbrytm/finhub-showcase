/**
 * "Rozróżniaj po tytule" on a Sprzedawcy row (step 2.2 of
 * .ai/specs/2026-09-29-job4-teach-the-app.md; AC12, AC13, §8, S4) — the
 * rules only: what turning the manual mixed flag on or off writes, and which
 * transfer seeds the title pair when it is turned on.
 *
 * §7: "`set_mixed(true)` gets its seed title pair from the route handler,
 * per job 1 §6.7 'Where it runs'." The handler reads the merchant's pairs,
 * its `merchant_settings` row and its transfers, calls `planSetMixed`, and
 * hands the writes to the `set_mixed` RPC (step 2.1). Dependency-free with no
 * I/O, per AGENTS.md's "Domain logic goes in supabase/functions/_shared/": no
 * database call, no clock, no user.
 *
 * The title key is `deriveTitleKey` (../normalise/transaction.ts), the one
 * definition the lookup, the memory rules and the seeding command share
 * (S5). The pair, settings and write shapes are job 1's (./memory.ts), not
 * copies.
 *
 * What this module does NOT do, on purpose:
 *   - enforce anything. `origin = 'user'` and `updated_by` on a pair are job
 *     1's trigger (AC48); here a pair write only says `origin: "user"`.
 *   - decide whether the row offers the toggle ("for Przelewy merchants",
 *     §4.2) — that is the screen's.
 *   - touch `always_ask`. AC12 and AC13 speak only of the mixed flag.
 */
import { deriveTitleKey } from "../normalise/transaction.ts";
import type { MerchantSource } from "../normalise/transaction.ts";
import type { PairWrite, StoredPair, StoredSettings } from "./memory.ts";

/** A transaction, as far as choosing the seed reads it. */
export interface SeedCandidate {
  /** `transactions.id`; the last tie-break of "latest". */
  id: string;
  /** `transactions.merchant_key`. */
  merchantKey: string | null;
  /** `transactions.merchant_source` (AC63): only `counterparty` is a
   * transfer. */
  merchantSource: MerchantSource | null;
  /** `transactions.category_id`; `null` for an uncategorised row. */
  categoryId: string | null;
  /** `transactions.description_raw`, the input of the title key. */
  descriptionRaw: string | null;
  /** `transactions.transaction_date_resolved`, `YYYY-MM-DD`. */
  resolvedDate: string;
}

/**
 * AC12's seed: the title key of the latest transfer at `merchantKey` that
 * carries `categoryId` and whose description yields a title key, or `null`
 * when there is none.
 *
 * "as job 1 AC49 does": the same choice the job 1 route handler makes for
 * AC49's candidate (src/lib/transakcje/pick.ts, `readOtherTransferDescription`)
 * — a transfer (`merchant_source = 'counterparty'`) at the merchant carrying
 * the category, latest by `transaction_date_resolved` then `id`, both
 * descending (ISO dates and lower-case UUIDs order as text); a newer transfer
 * whose description yields no title key is skipped, not a reason to give up
 * (AC49, "when one exists with a title key"). AC49's "other" has no
 * counterpart here: nothing is being picked for.
 */
export function chooseSeedTitleKey(
  transactions: readonly SeedCandidate[],
  merchantKey: string,
  categoryId: string,
): string | null {
  let latest: { transaction: SeedCandidate; titleKey: string } | null = null;
  for (const transaction of transactions) {
    if (transaction.merchantKey !== merchantKey) continue;
    if (transaction.merchantSource !== "counterparty") continue;
    if (transaction.categoryId !== categoryId) continue;
    const titleKey = deriveTitleKey(transaction.descriptionRaw);
    if (titleKey === null) continue;
    if (latest === null || isLater(transaction, latest.transaction)) latest = { transaction, titleKey };
  }
  return latest === null ? null : latest.titleKey;
}

function isLater(a: SeedCandidate, b: SeedCandidate): boolean {
  if (a.resolvedDate !== b.resolvedDate) return a.resolvedDate > b.resolvedDate;
  return a.id > b.id;
}

export interface SetMixedInput {
  merchantKey: string;
  /** The toggle's new state: `true` is AC12, `false` is AC13. */
  on: boolean;
  /** Every stored pair of this merchant key, the plain one and the
   * title-keyed ones. */
  pairs: readonly StoredPair[];
  /** The merchant's `merchant_settings` row, `null` when it has none. */
  settings: StoredSettings | null;
  /** The transactions the seed is chosen from (`chooseSeedTitleKey`); rows
   * of other merchants are ignored. Only read when AC12 seeds. */
  transactions: readonly SeedCandidate[];
}

/** Upsert the merchant's settings row's mixed flag with `mixed_source =
 * 'user'`. Touches no other column — in particular not `always_ask`.
 * `isMixed: false` with `mixedSource: "user"` is the durable "no" of AC13
 * and §6 (`isMixedTurnedOffByUser` in ./memory.ts). */
export interface UserMixedWrite {
  merchantKey: string;
  isMixed: boolean;
  mixedSource: "user";
}

export interface SetMixedPlan {
  /** `null` when nothing changes (see `planSetMixed`). */
  settings: UserMixedWrite | null;
  /** AC12's seed title pair, or `null` when there is none to write. */
  seed: PairWrite | null;
}

/**
 * Decides what turning "Rozróżniaj po tytule" on or off writes.
 *
 *   - Off (AC13): the merchant stops being mixed whatever set it, and the
 *     "no" is recorded as `is_mixed = false, mixed_source = 'user'`, so
 *     neither job 1's AC24 nor the seeding command turns it back on. Title
 *     pairs stay: no pair is written or deleted.
 *   - On (AC12), at a merchant that is not mixed — including one whose
 *     mixing a member turned off before ("Only the member can" turn it back
 *     on): the merchant becomes mixed with source `user`. With a plain pair,
 *     a title pair for the plain pair's category is written under the title
 *     key `chooseSeedTitleKey` returns, so the next sync keeps categorising
 *     that title (S4); the plain pair is left unchanged. No plain pair, or no
 *     transfer to seed from: mixed, no seed (§8).
 *   - On at a merchant already mixed: nothing is written. AC12 is "turns
 *     on"; a merchant already mixed (by import, automatically or by a
 *     member) has nothing to turn on, and re-seeding there could overwrite a
 *     title pair a member chose. A reading of silent text — see the step
 *     report.
 *
 * The seed never overwrites: if a title pair is already stored under the seed's
 * key (left from an earlier mixed period, AC13, or taught by a member), it
 * stays as it is and no seed is written. /pm-cpo's call on #180 T7 (2026-10-30,
 * `.ai/specs/product-log.md`): a member's own title pair outranks a seed
 * derived from the plain pair. This departs from AC12's "as job 1 AC49 does"
 * for this one case; `planPick`'s AC49 write is unchanged. With no title pair
 * under that key the seed is written as before.
 */
export function planSetMixed(input: SetMixedInput): SetMixedPlan {
  const { merchantKey } = input;

  if (!input.on) {
    return { settings: { merchantKey, isMixed: false, mixedSource: "user" }, seed: null };
  }

  if (input.settings?.isMixed === true) return { settings: null, seed: null };

  const settings: UserMixedWrite = { merchantKey, isMixed: true, mixedSource: "user" };
  const plain = input.pairs.find((pair) => pair.merchantKey === merchantKey && pair.titleKey === null);
  if (plain === undefined) return { settings, seed: null };

  const titleKey = chooseSeedTitleKey(input.transactions, merchantKey, plain.categoryId);
  if (titleKey === null) return { settings, seed: null };

  const taken = input.pairs.some((pair) => pair.merchantKey === merchantKey && pair.titleKey === titleKey);
  if (taken) return { settings, seed: null };

  return { settings, seed: { merchantKey, titleKey, categoryId: plain.categoryId, origin: "user" } };
}

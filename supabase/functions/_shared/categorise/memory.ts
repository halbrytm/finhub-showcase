/**
 * What remembering writes (step 2.3 of
 * .ai/specs/2026-09-29-job1-close-the-month.md, §6.7 — AC19, AC20, AC21,
 * AC22, AC23, AC24, AC47, AC49) — the rules only.
 *
 * Given the transaction(s) a member picked a category for, whether the
 * "Zapamiętaj sprzedawcę" toggle is on, and what the database already holds
 * about each merchant, decide which writes make up the pick and what a
 * later "Cofnij" restores. Dependency-free with no I/O, per AGENTS.md's
 * "Domain logic goes in supabase/functions/_shared/": no fetch, no database
 * call, no clock. A route handler (step 2.4) reads the state, calls
 * `planPick`, and hands `plan.writes` to one RPC that applies them in one
 * transaction (AC25); Cofnij sends the prior state back (`plan.prior`).
 *
 * The key derivation is not repeated here: a title key is
 * `deriveTitleKey` (../normalise/transaction.ts), the one definition the
 * lookup (./lookup.ts) and the seeding command share.
 *
 * What this module does NOT do, on purpose:
 *   - enforce anything. A rule whose violation must be impossible lives in
 *     the database (AGENTS.md). AC48 (origin `user`, `updated_by` = the
 *     signed-in user, whatever the client sends) is a trigger; here every
 *     pair write only *says* `origin: "user"`.
 *   - read the clock, the user, or the database. `otherTransferDescription`
 *     (AC49) is the one thing the handler must go and find.
 *   - decide which toggle state the drawer starts in, or whether it is shown
 *     (§4.4). It is handed the member's final choice as `remember`.
 *   - the bulk "Oznacz jako przelew własny" action (AC28, step 2.5): it
 *     writes no pair and sets no flag, so it needs no rule from here.
 */
import { deriveTitleKey } from "../normalise/transaction.ts";
import type { MerchantSource } from "../normalise/transaction.ts";
import type { MerchantPairRow, MerchantSettingsRow } from "./lookup.ts";

/** `transactions.category_source` (the check constraint of migration
 * 20261004160000_own_transfer_pairs.sql, and the allow-list of `undo_pick`
 * since 20261029130000). `merchant` and `import` are set by the sync and the
 * import, `pair` by the own-transfer carry, never by a pick: a pick only reads
 * them as the prior state it may be asked to restore. */
export type CategorySource = "merchant" | "import" | "manual" | "pair";

/** `merchant_categories.origin`. */
export type PairOrigin = "import" | "user";

/** `merchant_settings.mixed_source`. */
export type MixedSource = "import" | "automatic" | "user";

/** One stored `merchant_categories` row, as far as the rules read it. A
 * `titleKey` of `null` is the merchant's plain pair. */
export interface StoredPair extends MerchantPairRow {
  origin: PairOrigin;
}

/** One stored `merchant_settings` row, as far as the rules read it.
 * `mixedSource` is `null` exactly when the merchant is not mixed — except
 * for the state AC24 describes as "a member has turned mixed off"
 * (`isMixed: false`, `mixedSource: "user"`), see `isMixedTurnedOffByUser`. */
export interface StoredSettings extends MerchantSettingsRow {
  mixedSource: MixedSource | null;
}

/** The transaction a category is picked for. */
export interface PickedTransaction {
  id: string;
  /** `transactions.origin` (§6.1): a cash entry is `manual`; `upload` (a Sosna file row) behaves
   * as `bank` here: only a cash entry is never remembered. */
  origin: "bank" | "manual" | "upload";
  /** `transactions.merchant_key`; `null` when the transaction has none. */
  merchantKey: string | null;
  /** `transactions.merchant_source` (AC63): `counterparty` is a transfer,
   * `description` a card payment. `null` is handled as a card payment
   * (§6.7, first two rows: "card payment, or `merchant_source` null"). */
  merchantSource: MerchantSource | null;
  /** `transactions.description_raw`, the input of the title key (AC63). */
  descriptionRaw: string | null;
  /** The row's category before the pick, for undo (AC26). */
  currentCategoryId: string | null;
  currentCategorySource: CategorySource | null;
  /**
   * `false` when the member could not have chosen to remember for this row: the single drawer hides
   * its toggle for it (§4.4, `drawerToggle`), so "remember" for this row is off whatever the one
   * toggle of a bulk pick says (step 2.5). Absent means the row follows `PickInput.remember`. It
   * can only switch remembering off: it never turns it on, and everything else §6.7 says about
   * the row — the category write, AC24 marking the merchant mixed — is unchanged.
   */
  remember?: boolean;
}

/** What the route handler read about one merchant key. A merchant key the
 * handler read nothing for may be omitted from `PickInput.merchants`: that
 * is a new merchant — no pair, no settings row, no AC49 candidate. */
export interface MerchantMemory {
  merchantKey: string;
  /** Every stored pair of this merchant key, the plain one and the
   * title-keyed ones. */
  pairs: readonly StoredPair[];
  /** The merchant's `merchant_settings` row, `null` when it has none. */
  settings: StoredSettings | null;
  /**
   * AC49's candidate: the `description_raw` of the most recent OTHER
   * transfer at this merchant that carries the plain pair's category —
   * "other" meaning not one of the transactions being picked for. `null`
   * when the handler found no such transfer, or found one with no
   * description. The rules derive the title key from it with
   * `deriveTitleKey`; a candidate that yields no key is skipped (§6.7).
   * Only read when the merchant is about to be marked mixed.
   */
  otherTransferDescription: string | null;
}

export interface PickInput {
  /** The category picked. One category for every transaction: a single
   * pick has one transaction, a bulk pick (AC24 names it) has N. */
  categoryId: string;
  /** The "Zapamiętaj" toggle. Ignored where §6.7 and AC23 say nothing may
   * be remembered. */
  remember: boolean;
  /** Applied row by row, in this order: a later row sees the merchant
   * state an earlier row left (§6.7, "Bulk picks apply the table row by
   * row"). A repeated id is applied once. */
  transactions: readonly PickedTransaction[];
  merchants: readonly MerchantMemory[];
}

/** Set a transaction's category, recording the source as `manual` (AC18). */
export interface TransactionWrite {
  transactionId: string;
  categoryId: string;
  categorySource: "manual";
}

/** Upsert the pair `(merchantKey, titleKey)` → `categoryId`, replacing what
 * is stored under that key. `titleKey: null` is the plain pair. The origin
 * is always `user` (AC48); `updated_by` is the database's to set. */
export interface PairWrite {
  merchantKey: string;
  titleKey: string | null;
  categoryId: string;
  origin: "user";
}

/** A pair write of a pick, with the transactions it was derived from (split spec §6a.1–2).
 *
 * `sourceIds` are the picked transactions whose rows changed this merchant's running state in
 * `planPick` — wrote one of its pairs or marked it mixed. A later row's decision reads that state,
 * so any of them may have shaped this write; a superset is safe. `pick_category` drops the write
 * when any of its sources is a split transaction by the time the rows are locked. */
export interface PlannedPairWrite extends PairWrite {
  sourceIds: string[];
}

/** Upsert the merchant's settings row with `is_mixed = true` and
 * `mixed_source = 'automatic'` (AC24). Touches no other column — in
 * particular not `always_ask`. `sourceIds` as in `PlannedPairWrite`. */
export interface MixedWrite {
  merchantKey: string;
  isMixed: true;
  mixedSource: "automatic";
  sourceIds: string[];
}

export interface PickWrites {
  transactions: TransactionWrite[];
  pairs: PlannedPairWrite[];
  mixed: MixedWrite[];
}

/** A transaction's category and source before the pick. Both `null` for a
 * row that was uncategorised. */
export interface PriorTransaction {
  transactionId: string;
  categoryId: string | null;
  categorySource: CategorySource | null;
}

/** A pair's value before the pick; `pair: null` means it did not exist, so
 * restoring it is deleting it. `origin` is carried because the row has one;
 * whether the database lets a restore put `import` back is step 2.4's. */
export interface PriorPair {
  merchantKey: string;
  titleKey: string | null;
  pair: { categoryId: string; origin: PairOrigin } | null;
}

/** A merchant's mixed flag before the pick; `settings: null` means the
 * merchant had no settings row, so restoring it is deleting the row. */
export interface PriorSettings {
  merchantKey: string;
  settings: { isMixed: boolean; mixedSource: MixedSource | null } | null;
}

/**
 * Everything a pick changed, as it was before it changed (AC26). One entry
 * for each transaction, pair and settings row that `PickWrites` touches —
 * no more, no fewer — recorded the first time the pick touched it, so a
 * bulk pick that writes one key twice restores the value before the first
 * write. Restoring is setting each entry back; nothing else is restored.
 */
export interface PriorState {
  transactions: PriorTransaction[];
  pairs: PriorPair[];
  settings: PriorSettings[];
  /** The own-transfer pairs formed by the pick's own pairing run (never one that existed
   * before it), by pair id. `planPick` never sets it: only the Server Action knows, after
   * `pick_category` has returned and the pairing run has finished (`src/lib/transakcje/pick.ts`).
   * `undo_pick` dissolves each one that is still the pick's, leaving no break mark. */
  formedPairs?: string[];
}

export interface PickPlan {
  writes: PickWrites;
  prior: PriorState;
}

/** AC24's exemption: a member has turned "mixed" off for this merchant
 * (`is_mixed = false`, `mixed_source = 'user'`, job 4). Neither AC24 nor
 * the seeding command may override it. */
export function isMixedTurnedOffByUser(settings: StoredSettings | null): boolean {
  return settings !== null && !settings.isMixed && settings.mixedSource === "user";
}

/** Running state of one merchant while the rows of a pick are applied. */
interface MerchantState {
  pairs: Map<string | null, StoredPair>;
  settings: StoredSettings | null;
  otherTransferDescription: string | null;
}

/**
 * Decides the writes of one pick or bulk pick (§6.7) and the prior state
 * that undoes them.
 *
 * Per transaction, in order:
 *
 *   - Always: the category is set, source `manual` (AC18). Only the
 *     transactions in `input.transactions` are written by the plan (AC21).
 *     The merchant's other uncategorised rows that a remembered pair
 *     categorises (AC21a, amended 2026-10-27) are not planned here: they
 *     are found and written by `pick_category` in the pick's own
 *     transaction (migration 20261027120000_merchant_retro.sql), from the
 *     plan's pair writes for the picked category.
 *   - No merchant key, or a cash entry: no pair and no flag, whatever the
 *     toggle says (AC23).
 *   - Card payment (`merchantSource` `description` or `null`), any merchant
 *     state: toggle on -> the plain pair -> category, replacing (AC19);
 *     off -> nothing. The mixed flag is never touched.
 *   - Transfer (`counterparty`) at a merchant already mixed: toggle on and
 *     a title key -> the title pair for this row, the plain pair left
 *     alone (AC20); otherwise nothing. A title pair is never written with
 *     a null title key.
 *   - Transfer at a merchant that is not mixed:
 *       - no plain pair: toggle on -> the plain pair (AC47); off -> nothing;
 *       - plain pair = the picked category: nothing;
 *       - plain pair differs (AC24): the merchant is marked mixed,
 *         `automatic`, toggle or not, the plain pair left unchanged; and a
 *         title pair for the plain pair's category is stored under the
 *         title key of `otherTransferDescription` if that yields one
 *         (AC49). Toggle on adds the title pair for this row. When the two
 *         title keys are equal only this row's pair is written (§6.7,
 *         "Collision").
 *       - unless the member turned mixed off (`isMixedTurnedOffByUser`):
 *         then AC24 does not fire, and AC49, which is "WHEN AC24 marks a
 *         merchant mixed", writes nothing either. Instead, as for a card
 *         payment: toggle on -> the plain pair -> category, replacing;
 *         off -> nothing (§6.7's two turned-off rows, owner, 2026-10-01).
 *
 * "Zawsze pytaj" (`alwaysAsk`) changes nothing here: the pair is still
 * written if toggled; only the lookup skips it (§8).
 */
export function planPick(input: PickInput): PickPlan {
  const states = new Map<string, MerchantState>();
  for (const memory of input.merchants) {
    const pairs = new Map<string | null, StoredPair>();
    for (const pair of memory.pairs) pairs.set(pair.titleKey, pair);
    states.set(memory.merchantKey, {
      pairs,
      settings: memory.settings,
      otherTransferDescription: memory.otherTransferDescription,
    });
  }

  const transactionWrites: TransactionWrite[] = [];
  const priorTransactions: PriorTransaction[] = [];
  // Keyed by merchant key, then title key, so no separator character can
  // make two different pairs collide (as in ./lookup.ts `indexPairs`).
  const pairWrites = new Map<string, Map<string | null, PairWrite>>();
  const priorPairs: PriorPair[] = [];
  const mixedWrites = new Map<string, MixedWrite>();
  const priorSettings: PriorSettings[] = [];
  const seenTransactions = new Set<string>();
  // Per merchant key, the rows that changed its running state, in plan order: the sources of
  // every write for that merchant (`PlannedPairWrite.sourceIds`).
  const sources = new Map<string, string[]>();
  const touch = (merchantKey: string, transactionId: string): void => {
    const ids = sources.get(merchantKey);
    if (ids === undefined) sources.set(merchantKey, [transactionId]);
    else if (!ids.includes(transactionId)) ids.push(transactionId);
  };

  const stateOf = (merchantKey: string): MerchantState => {
    let state = states.get(merchantKey);
    if (state === undefined) {
      state = { pairs: new Map(), settings: null, otherTransferDescription: null };
      states.set(merchantKey, state);
    }
    return state;
  };

  const writePair = (
    transactionId: string,
    merchantKey: string,
    titleKey: string | null,
    categoryId: string,
  ): void => {
    touch(merchantKey, transactionId);
    const state = stateOf(merchantKey);
    let byTitle = pairWrites.get(merchantKey);
    if (byTitle === undefined) {
      byTitle = new Map();
      pairWrites.set(merchantKey, byTitle);
    }
    if (!byTitle.has(titleKey)) {
      // First touch of this key: the running state is still the stored one.
      const stored = state.pairs.get(titleKey);
      priorPairs.push({
        merchantKey,
        titleKey,
        pair: stored === undefined ? null : { categoryId: stored.categoryId, origin: stored.origin },
      });
    }
    byTitle.set(titleKey, { merchantKey, titleKey, categoryId, origin: "user" });
    state.pairs.set(titleKey, { merchantKey, titleKey, categoryId, origin: "user" });
  };

  const markMixed = (transactionId: string, merchantKey: string): void => {
    touch(merchantKey, transactionId);
    const state = stateOf(merchantKey);
    if (!mixedWrites.has(merchantKey)) {
      priorSettings.push({
        merchantKey,
        settings:
          state.settings === null
            ? null
            : { isMixed: state.settings.isMixed, mixedSource: state.settings.mixedSource },
      });
    }
    mixedWrites.set(merchantKey, { merchantKey, isMixed: true, mixedSource: "automatic", sourceIds: [] });
    state.settings = {
      merchantKey,
      isMixed: true,
      alwaysAsk: state.settings?.alwaysAsk ?? false,
      mixedSource: "automatic",
    };
  };

  for (const transaction of input.transactions) {
    if (seenTransactions.has(transaction.id)) continue;
    seenTransactions.add(transaction.id);

    transactionWrites.push({
      transactionId: transaction.id,
      categoryId: input.categoryId,
      categorySource: "manual",
    });
    priorTransactions.push({
      transactionId: transaction.id,
      categoryId: transaction.currentCategoryId,
      categorySource: transaction.currentCategorySource,
    });

    const remember = input.remember && transaction.remember !== false;
    const merchantKey = transaction.merchantKey;
    // AC23. An empty key identifies nothing, exactly as an empty title key
    // does (`deriveTitleKey`), so it is "no merchant key" too.
    if (transaction.origin === "manual" || merchantKey === null || merchantKey.length === 0) continue;

    if (transaction.merchantSource !== "counterparty") {
      if (remember) writePair(transaction.id, merchantKey, null, input.categoryId);
      continue;
    }

    const state = stateOf(merchantKey);
    const titleKey = deriveTitleKey(transaction.descriptionRaw);

    if (state.settings?.isMixed === true) {
      if (remember && titleKey !== null) writePair(transaction.id, merchantKey, titleKey, input.categoryId);
      continue;
    }

    if (isMixedTurnedOffByUser(state.settings)) {
      // Owner, 2026-10-01: such a merchant behaves as a card payment. These
      // rows take precedence over every "not mixed" row below (§6.7).
      if (remember) writePair(transaction.id, merchantKey, null, input.categoryId);
      continue;
    }
    const plain = state.pairs.get(null);
    if (plain === undefined) {
      if (remember) writePair(transaction.id, merchantKey, null, input.categoryId);
      continue;
    }
    if (plain.categoryId === input.categoryId) continue;

    // AC24: the correction is the evidence that the merchant is mixed.
    const seedTitleKey = deriveTitleKey(state.otherTransferDescription);
    const ownPairWritten = remember && titleKey !== null;
    // Collision: the member's choice wins, so AC49's seed yields to this
    // row's own pair when both would sit under one key.
    const seedCollides = ownPairWritten && seedTitleKey === titleKey;
    if (seedTitleKey !== null && !seedCollides) {
      writePair(transaction.id, merchantKey, seedTitleKey, plain.categoryId);
    }
    if (ownPairWritten) writePair(transaction.id, merchantKey, titleKey, input.categoryId);
    markMixed(transaction.id, merchantKey);
  }

  return {
    writes: {
      transactions: transactionWrites,
      pairs: [...pairWrites.values()].flatMap((byTitle) =>
        [...byTitle.values()].map((write) => ({
          ...write,
          sourceIds: [...(sources.get(write.merchantKey) ?? [])],
        })),
      ),
      mixed: [...mixedWrites.values()].map((write) => ({
        ...write,
        sourceIds: [...(sources.get(write.merchantKey) ?? [])],
      })),
    },
    prior: {
      transactions: priorTransactions,
      pairs: priorPairs,
      settings: priorSettings,
    },
  };
}

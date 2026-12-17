import { createClient } from "@/lib/supabase/server";
import { chunk } from "@shared/categorise/postgrest.ts";
import { chooseOwnTransferCategory } from "@shared/categorise/own-transfer.ts";
import {
  planPick,
  type MerchantMemory,
  type PickWrites,
  type PriorState,
} from "@shared/categorise/memory.ts";
import { runOwnTransferPairing } from "@shared/pairs/run.ts";
import { MAX_BULK_IDS } from "@shared/transactions/bulk-limit.ts";
import { visibleTransactions } from "./visibility";
import { drawerToggle } from "@shared/categorise/toggle.ts";
import type { MerchantOthers } from "@shared/categorise/others.ts";
import { deriveTitleKey } from "@shared/normalise/transaction.ts";
import { toColorGroup } from "@/components/category-drawer/colours";
import {
  canRemember,
  readMerchant,
  readMerchants,
  readTransaction,
  readTransactions,
  type Supabase,
  type TransactionFacts,
} from "./merchant-state";
import {
  SAVE_FAILED,
  UNDO_AFTER_SPLIT,
  type PickOutcome,
  type RowPatch,
  type UndoOutcome,
} from "./outcome";

// A category pick and its undo, as the Server Actions in `transakcje/actions.ts` run them (spec
// §4.4, §6.7, §7). The rules — which pair to write, when the merchant becomes mixed, what undo
// restores — are `planPick` in `_shared/categorise/memory.ts`; the writes are applied by one
// Postgres function per action, `pick_category` and `undo_pick`
// (supabase/migrations/20260930190000_pick_and_undo.sql), each in one transaction. This file reads
// what the rules need, hands over the plan and reports what came back. It decides nothing.
//
// Everything is read and written through the signed-in user's own session: RLS applies, and so
// does every trigger, including the one that forces a pair's origin and author (AC48).
//
// A bulk pick (step 2.5, spec §4.5) is the same plan with more than one transaction, handed to the
// same `pick_category` in one call: one transaction for the whole set (AC25) and one prior state
// for one Cofnij (AC26). "Oznacz jako przelew własny" is a plan with no pair and no mixed write.
// Neither needed a new function.
//
// A split transaction (spec 2026-10-08-split-transaction.md, AC26, AC29) is never re-categorised by
// a pick: its category is written only by `save_split`. The rows that are split when the pick is
// read are left out here, before `planPick`, so a split row never shapes the plan's merchant state;
// `pick_category` drops, again, any row split between that read and its lock, with the pair and
// mixed writes derived from it (`sourceIds`). Both count into `PickOutcome.skipped`.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const failed = (): { ok: false; error: string } => ({ ok: false, error: SAVE_FAILED });

// Only a code is logged: an error's message can quote the row it refused, and a merchant key is a
// real counterparty.
function logFailure(what: string, error: { code?: string } | null): void {
  console.error(`${what} failed`, error?.code ?? "no code");
}

// What a failed write answers: the generic copy, the same for a pick, a bulk pick, "Oznacz jako
// przelew własny" and Cofnij.
function refused(what: string, error: { code?: string }): { ok: false; error: string } {
  logFailure(what, error);
  return failed();
}

export async function performPick(input: {
  transactionId: unknown;
  categoryId: unknown;
  remember: unknown;
}): Promise<PickOutcome> {
  const { transactionId, categoryId } = input;
  if (
    typeof transactionId !== "string" ||
    !UUID.test(transactionId) ||
    typeof categoryId !== "string" ||
    !UUID.test(categoryId)
  ) {
    return failed();
  }

  const supabase = await createClient();
  const transaction = await readTransaction(supabase, transactionId);
  if (transaction === null) return failed();
  if ((await readSplitIds(supabase, [transaction.id])).size > 0) return nothingWritten(1);

  // What the rules read about the merchant: its pairs, its settings and, only where a transfer may
  // turn the merchant mixed, the description of the most recent other transfer that carries the
  // plain pair's category and yields a title key (AC49).
  const merchants: MerchantMemory[] = [];
  let isMixed = false;
  if (transaction.merchantKey !== null && transaction.merchantKey.length > 0) {
    const merchant = await readMerchant(supabase, transaction.merchantKey);
    const plain = merchant.pairs.find((pair) => pair.titleKey === null);
    merchants.push({
      merchantKey: transaction.merchantKey,
      pairs: merchant.pairs,
      settings: merchant.settings,
      otherTransferDescription:
        transaction.merchantSource === "counterparty" && plain !== undefined
          ? await readOtherTransferDescription(
              supabase,
              transaction.merchantKey,
              plain.categoryId,
              new Set([transaction.id]),
            )
          : null,
    });
    isMixed = merchant.settings?.isMixed === true;
  }

  // A hand-made request may say "remember" where the drawer would not have shown the toggle; the
  // same rule that hides it decides, so such a request remembers nothing.
  const toggle = drawerToggle({
    origin: transaction.origin,
    merchantKey: transaction.merchantKey,
    merchantSource: transaction.merchantSource,
    descriptionRaw: transaction.descriptionRaw,
    plainPairCategoryName: null,
    isMixed,
    titlePairExists: false,
  });

  const plan = planPick({
    categoryId,
    remember: input.remember === true && toggle.visible,
    transactions: [
      {
        id: transaction.id,
        // A cash entry writes no merchant pair whatever was asked (AC23): `planPick` skips it.
        origin: transaction.origin,
        merchantKey: transaction.merchantKey,
        merchantSource: transaction.merchantSource,
        descriptionRaw: transaction.descriptionRaw,
        currentCategoryId: transaction.categoryId,
        currentCategorySource: transaction.categorySource,
      },
    ],
    merchants,
  });

  return applyPlan(supabase, plan.writes, [transaction.id], categoryId, merchantNames([transaction]));
}

/** What `pick_category` answers (migration 20261009100000_split_transactions.sql). */
interface PickAnswer {
  /** What the pick replaced; the split rows it skipped are not in it. Exactly what `undo_pick`
   * accepts. */
  prior: PriorState;
  /** The rows the database dropped because they were split by the time it locked them. */
  skipped: number;
  /** A pair for the picked category was written. */
  remembered: boolean;
  /** AC21a (migration 20261027120000_merchant_retro.sql): per merchant key, how many of its other
   * uncategorised rows the remembered pair categorised. They are in `prior` too. */
  others: { merchantKey: string; count: number }[];
}

/** A pick that wrote nothing because every picked row is split: no undo, no patch. */
function nothingWritten(skipped: number): PickOutcome {
  return { ok: true, remembered: false, others: [], undo: null, skipped, patches: [] };
}

// The merchant's name per merchant key, as the drawer shows it (`row.title` in `view.ts`: the
// trimmed `merchant_display`, else what the bank wrote, else „Bez opisu”), from the first picked row
// of each key: what the toast's „Też {n} inne od {sprzedawca}” names (AC21a, D-5). A row with a
// merchant key always gets a name, so no count is dropped (verifier F1, round 2).
function merchantNames(transactions: readonly TransactionFacts[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const transaction of transactions) {
    const name = transaction.merchantDisplay?.trim() || transaction.descriptionRaw?.trim() || "Bez opisu";
    if (transaction.merchantKey === null || names.has(transaction.merchantKey)) continue;
    names.set(transaction.merchantKey, name);
  }
  return names;
}

// The tail every pick shares: one `pick_category` call, then how the rows must now be drawn.
// `transactionIds` are the rows picked, each once; those missing from `writes` were left out
// because they were split. The rows written include the merchant's other rows the database
// categorised for a remembered pair (AC21a): they are in `answer.prior`, so in the undo and the
// patches, and counted per merchant in `others`.
async function applyPlan(
  supabase: Supabase,
  writes: PickWrites,
  transactionIds: readonly string[],
  categoryId: string,
  names: ReadonlyMap<string, string>,
): Promise<PickOutcome> {
  const skippedBefore = transactionIds.length - writes.transactions.length;
  if (writes.transactions.length === 0) return nothingWritten(skippedBefore);

  const { data, error } = await supabase.rpc("pick_category", { p_plan: writes });
  if (error) return refused("pick_category", error);
  const answer = data as PickAnswer;
  // The rows the function wrote: the plan's, less the ones it found split.
  const written = answer.prior.transactions.map((entry) => entry.transactionId);
  const skipped = skippedBefore + answer.skipped;
  if (written.length === 0) return nothingWritten(skipped);

  // #171: the pairs this action's own pairing call formed, so that Cofnij can dissolve them: the
  // call stamps them with this id, so a pair another member's run formed meanwhile is not ours.
  const runId = crypto.randomUUID();
  const paired = await pairAfterOwnTransferPick(supabase, categoryId, runId);
  const formedPairs = paired ? await readPairsFormedBy(supabase, written, runId) : [];

  // Only a merchant the pick named can have been remembered, and every picked row with a merchant key
  // has a name (`merchantNames`), so the guard below never drops a count in practice.
  const others: MerchantOthers[] = answer.others.flatMap(({ merchantKey, count }) => {
    const merchant = names.get(merchantKey);
    return merchant === undefined ? [] : [{ merchant, count }];
  });

  return {
    ok: true,
    remembered: answer.remembered,
    others,
    // The state the function actually replaced, read inside its transaction with the rows
    // locked: not `plan.prior`, which is what was read a moment earlier. With the pairs this
    // action's own pairing run formed (#171): Cofnij dissolves exactly those.
    undo: formedPairs.length > 0 ? { ...answer.prior, formedPairs } : answer.prior,
    skipped,
    patches: await readPatchesOrNull(supabase, written, "pick"),
  };
}

// PostgREST answers at most 1000 rows a request, and a split has any number of parts: read in
// chunks of ids, each paged in a fixed order.
const SPLIT_IDS_PER_QUERY = 100;
const SPLIT_PAGE = 1000;

/** The ids among `transactionIds` that are split now (have at least one extra part). */
async function readSplitIds(supabase: Supabase, transactionIds: readonly string[]): Promise<Set<string>> {
  const split = new Set<string>();
  for (const ids of chunk([...transactionIds], SPLIT_IDS_PER_QUERY)) {
    for (let from = 0; ; from += SPLIT_PAGE) {
      const { data, error } = await supabase
        .from("transaction_split_parts")
        .select("transaction_id")
        .in("transaction_id", ids)
        .order("transaction_id", { ascending: true })
        .order("category_id", { ascending: true })
        .range(from, from + SPLIT_PAGE - 1);
      if (error) throw new Error(`split parts: ${error.message}`);
      const rows = (data ?? []) as { transaction_id: string }[];
      for (const row of rows) split.add(row.transaction_id);
      if (rows.length < SPLIT_PAGE) break;
    }
  }
  return split;
}

// AC26/AC27: a row that gains an own-transfer category may complete a pair, so a pick of one of
// the `is_own_transfer` categories runs pairing over all unpaired candidates (it does nothing
// while switched off). Its own try/catch and a fixed message: the pick has been written and a
// failure here never fails it; the next run pairs what this one missed. Answers whether pairing
// was attempted (the category is an own-transfer one), so the caller knows to look for its pairs.
async function pairAfterOwnTransferPick(
  supabase: Supabase,
  categoryId: string,
  runId: string,
): Promise<boolean> {
  let attempted = false;
  try {
    const { data, error } = await supabase
      .from("categories")
      .select("is_own_transfer")
      .eq("id", categoryId)
      .returns<{ is_own_transfer: boolean }[]>();
    if (error || data?.[0]?.is_own_transfer !== true) return false;
    attempted = true;
    await runOwnTransferPairing(supabase, runId);
  } catch {
    console.error("own-transfer pairing failed; the next run will retry");
  }
  // A run that failed part-way may still have formed pairs: they are stamped, so they are found.
  return attempted;
}

const PAIR_PAGE = 1000;

// #171: the ids of the pairs this session's pairing call formed, which Cofnij dissolves: the call
// stamped them with this action's run id and the caller's id (`apply_own_transfer_pairs` and
// `own_transfer_pairs_formed_in_run`, migration 20261029130000), so a pair another member's run
// formed meanwhile is not among them. Only those with one of the rows the pick wrote as a side: the
// run is global and may also have paired rows the pick did not write. They go into the undo state
// (`formedPairs`). A failed read cannot fail the pick: the result is empty and Cofnij leaves the
// pair, as it did before.
async function readPairsFormedBy(
  supabase: Supabase,
  writtenIds: readonly string[],
  runId: string,
): Promise<string[]> {
  try {
    const written = new Set(writtenIds);
    const formed: string[] = [];
    for (let from = 0; ; from += PAIR_PAGE) {
      const { data, error } = await supabase
        .rpc("own_transfer_pairs_formed_in_run", { p_run: runId })
        .range(from, from + PAIR_PAGE - 1);
      if (error) throw new Error(`pairs: ${error.message}`);
      const rows = (data ?? []) as { pair_id: string; debit_id: string; credit_id: string }[];
      for (const row of rows) {
        if (written.has(row.debit_id) || written.has(row.credit_id)) formed.push(row.pair_id);
      }
      if (rows.length < PAIR_PAGE) break;
    }
    return formed;
  } catch {
    console.error("own-transfer pairs read-back failed; Cofnij will leave the pair");
    return [];
  }
}

/** The ids of a bulk action, each once, or `null` when the input is not a non-empty list of uuids. */
function readIds(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_BULK_IDS) return null;
  if (!value.every((id) => typeof id === "string" && UUID.test(id))) return null;
  return [...new Set(value as string[])];
}

/**
 * The bulk category pick (spec §4.5, AC27): one category for every selected row, the rules of
 * §6.7 applied "row by row" — `planPick` does that — with the one "Zapamiętaj" toggle of the bulk
 * drawer for all of them. Newest row first, the order the list shows.
 *
 * The toggle is the member's one choice for the whole selection, but not every row could have
 * been remembered on its own: the single drawer hides its toggle for a row with no merchant key
 * and for a transfer with no title key (§4.4), and `performPick` honours that. A bulk pick applies
 * the same rule row by row — `canRemember`, `drawerToggle`'s visibility — and a row that fails it is
 * planned with remembering off (`PickedTransaction.remember`), so it is categorised and nothing
 * more is written for it than the single drawer would write.
 *
 * Any row that cannot be read, or any failed write, fails the whole pick: nothing is kept (AC25).
 */
export async function performBulkPick(input: {
  transactionIds: unknown;
  categoryId: unknown;
  remember: unknown;
}): Promise<PickOutcome> {
  const ids = readIds(input.transactionIds);
  const { categoryId } = input;
  if (ids === null || typeof categoryId !== "string" || !UUID.test(categoryId)) return failed();

  const supabase = await createClient();
  const read = await readTransactions(supabase, ids);
  if (read.length !== ids.length) return failed();
  const split = await readSplitIds(supabase, ids);
  const transactions = read.filter((transaction) => !split.has(transaction.id));
  if (transactions.length === 0) return nothingWritten(split.size);

  const plan = planPick({
    categoryId,
    remember: input.remember === true,
    transactions: transactions.map((transaction) => ({
      id: transaction.id,
      origin: transaction.origin,
      merchantKey: transaction.merchantKey,
      merchantSource: transaction.merchantSource,
      descriptionRaw: transaction.descriptionRaw,
      currentCategoryId: transaction.categoryId,
      currentCategorySource: transaction.categorySource,
      remember: canRemember(transaction),
    })),
    merchants: await readMemory(supabase, transactions, categoryId),
  });
  return applyPlan(supabase, plan.writes, ids, categoryId, merchantNames(transactions));
}

/**
 * "Oznacz jako przelew własny" (spec §4.5, AC28): the category flagged `is_own_transfer` on every
 * selected row, and nothing else — no pair, no mixed flag, so nothing is read about any merchant.
 * Which category that is, is `chooseOwnTransferCategory`'s rule; with none to choose the action
 * refuses and the rows are untouched.
 */
export async function performMarkOwnTransfer(input: {
  transactionIds: unknown;
}): Promise<PickOutcome> {
  const ids = readIds(input.transactionIds);
  if (ids === null) return failed();

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("categories")
    .select("id, name, active, is_own_transfer")
    .eq("is_own_transfer", true);
  if (error) {
    logFailure("own transfer category", error);
    return failed();
  }
  const categoryId = chooseOwnTransferCategory(
    (data as { id: string; name: string; active: boolean; is_own_transfer: boolean }[]).map(
      (row) => ({ id: row.id, name: row.name, active: row.active, isOwnTransfer: row.is_own_transfer }),
    ),
  );
  if (categoryId === null) {
    console.error("own transfer category failed", "none to choose");
    return failed();
  }

  const split = await readSplitIds(supabase, ids);
  return applyPlan(
    supabase,
    {
      transactions: ids
        .filter((transactionId) => !split.has(transactionId))
        .map((transactionId) => ({
          transactionId,
          categoryId,
          categorySource: "manual" as const,
        })),
      pairs: [],
      mixed: [],
    },
    ids,
    categoryId,
    // No pair is written, so no merchant is remembered and nothing else is categorised.
    new Map(),
  );
}

// What the rules read about every merchant of a bulk pick, in a few queries instead of a few per
// row. The AC49 candidate is read only where `planPick` can read it: a merchant that is not mixed,
// has a plain pair for another category than the one picked, and has a transfer among the rows.
const CANDIDATES_AT_ONCE = 8;

async function readMemory(
  supabase: Supabase,
  transactions: readonly TransactionFacts[],
  categoryId: string,
): Promise<MerchantMemory[]> {
  const keys = [
    ...new Set(
      transactions.flatMap((transaction) =>
        transaction.merchantKey !== null && transaction.merchantKey.length > 0
          ? [transaction.merchantKey]
          : [],
      ),
    ),
  ];
  const facts = await readMerchants(supabase, keys);
  const picked = new Set(transactions.map((transaction) => transaction.id));

  const memories: MerchantMemory[] = [];
  for (let start = 0; start < keys.length; start += CANDIDATES_AT_ONCE) {
    memories.push(
      ...(await Promise.all(
        keys.slice(start, start + CANDIDATES_AT_ONCE).map(async (merchantKey) => {
          const merchant = facts.get(merchantKey) ?? { pairs: [], settings: null };
          const plain = merchant.pairs.find((pair) => pair.titleKey === null);
          const mayTurnMixed =
            plain !== undefined &&
            plain.categoryId !== categoryId &&
            merchant.settings?.isMixed !== true &&
            transactions.some(
              (transaction) =>
                transaction.merchantKey === merchantKey &&
                transaction.merchantSource === "counterparty",
            );
          return {
            merchantKey,
            pairs: merchant.pairs,
            settings: merchant.settings,
            otherTransferDescription:
              mayTurnMixed && plain !== undefined
                ? await readOtherTransferDescription(supabase, merchantKey, plain.categoryId, picked)
                : null,
          };
        }),
      )),
    );
  }
  return memories;
}

export async function performUndo(prior: unknown): Promise<UndoOutcome> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("undo_pick", { p_prior: prior });
  // SP014: a row of the pick has been split since, and `undo_pick` refuses the whole undo (split spec
  // §8). Its own words, not the generic failure: retrying cannot help.
  if (error?.code === "SP014") {
    logFailure("undo_pick", error);
    return { ok: false, error: UNDO_AFTER_SPLIT };
  }
  if (error) return refused("undo_pick", error);
  // The function accepted `prior`, so it has the shape `pick_category` returns.
  const ids = (prior as PriorState).transactions.map((entry) => entry.transactionId);
  return { ok: true, patches: await readPatchesOrNull(supabase, ids, "undo") };
}

// AC49's candidate: the description of the most recent transfer at the merchant, other than the
// rows being picked for, that carries `categoryId` *and whose description yields a title key*.
// "Most recent" in the order the list uses, resolved date then id. A newer transfer whose
// description is blank has no title key and is skipped, not a reason to give up ("when one exists
// with a title key"). Read in pages, newest first, and stop at the first description that yields a
// key, so the answer never depends on a row-count bound: the worst case is every transfer the
// merchant has in that category, once, and a household has few. `planPick` derives the key again
// from the string returned, with the same `deriveTitleKey`. `null` when no such transfer exists.
//
// The rows being picked for are skipped here, not in the query: a bulk pick has hundreds of them at
// most, and an `id not in (…)` filter that long is a URL a proxy may refuse.
const CANDIDATE_PAGE = 50;

async function readOtherTransferDescription(
  supabase: Supabase,
  merchantKey: string,
  categoryId: string,
  excludeTransactionIds: ReadonlySet<string>,
): Promise<string | null> {
  for (let from = 0; ; from += CANDIDATE_PAGE) {
    const { data, error } = await visibleTransactions(
      supabase.from("transactions").select("id, description_raw"),
    )
      .eq("merchant_key", merchantKey)
      .eq("merchant_source", "counterparty")
      .eq("category_id", categoryId)
      .not("description_raw", "is", null)
      .order("transaction_date_resolved", { ascending: false })
      .order("id", { ascending: false })
      .range(from, from + CANDIDATE_PAGE - 1);
    if (error) throw new Error(`other transfer: ${error.message}`);
    const rows = data as { id: string; description_raw: string | null }[];
    for (const row of rows) {
      if (excludeTransactionIds.has(row.id)) continue;
      if (deriveTitleKey(row.description_raw) !== null) return row.description_raw;
    }
    if (rows.length < CANDIDATE_PAGE) return null;
  }
}

const PATCH_IDS_PER_QUERY = 100;

// The write has already committed when this runs, so a failed read-back must not turn it into a
// failed action: that would show a saved pick as not saved and lose the `undo` state. `null` tells
// the screen it has no patches to draw and must drop the ones it holds until the refresh the action
// triggers brings the rows. Only a fixed code is logged: the error's message can quote a row.
async function readPatchesOrNull(
  supabase: Supabase,
  transactionIds: string[],
  what: "pick" | "undo",
): Promise<RowPatch[] | null> {
  try {
    return await readPatches(supabase, transactionIds);
  } catch {
    console.error(`${what} read-back failed`, "READBACK");
    return null;
  }
}

// How the rows the pick or undo touched must now be drawn, read back from the database rather than
// assumed from what was sent.
async function readPatches(supabase: Supabase, transactionIds: string[]): Promise<RowPatch[]> {
  const [categoriesResult, ...chunks] = await Promise.all([
    supabase.from("categories").select("id, name, color_group"),
    // A bulk pick touches hundreds of rows, and an `in` filter that long is a URL a proxy may
    // refuse: read them in chunks.
    ...chunk(transactionIds, PATCH_IDS_PER_QUERY).map((ids) =>
      visibleTransactions(supabase.from("transactions").select("id, category_id")).in("id", ids),
    ),
  ]);
  if (categoriesResult.error) throw new Error(`categories: ${categoriesResult.error.message}`);
  const rows: { id: string; category_id: string | null }[] = [];
  for (const result of chunks) {
    if (result.error) throw new Error(`transactions: ${result.error.message}`);
    rows.push(...(result.data as { id: string; category_id: string | null }[]));
  }

  const categories = new Map(
    (categoriesResult.data as { id: string; name: string; color_group: string }[]).map((row) => [
      row.id,
      row,
    ]),
  );
  return rows.map((row) => {
    const category = row.category_id === null ? undefined : categories.get(row.category_id);
    return {
      transactionId: row.id,
      categoryId: row.category_id,
      categoryName: category?.name ?? null,
      colorGroup: category === undefined ? null : toColorGroup(category.color_group),
      // A pick or an undo writes only rows that are plain (a split row is skipped, and an undo of
      // one is refused whole), so a row written here has no parts: a held row that drew some is
      // plain again.
      split: null,
    };
  });
}

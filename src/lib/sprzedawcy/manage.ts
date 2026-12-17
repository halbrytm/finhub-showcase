import { planSetMixed, type SeedCandidate } from "@shared/categorise/set-mixed.ts";
import { sprzedawcyErrorMessage, type SprzedawcyOperation } from "@shared/categories/sprzedawcy.ts";
import { createClient } from "@/lib/supabase/server";
import { readMerchant, type Supabase } from "@/lib/transakcje/merchant-state";
import { SAVE_FAILED } from "@/lib/transakcje/outcome";
import { visibleTransactions } from "@/lib/transakcje/visibility";
import type { SprzedawcyOutcome } from "./outcome";

// The writes of the Sprzedawcy screen (job 4 step 2.2), each a call of a step-2.1 RPC under the
// member's own session: RLS applies and each RPC is one transaction. Nothing here repeats a rule;
// a refusal is mapped to words by `sprzedawcyErrorMessage`. Input from a Server Action is
// untrusted, so shapes are checked first. The one decision made here is the seed of "Rozróżniaj
// po tytule", and that is `planSetMixed` (`_shared/categorise/set-mixed.ts`).

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;
const isId = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
const isKey = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

const failed: SprzedawcyOutcome = { ok: false, error: SAVE_FAILED };

// Only a code is logged: an error's message can quote a row.
function refusal(operation: SprzedawcyOperation, error: { code?: string }): SprzedawcyOutcome {
  console.error(`sprzedawcy ${operation} failed`, error.code ?? "no code");
  return { ok: false, error: sprzedawcyErrorMessage(error.code, operation) };
}

/** `{pairId, categoryId}` */
export async function performSetCategory(input: unknown): Promise<SprzedawcyOutcome> {
  if (!isRecord(input) || !isId(input.pairId) || !isId(input.categoryId)) return failed;
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_pair_category", {
    p_pair_id: input.pairId,
    p_category_id: input.categoryId,
  });
  return error ? refusal("category", error) : { ok: true };
}

/** `{pairId}` */
export async function performDeletePair(input: unknown): Promise<SprzedawcyOutcome> {
  if (!isRecord(input) || !isId(input.pairId)) return failed;
  const supabase = await createClient();
  const { error } = await supabase.rpc("delete_pair", { p_pair_id: input.pairId });
  return error ? refusal("delete", error) : { ok: true };
}

/** `{merchantKey, on}` */
export async function performSetAlwaysAsk(input: unknown): Promise<SprzedawcyOutcome> {
  if (!isRecord(input) || !isKey(input.merchantKey) || typeof input.on !== "boolean") return failed;
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_always_ask", {
    p_merchant_key: input.merchantKey,
    p_on: input.on,
  });
  return error ? refusal("alwaysAsk", error) : { ok: true };
}

/** `{merchantKey}`: clears `always_ask` and the mixed flag of a settings-only row. */
export async function performForget(input: unknown): Promise<SprzedawcyOutcome> {
  if (!isRecord(input) || !isKey(input.merchantKey)) return failed;
  const supabase = await createClient();
  const { error } = await supabase.rpc("forget_merchant_settings", { p_merchant_key: input.merchantKey });
  return error ? refusal("forget", error) : { ok: true };
}

// The transfers AC12's seed is chosen from: the merchant's transfers carrying the plain pair's
// category, read in pages ordered by id (PostgREST cuts a response at 1000 rows).
const PAGE = 1000;

interface SeedRecord {
  id: string;
  merchant_key: string | null;
  merchant_source: string | null;
  category_id: string | null;
  description_raw: string | null;
  transaction_date_resolved: string;
}

async function readSeedCandidates(
  supabase: Supabase,
  merchantKey: string,
  categoryId: string,
): Promise<SeedCandidate[]> {
  const found: SeedCandidate[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const page = await visibleTransactions(
      supabase
        .from("transactions")
        .select("id, merchant_key, merchant_source, category_id, description_raw, transaction_date_resolved")
        .eq("merchant_key", merchantKey)
        .eq("merchant_source", "counterparty")
        .eq("category_id", categoryId)
        .order("id")
        .range(offset, offset + PAGE - 1),
    );
    if (page.error) throw new Error(`transactions: ${page.error.message}`);
    const records = page.data as SeedRecord[];
    for (const record of records) {
      found.push({
        id: record.id,
        merchantKey: record.merchant_key,
        merchantSource: "counterparty",
        categoryId: record.category_id,
        descriptionRaw: record.description_raw,
        resolvedDate: record.transaction_date_resolved,
      });
    }
    if (records.length < PAGE) break;
  }
  return found;
}

/**
 * `{merchantKey, on}`: "Rozróżniaj po tytule". Turning it on reads the merchant's pairs and
 * settings and its transfers, lets `planSetMixed` choose the seed (AC12, S4) and hands it to
 * `set_mixed`; turning it off is the durable "no" (AC13) and carries no seed.
 */
export async function performSetMixed(input: unknown): Promise<SprzedawcyOutcome> {
  if (!isRecord(input) || !isKey(input.merchantKey) || typeof input.on !== "boolean") return failed;
  const merchantKey = input.merchantKey;
  const supabase = await createClient();

  let seedTitleKey: string | null = null;
  let seedCategoryId: string | null = null;
  if (input.on) {
    try {
      const merchant = await readMerchant(supabase, merchantKey);
      const plain = merchant.pairs.find((pair) => pair.titleKey === null);
      const plan = planSetMixed({
        merchantKey,
        on: true,
        pairs: merchant.pairs,
        settings: merchant.settings,
        transactions: plain === undefined ? [] : await readSeedCandidates(supabase, merchantKey, plain.categoryId),
      });
      if (plan.seed !== null && plan.seed.titleKey !== null) {
        seedTitleKey = plan.seed.titleKey;
        seedCategoryId = plan.seed.categoryId;
      }
    } catch (error) {
      console.error("sprzedawcy mixed read failed", error instanceof Error ? error.name : "unknown");
      return failed;
    }
  }

  const { error } = await supabase.rpc("set_mixed", {
    p_merchant_key: merchantKey,
    p_on: input.on,
    p_seed_title_key: seedTitleKey,
    p_seed_category_id: seedCategoryId,
  });
  return error ? refusal("mixed", error) : { ok: true };
}

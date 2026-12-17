import { planMerchantCategories } from "@shared/categorise/lookup.ts";
import type {
  ArrivedTransaction,
  MerchantPairRow,
  MerchantSettingsRow,
} from "@shared/categorise/lookup.ts";
import type { MerchantSource } from "@shared/normalise/transaction.ts";
import { runOwnTransferPairing } from "@shared/pairs/run.ts";
import { parseSosnaExport } from "@shared/sosna/parse.ts";
import { createClient } from "@/lib/supabase/server";
import { loadUploadedAccounts } from "./accounts";

// The write of a Sosna Bank export (sosna spec §4.3, AC1, AC3, AC4, AC8, AC19), run by the
// Server Action of Połączenia: parse the bytes, store them with one invoker RPC
// (`upload_sosna_file`, migration 20261004140000: the account, the rows and the upload record in
// one transaction), then categorise the account's untouched rows, retrying earlier failed passes.
// Runs as the signed-in member's own session, so RLS and the guard triggers apply.

export type SosnaUploadOutcome =
  | {
      kind: "added";
      accountId: string;
      /** `accounts.display_name`; "Sosna Bank" if the read after the commit failed. */
      accountName: string;
      uploadId: string;
      rowsAdded: number;
      rowsPresent: number;
      /** The account's CURRENT balance and its "stan na" (AC10, AC13, AC14): an older file leaves
       * both as they were. */
      balanceMinor: number;
      balanceAsOf: string;
    }
  /** AC9 (revised 2026-10-05): the file's own number matches no registered uploaded account;
   * nothing was added. `lastFour` is read from the PARSED FILE's own number, not from the RPC. */
  | { kind: "unknown-account"; lastFour: string }
  /** AC5. */
  | { kind: "not-sosna" }
  /** AC6: the currency found. */
  | { kind: "currency"; currency: string }
  /** AC7. */
  | { kind: "empty" }
  | { kind: "failed" };

type Supabase = Awaited<ReturnType<typeof createClient>>;

export async function performSosnaUpload(
  bytes: Uint8Array,
  fileName: string,
): Promise<SosnaUploadOutcome> {
  const parsed = parseSosnaExport(bytes);
  if (!parsed.ok) {
    if (parsed.reason === "currency") return { kind: "currency", currency: parsed.currency };
    return { kind: parsed.reason };
  }

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("upload_sosna_file", {
    p_own_number: parsed.ownNumber,
    // Never a name: the RPC can then never create an account (AC9, revised); TU001 means unknown.
    p_account_name: null,
    p_rows: parsed.rows,
    p_balance_minor: parsed.balance.minor,
    p_balance_as_of: parsed.balance.asOf,
    p_newest_booking_date: parsed.newestBookingDate,
    p_oldest_resolved_date: parsed.oldestResolvedDate,
    // PostgREST reads a bytea argument as a hex string.
    p_file: `\\x${Buffer.from(bytes).toString("hex")}`,
    p_file_name: fileName.slice(0, 255),
  });
  if (error) {
    // Only a code is logged: an error's message can quote a row.
    if (error.code === "TU001") return { kind: "unknown-account", lastFour: parsed.ownNumber.slice(-4) };
    console.error("upload_sosna_file failed", error.code ?? "no code");
    return { kind: "failed" };
  }
  const stored = (data as StoredUpload[] | null)?.[0];
  if (stored === undefined) return { kind: "failed" };

  // After the commit: a failure here never undoes the upload (spec §7, AC27's spirit).
  try {
    await categoriseUploadedRows(supabase, stored.account_id);
  } catch (caught) {
    console.error("categorising uploaded rows failed", caught instanceof Error ? caught.message : "unknown");
  }

  // AC26/AC27: pairing after every upload, over all unpaired candidates (the file may also have
  // supplied the second half of a transfer that was waiting). Its own try/catch: a failure here
  // never undoes the upload, and the next run pairs what this one missed. Does nothing while
  // pairing is switched off.
  try {
    await runOwnTransferPairing(supabase);
  } catch {
    console.error("own-transfer pairing failed; the next run will retry");
  }

  let balanceMinor = parsed.balance.minor;
  let balanceAsOf = parsed.balance.asOf;
  let accountName = "Sosna Bank";
  try {
    const [view] = await loadUploadedAccounts(supabase, stored.account_id);
    if (view !== undefined) {
      balanceMinor = view.balanceMinor;
      balanceAsOf = view.balanceAsOf;
      accountName = view.name;
    }
  } catch {
    // The file's own balance is shown instead; the upload itself succeeded.
  }

  return {
    kind: "added",
    accountId: stored.account_id,
    accountName,
    uploadId: stored.upload_id,
    rowsAdded: stored.rows_added,
    rowsPresent: stored.rows_present,
    balanceMinor,
    balanceAsOf,
  };
}

interface StoredUpload {
  account_id: string;
  upload_id: string;
  rows_added: number;
  rows_present: number;
}

// The same sizes as the sync's reads (`supabase/functions/sync/index.ts`), and a page below
// PostgREST's `max_rows` (1000).
const MERCHANT_KEYS_PER_QUERY = 20;
const TRANSACTION_IDS_PER_UPDATE = 50;
const READ_PAGE = 500;

interface ArrivedRow {
  id: string;
  merchant_key: string;
  merchant_source: MerchantSource | null;
  description_raw: string | null;
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}

/**
 * AC19 and #211: merchant memory over this account's untouched uploaded rows, by the sync's rule
 * (`planMerchantCategories`, `_shared/categorise/lookup.ts`). Only the I/O is repeated here, in
 * the shape of the sync's `categoriseByMerchantMemory`: read the `merchant_settings` and
 * `merchant_categories` rows of the rows' merchant keys, plan, and write one guarded statement
 * per category (`categorise_uploaded_rows`: `category_id is null` in the same statement,
 * `category_source = 'merchant'`, logged as the sync's arrival categorisation is).
 */
async function categoriseUploadedRows(supabase: Supabase, accountId: string): Promise<void> {
  const rows: ArrivedRow[] = [];
  for (let from = 0; ; from += READ_PAGE) {
    const { data, error } = await supabase
      .from("transactions")
      .select("id, merchant_key, merchant_source, description_raw")
      .eq("account_id", accountId)
      .eq("origin", "upload")
      .is("category_id", null)
      .is("category_source", null)
      .not("merchant_key", "is", null)
      .order("id", { ascending: true })
      .range(from, from + READ_PAGE - 1)
      .returns<ArrivedRow[]>();
    if (error) throw new Error("failed to read the uploaded rows");
    rows.push(...(data ?? []));
    if ((data ?? []).length < READ_PAGE) break;
  }
  if (rows.length === 0) return;

  const transactions: ArrivedTransaction[] = rows.map((row) => ({
    id: row.id,
    merchantKey: row.merchant_key,
    merchantSource: row.merchant_source,
    descriptionRaw: row.description_raw,
  }));

  const settingsRows: MerchantSettingsRow[] = [];
  const pairRows: MerchantPairRow[] = [];
  for (const keys of chunk([...new Set(rows.map((row) => row.merchant_key))], MERCHANT_KEYS_PER_QUERY)) {
    const settings = await supabase
      .from("merchant_settings")
      .select("merchant_key, is_mixed, always_ask")
      .in("merchant_key", keys)
      .returns<{ merchant_key: string; is_mixed: boolean; always_ask: boolean }[]>();
    if (settings.error) throw new Error("failed to read merchant_settings");
    for (const row of settings.data ?? []) {
      settingsRows.push({ merchantKey: row.merchant_key, isMixed: row.is_mixed, alwaysAsk: row.always_ask });
    }

    const pairs = await supabase
      .from("merchant_categories")
      .select("merchant_key, title_key, category_id")
      .in("merchant_key", keys)
      .returns<{ merchant_key: string; title_key: string | null; category_id: string }[]>();
    if (pairs.error) throw new Error("failed to read merchant_categories");
    for (const row of pairs.data ?? []) {
      pairRows.push({ merchantKey: row.merchant_key, titleKey: row.title_key, categoryId: row.category_id });
    }
  }

  for (const assignment of planMerchantCategories(transactions, settingsRows, pairRows)) {
    for (const ids of chunk(assignment.transactionIds, TRANSACTION_IDS_PER_UPDATE)) {
      const { error } = await supabase.rpc("categorise_uploaded_rows", {
        p_category_id: assignment.categoryId,
        p_transaction_ids: ids,
      });
      if (error) throw new Error("failed to categorise uploaded rows");
    }
  }
}

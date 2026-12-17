import { dataThroughOf, UPLOADED_ACCOUNT_DEFAULT_NAME } from "@shared/sosna/uploads.ts";
import { compareInstants } from "@shared/seen/instant.ts";
import { compareNames } from "@shared/text/names.ts";
import { readAll } from "@/lib/supabase/read-all";
import type { createClient } from "@/lib/supabase/server";

// Reads of the uploaded (Sosna) accounts (sosna spec §4.4, AC13, AC14, AC17). No screen uses
// this yet. The account's balance is not stored on the account: it is a read over
// `account_uploads`, the upload with the greatest `balance_as_of`, ties going to the latest
// `uploaded_at` (migration 20261004140000). An older file therefore adds a record that never wins
// (AC14) and nothing is ever overwritten. The original file (`file`) is never selected here.

type Supabase = Awaited<ReturnType<typeof createClient>>;

/** One `account_uploads` row, as far as a balance read needs it. */
export interface UploadRecord {
  account_id: string;
  uploaded_by: string;
  uploaded_at: string;
  newest_booking_date: string;
  balance_minor: number;
  balance_as_of: string;
}

export interface UploadedAccountView {
  accountId: string;
  /** `accounts.display_name`, the name asked once. */
  name: string;
  /** The current balance in grosze and its "stan na" date (AC13, AC14). */
  balanceMinor: number;
  balanceAsOf: string;
  /** "dane do": the newest booking day over all of the account's uploads (AC17, AC37). */
  dataThrough: string;
  lastUploadedAt: string;
  lastUploadedBy: string;
  /** The last four characters of the account's own number, for „•••• NNNN” (AC12); never more. */
  numberLastFour?: string | null;
}

/** The upload whose balance is the account's: greatest `balance_as_of`, then latest `uploaded_at`. */
export function currentBalanceUpload<T extends Pick<UploadRecord, "balance_as_of" | "uploaded_at">>(
  uploads: readonly T[],
): T | null {
  let best: T | null = null;
  for (const upload of uploads) {
    if (
      best === null ||
      upload.balance_as_of > best.balance_as_of ||
      (upload.balance_as_of === best.balance_as_of &&
        compareInstants(upload.uploaded_at, best.uploaded_at) > 0)
    ) {
      best = upload;
    }
  }
  return best;
}

/** Folds an account's upload records into its view; `null` when it has none. */
export function summariseUploads(
  accountId: string,
  name: string,
  uploads: readonly UploadRecord[],
): UploadedAccountView | null {
  const balance = currentBalanceUpload(uploads);
  if (balance === null) return null;
  let last = uploads[0]!;
  for (const upload of uploads) {
    if (compareInstants(upload.uploaded_at, last.uploaded_at) > 0) last = upload;
  }
  // Not null: `balance` above found at least one upload.
  const dataThrough = dataThroughOf(uploads)!;
  return {
    accountId,
    name,
    balanceMinor: balance.balance_minor,
    balanceAsOf: balance.balance_as_of,
    dataThrough,
    lastUploadedAt: last.uploaded_at,
    lastUploadedBy: last.uploaded_by,
  };
}

/** What the balance read needs of an uploaded account. */
interface UploadedAccountRecord {
  id: string;
  display_name: string | null;
  own_number: string | null;
}

/** Every uploaded account a member can see, with its balance, ordered by name. */
export async function loadUploadedAccounts(supabase: Supabase, accountId?: string): Promise<UploadedAccountView[]> {
  let accountsQuery = supabase.from("accounts").select("id, display_name, own_number").eq("kind", "savings").is("connection_id", null);
  if (accountId !== undefined) accountsQuery = accountsQuery.eq("id", accountId);
  const accounts = await accountsQuery;
  if (accounts.error) throw new Error(`accounts: ${accounts.error.message}`);
  return viewsOf(supabase, accounts.data as UploadedAccountRecord[]);
}

/**
 * `loadUploadedAccounts(supabase)`, from a render's own unfiltered `accounts` read (#114: the table
 * is read once per render). The read's filter — `kind = savings` and no connection — is applied here,
 * to exactly the rows the filtered read would have returned.
 */
export async function uploadedAccountsFrom(
  supabase: Supabase,
  accounts: Promise<readonly (UploadedAccountRecord & { kind: string; connection_id: string | null })[]>,
): Promise<UploadedAccountView[]> {
  const rows = (await accounts).filter((row) => row.kind === "savings" && row.connection_id === null);
  return viewsOf(supabase, rows);
}

async function viewsOf(supabase: Supabase, rows: readonly UploadedAccountRecord[]): Promise<UploadedAccountView[]> {
  if (rows.length === 0) return [];

  const records = await readAll<UploadRecord>("account_uploads", (from, to) =>
    supabase
      .from("account_uploads")
      .select("account_id, uploaded_by, uploaded_at, newest_booking_date, balance_minor, balance_as_of")
      .in("account_id", rows.map((row) => row.id))
      .order("id", { ascending: true })
      .range(from, to)
      .returns<UploadRecord[]>(),
  );

  const views: UploadedAccountView[] = [];
  for (const row of rows) {
    const view = summariseUploads(
      row.id,
      row.display_name ?? UPLOADED_ACCOUNT_DEFAULT_NAME,
      records.filter((record) => record.account_id === row.id),
    );
    if (view !== null) views.push({ ...view, numberLastFour: row.own_number === null ? null : row.own_number.slice(-4) });
  }
  return views.sort((a, b) => compareNames(a.name, b.name) || a.accountId.localeCompare(b.accountId));
}

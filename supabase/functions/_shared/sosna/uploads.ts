/**
 * Pure facts about an uploaded (Sosna) account's uploads (sosna spec §4.4, AC17, AC37), shared by
 * the app's reader (`src/lib/sosna/accounts.ts`, `summariseUploads`) and the scheduled check's
 * closing checklist (#150 P4 round 2, `supabase/functions/notify-checks/`), so both say the same
 * „dane do”.
 *
 * Dependency-free with no I/O (AGENTS.md, Conventions).
 */

import { warsawDate } from "../calendar.ts";

/** The name an uploaded account shows when `accounts.display_name` was never asked (AC12). */
export const UPLOADED_ACCOUNT_DEFAULT_NAME = "Sosna Bank";

/**
 * „dane do”: the newest booking day over all of the account's uploads (`account_uploads.
 * newest_booking_date`, `YYYY-MM-DD`); `null` when it has none — an account with no upload has no
 * view and no checklist item.
 */
export function dataThroughOf(uploads: readonly { newest_booking_date: string }[]): string | null {
  let newest: string | null = null;
  for (const upload of uploads) {
    if (newest === null || upload.newest_booking_date > newest) newest = upload.newest_booking_date;
  }
  return newest;
}

/**
 * Whether an uploaded account is covered for the month whose last day is `monthEnd` (`YYYY-MM-DD`)
 * — the one rule the closing checklist (Miesiąc, month close, the scheduled „gotowy do zamknięcia”
 * check) reads (#200). Covered when its „dane do” reaches the month's last day, **or** its latest
 * upload happened on a Warsaw calendar day after it: the Sosna file carries no statement period
 * (`parse.ts`: a flat `<operacje>`), so an upload made after the month ended is the evidence that
 * the file held everything of it, even when the account booked nothing after the 20th.
 *
 * `lastUploadedAt` is the newest `account_uploads.uploaded_at` (an ISO timestamp); `null`, or a
 * value that is not a timestamp, gives no upload evidence and leaves only „dane do”.
 */
export function isUploadedAccountCovered(
  account: { dataThrough: string; lastUploadedAt?: string | null },
  monthEnd: string,
): boolean {
  if (account.dataThrough >= monthEnd) return true;
  if (account.lastUploadedAt == null) return false;
  const uploadedAt = new Date(account.lastUploadedAt);
  if (Number.isNaN(uploadedAt.getTime())) return false;
  return warsawDate(uploadedAt) > monthEnd;
}

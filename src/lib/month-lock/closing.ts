import { isMonthKey } from "@shared/calendar.ts";
import { monthKind } from "@shared/month/checklist.ts";
import { isUncategorised } from "@shared/transactions/filter.ts";
import { readConnections, readGapCount, readManualItems } from "@/lib/miesiac/data";
import { buildChecklist, closingEligibilityOf, missingItems } from "@/lib/miesiac/view";
import { loadUploadedAccounts } from "@/lib/sosna/accounts";
import { createClient } from "@/lib/supabase/server";
import { loadMonth } from "@/lib/transakcje/data";
import { SAVE_FAILED } from "@/lib/transakcje/outcome";
import { firstDayOf, readMonthClosed } from "./closed";
import type { CloseOutcome, UnlockOutcome } from "./outcome";

// Closing and unlocking a month, as the Server Actions in `miesiac/actions.ts` run them (spec §4.7,
// AC33, AC34, AC38). A month is closed by inserting its row in `closed_months` and unlocked by
// deleting it (§6.2), through the signed-in user's own session: RLS applies, and so do the two
// triggers on the table, which force `closed_by` to the caller and refuse a month that is not over
// yet (AC35). Nothing here repeats them. What stays closed is the lock on `transactions`; this file
// only turns it on and off.
//
// What this file does decide is the confirmation (AC34): the Miesiąc screen has its own copy of the
// checklist and asks for confirmation from it, but it may be out of date, so a close that does not
// say "Zamknij mimo to" (`confirmed`) is checked here against what the database holds now. A month
// with something missing is then not closed, and the call answers with what is missing instead.

const failed = (): { ok: false; kind: "error"; error: string } => ({
  ok: false,
  kind: "error",
  error: SAVE_FAILED,
});

// Only a code is logged: an error's message can quote the row it refused.
function logFailure(what: string, error: { code?: string } | null): void {
  console.error(`${what} failed`, error?.code ?? "no code");
}

/** The month a request names, or `null` when it is not a month key. */
function readMonth(input: unknown): string | null {
  const month = (input as Record<string, unknown> | null)?.month;
  return isMonthKey(month) ? month : null;
}

// SQLSTATE of a unique violation: the month's row is already there.
const UNIQUE_VIOLATION = "23505";

export async function performClose(input: unknown, now: Date): Promise<CloseOutcome> {
  const month = readMonth(input);
  if (month === null) return failed();
  const confirmed = (input as Record<string, unknown>).confirmed === true;

  const supabase = await createClient();
  const kind = monthKind({ month, now, closed: await readMonthClosed(supabase, month) });
  // The other member closed it while this screen was open: the screen wants what is so already.
  if (kind === "past-closed") return { ok: true };

  // Only a past, open month can be asked about. The current and a later month go straight to the
  // insert, which the database refuses (AC35): the refusal is the rule, not a check here.
  if (kind === "past-open" && !confirmed) {
    const [data, connections, manualItems, uploadedAccounts] = await Promise.all([
      loadMonth(month),
      readConnections(supabase),
      readManualItems(supabase),
      loadUploadedAccounts(supabase),
    ]);
    const gapCount = await readGapCount(supabase, data.rows);
    const checklist = buildChecklist({
      connections,
      uncategorisedCount: data.rows.filter(isUncategorised).length,
      pendingHoldCount: data.pendingIds.length,
      manualItems,
      uploadedAccounts,
      gapCount,
      month,
      now,
    });
    const eligibility = closingEligibilityOf(kind, checklist);
    if (eligibility.mayClose && !eligibility.closeAtOnce) {
      return { ok: false, kind: "confirm", missing: missingItems(checklist) };
    }
  }

  const { error } = await supabase.from("closed_months").insert({ month: firstDayOf(month) });
  if (error) {
    // Closed by the other member between the read and the insert: the same as above.
    if (error.code === UNIQUE_VIOLATION) return { ok: true };
    logFailure("close month", error);
    return failed();
  }
  return { ok: true };
}

export async function performUnlock(input: unknown): Promise<UnlockOutcome> {
  const month = readMonth(input);
  if (month === null) return { ok: false, error: SAVE_FAILED };

  const supabase = await createClient();
  // No row to delete is a success: the other member unlocked it first, and the month is open,
  // which is what was asked for.
  const { error } = await supabase.from("closed_months").delete().eq("month", firstDayOf(month));
  if (error) {
    logFailure("unlock month", error);
    return { ok: false, error: SAVE_FAILED };
  }
  return { ok: true };
}

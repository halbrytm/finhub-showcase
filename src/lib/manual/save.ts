import { warsawDate } from "@shared/calendar.ts";
import { MANUAL_MESSAGES, parseItemName } from "@shared/manual/balances.ts";
import {
  ENTRY_MESSAGES,
  UNDO_MESSAGES,
  formatFullDay,
  parseChanges,
  parseState,
} from "@shared/manual/entries.ts";
import { CASH_MESSAGES, isRealDay } from "@shared/cash/entry.ts";
import { formatBalance } from "@/lib/home/view";
import { createClient } from "@/lib/supabase/server";
import {
  MANUAL_MESSAGES_PL,
  MANUAL_SAVE_FAILED,
  parseBalanceForm,
  parseItemForm,
  type ManualFailure,
  type ManualFieldErrors,
  type ManualOutcome,
  type ManualRestoreOutcome,
  type ManualWriteOutcome,
} from "./form";

// The writes of the manual-item sheets (manual-balances spec §4.1, §4.2), as the Server Actions in
// `home/actions.ts` run them. Each calls one of the four invoker RPCs of migration
// 20261004120000 through the signed-in member's own session: RLS applies, and so do the BEFORE
// triggers, which hold every rule over stored rows (unique active name, archived items take
// nothing, pinned fields) and the activity log. Validation runs here again on what was received,
// because an action is a public POST endpoint. No closed-month check: a balance dated in a closed
// month is accepted (soft close).

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const failed = (): ManualFailure => ({ ok: false, fields: {}, error: MANUAL_SAVE_FAILED });
const fieldFailure = (fields: ManualFieldErrors): ManualFailure => ({ ok: false, fields, error: null });

function text(value: unknown, key: string): string {
  const field = (value as Record<string, unknown> | null)?.[key];
  return typeof field === "string" ? field : "";
}

/** The refusal of a database error code (SQLSTATEs MB001-MB011 of the migration headers). Only a
 * code is logged: an error's message can quote the row it refused. `gone` is what MB009 says: the edit's
 * and the delete's words differ (spec §8). MB011 is the edit's own business (it re-reads the target) and
 * never reaches here from another RPC. */
function refusal(what: string, error: { code?: string }, gone: string = ENTRY_MESSAGES.editGone): ManualFailure {
  switch (error.code) {
    case "MB001":
      return fieldFailure({ name: MANUAL_MESSAGES.nameEmpty });
    case "MB002":
      return fieldFailure({ name: MANUAL_MESSAGES.nameTooLong });
    case "MB003":
      return fieldFailure({ name: MANUAL_MESSAGES_PL.nameTaken });
    case "MB004":
      return fieldFailure({ amount: MANUAL_MESSAGES_PL.amountTooLarge });
    case "MB005":
      return fieldFailure({ date: CASH_MESSAGES.dateInFuture });
    case "MB006":
      return fieldFailure({ note: MANUAL_MESSAGES.noteTooLong });
    case "MB007":
      return { ok: false, fields: {}, error: MANUAL_MESSAGES_PL.itemGone };
    case "MB008":
      return { ok: false, fields: {}, error: MANUAL_MESSAGES_PL.itemArchived };
    case "MB009":
      return { ok: false, fields: {}, error: gone, stale: true };
    case "MB010":
      return { ok: false, fields: {}, error: UNDO_MESSAGES.changed, stale: true };
    case "MB011":
      return { ...failed(), stale: true };
    default:
      console.error(`${what} failed`, error.code ?? "no code");
      return failed();
  }
}

/** AC2: `{name, group, amount, date, note}`, all text. Creates the item and its first entry. */
export async function performAddItem(input: unknown): Promise<ManualOutcome> {
  const parsed = parseItemForm(
    {
      name: text(input, "name"),
      group: text(input, "group"),
      amount: text(input, "amount"),
      date: text(input, "date"),
      note: text(input, "note"),
    },
    warsawDate(new Date()),
  );
  if (!parsed.ok) return fieldFailure(parsed.errors);

  const supabase = await createClient();
  const { error } = await supabase.rpc("add_manual_item", {
    p_name: parsed.name,
    p_group: parsed.group,
    p_amount_minor: parsed.balance.amountMinor,
    p_as_of: parsed.balance.date,
    p_note: parsed.balance.note,
  });
  return error ? refusal("add_manual_item", error) : { ok: true };
}

/** AC10, AC11: `{itemId, amount, date, note}`. Adds the entry for that date or replaces it, and answers with
 * what the date went through (the toast's input; a malformed answer after a stored write is no changes). */
export async function performSaveBalance(input: unknown): Promise<ManualWriteOutcome> {
  const itemId = text(input, "itemId");
  const parsed = parseBalanceForm(
    { amount: text(input, "amount"), date: text(input, "date"), note: text(input, "note") },
    warsawDate(new Date()),
  );
  if (!parsed.ok) return fieldFailure(parsed.errors);
  if (!UUID.test(itemId)) return failed();

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("save_manual_balance", {
    p_item_id: itemId,
    p_as_of: parsed.balance.date,
    p_amount_minor: parsed.balance.amountMinor,
    p_note: parsed.balance.note,
  });
  return error ? refusal("save_manual_balance", error) : { ok: true, changes: parseChanges(data) ?? [] };
}

/**
 * ED3-ED5c: `{itemId, fromDate, date, amount, note, expectedTarget}`. Moves the entry of `fromDate` to `date`
 * (the same date replaces it). `expectedTarget` is the state of the entry at `date` that the member was shown
 * (`null` or missing: none); the database raises MB011 when it differs, and the answer then carries the entry
 * that is there now, so that the screen asks again (ED5c).
 */
export async function performEditBalance(input: unknown): Promise<ManualWriteOutcome> {
  const itemId = text(input, "itemId");
  const fromDate = text(input, "fromDate");
  const parsed = parseBalanceForm(
    { amount: text(input, "amount"), date: text(input, "date"), note: text(input, "note") },
    warsawDate(new Date()),
  );
  if (!parsed.ok) return fieldFailure(parsed.errors);
  const rawTarget = (input as Record<string, unknown> | null)?.expectedTarget ?? null;
  const expected = parseState(rawTarget);
  if (!UUID.test(itemId) || !isRealDay(fromDate) || expected === undefined) return failed();

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("edit_manual_balance", {
    p_item_id: itemId,
    p_from_as_of: fromDate,
    p_to_as_of: parsed.balance.date,
    p_amount_minor: parsed.balance.amountMinor,
    p_note: parsed.balance.note,
    p_expected_target: expected,
  });
  if (error?.code === "MB011") return rereadTarget(itemId, parsed.balance.date);
  return error ? refusal("edit_manual_balance", error) : { ok: true, changes: parseChanges(data) ?? [] };
}

/** ED5c: the entry at `date` now. When it is gone there is nothing to ask about: the save did not happen, and
 * the member saves again. */
async function rereadTarget(itemId: string, date: string): Promise<ManualFailure> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("manual_balances")
    .select("amount_minor, note")
    .eq("item_id", itemId)
    .eq("as_of", date)
    .maybeSingle();
  if (error) {
    console.error("manual_balances re-read failed", error.code ?? "no code");
    return failed();
  }
  if (data === null) return { ...failed(), stale: true };
  const amountMinor = Number(data.amount_minor);
  return {
    ...failed(),
    stale: true,
    targetChanged: {
      asOf: date,
      date: formatFullDay(date),
      amountMinor,
      amount: formatBalance(amountMinor, "PLN"),
      note: data.note as string | null,
    },
  };
}

/** ED8: `{itemId, date}`. Deletes the entry of that date; an entry that is already gone is MB009. */
export async function performDeleteBalance(input: unknown): Promise<ManualWriteOutcome> {
  const itemId = text(input, "itemId");
  const date = text(input, "date");
  if (!UUID.test(itemId) || !isRealDay(date)) return failed();

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("delete_manual_balance", { p_item_id: itemId, p_as_of: date });
  return error
    ? refusal("delete_manual_balance", error, ENTRY_MESSAGES.deleteGone)
    : { ok: true, changes: parseChanges(data) ?? [] };
}

/**
 * ED15-ED21a, Cofnij: `{itemId, changes}`, the changes a save, an edit or a delete answered with. The database
 * puts every date back only if each is still as the action left it (MB010). Every failure says what the toast
 * says; "failed" is also what a request that never arrived says.
 */
export async function performRestoreBalances(input: unknown): Promise<ManualRestoreOutcome> {
  const itemId = text(input, "itemId");
  const changes = parseChanges((input as Record<string, unknown> | null)?.changes);
  const offline: ManualRestoreOutcome = { ok: false, reason: "failed", message: UNDO_MESSAGES.offline };
  if (!UUID.test(itemId) || changes === null) return offline;

  const supabase = await createClient();
  const { error } = await supabase.rpc("restore_manual_balances", { p_item_id: itemId, p_changes: changes });
  if (!error) return { ok: true };
  if (error.code === "MB010") return { ok: false, reason: "changed", message: UNDO_MESSAGES.changed };
  if (error.code === "MB008") return { ok: false, reason: "archived", message: UNDO_MESSAGES.archived };
  console.error("restore_manual_balances failed", error.code ?? "no code");
  return offline;
}

/** AC3, AC4: `{itemId, name}`. */
export async function performRenameItem(input: unknown): Promise<ManualOutcome> {
  const itemId = text(input, "itemId");
  const name = parseItemName(text(input, "name"));
  if (!name.ok) return fieldFailure({ name: name.message });
  if (!UUID.test(itemId)) return failed();

  const supabase = await createClient();
  const { error } = await supabase.rpc("rename_manual_item", { p_id: itemId, p_name: name.name });
  return error ? refusal("rename_manual_item", error) : { ok: true };
}

/** AC5: `{itemId}`. The drawer asks for confirmation first; the server does not. */
export async function performArchiveItem(input: unknown): Promise<ManualOutcome> {
  const itemId = text(input, "itemId");
  if (!UUID.test(itemId)) return failed();

  const supabase = await createClient();
  const { error } = await supabase.rpc("archive_manual_item", { p_id: itemId });
  return error ? refusal("archive_manual_item", error) : { ok: true };
}

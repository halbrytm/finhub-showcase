import type { Supabase } from "@/lib/transakcje/data";
import { MAX_BULK_IDS } from "@shared/transactions/bulk-limit.ts";
import { PIN_SAVE_FAILED, pieceRefusal, type BulkPinOutcome, type PinOutcome, type SkipReason } from "./pin-outcome";

// The pin and one-off writes (E3, spec §4.5, §4.6, §4.10) through B3a's functions
// (`supabase/migrations/20261024100000_budget_pins.sql` §4): `budget_pin`, `budget_unpin`,
// `budget_flag`, `budget_unflag`, `budget_pin_bulk`, and #199's `budget_flag_bulk`
// (20261030170000_budget_flag_bulk.sql). Each takes `unknown`: whatever the caller posted.
// Pinnability is the database's (`guard_budget_piece`); a refusal is mapped to the
// member's words (`pieceRefusal`). Only error codes are ever logged: a database message can quote a
// value.
//
// Both bulk writes check splits under transaction locks in the database; no pre-read decides
// whether the write may touch a remainder. Repeated flags remain idempotent.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PIECE_ERRORS = new Set(["BU010", "BU011", "BU012", "BU013", "BU014", "BU015", "BU016", "BU017"]);

function field(value: unknown, key: string): unknown {
  return (value as Record<string, unknown> | null)?.[key];
}

const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);

function codeOf(error: unknown): string | undefined {
  return (error as { code?: string } | null)?.code;
}

/** `{transactionId, part}`: `part` is `null` (an unsplit transaction or a remainder) or a category id. */
function pieceOf(input: unknown): { transactionId: string; part: string | null } | null {
  const transactionId = field(input, "transactionId");
  const part = field(input, "part") ?? null;
  if (!isUuid(transactionId) || !(part === null || isUuid(part))) return null;
  return { transactionId, part };
}

/** The transaction's calendar year, for the words of a refusal (BU015 names it). */
async function yearOf(supabase: Supabase, transactionId: string): Promise<number> {
  const { data } = await supabase.from("transactions").select("transaction_date_resolved")
    .eq("id", transactionId).maybeSingle();
  const date = (data as { transaction_date_resolved?: string } | null)?.transaction_date_resolved;
  return date === undefined ? new Date().getFullYear() : Number(date.slice(0, 4));
}

async function refusal(supabase: Supabase, what: string, error: unknown, transactionId: string): Promise<PinOutcome> {
  const code = codeOf(error);
  if (code !== undefined && (PIECE_ERRORS.has(code) || code === "BU018" || code === "BU019")) {
    return { ok: false, error: pieceRefusal(code, code === "BU015" ? await yearOf(supabase, transactionId) : 0) };
  }
  console.error(`budget ${what} failed`, code ?? "no code");
  return { ok: false, error: PIN_SAVE_FAILED };
}

/** Pins a piece to an item; a pin elsewhere moves (AC32), a flag goes (AC33). */
export async function performPin(supabase: Supabase, input: unknown): Promise<PinOutcome> {
  const piece = pieceOf(input);
  const itemId = field(input, "itemId");
  if (piece === null || !isUuid(itemId)) return { ok: false, error: PIN_SAVE_FAILED };
  const { error } = await supabase.rpc("budget_pin", {
    p_transaction_id: piece.transactionId, p_part: piece.part, p_item_id: itemId,
  });
  return error ? refusal(supabase, "pin", error, piece.transactionId) : { ok: true };
}

/** „Odepnij”. An absent pin is a no-op (B3a). */
export async function performUnpin(supabase: Supabase, input: unknown): Promise<PinOutcome> {
  const piece = pieceOf(input);
  if (piece === null) return { ok: false, error: PIN_SAVE_FAILED };
  const { error } = await supabase.rpc("budget_unpin", { p_transaction_id: piece.transactionId, p_part: piece.part });
  return error ? refusal(supabase, "unpin", error, piece.transactionId) : { ok: true };
}

/** „Jednorazowy” on. A year with no plan is refused (BU015), a pinned piece too (BU012). */
export async function performFlag(supabase: Supabase, input: unknown): Promise<PinOutcome> {
  const piece = pieceOf(input);
  if (piece === null) return { ok: false, error: PIN_SAVE_FAILED };
  const { error } = await supabase.rpc("budget_flag", { p_transaction_id: piece.transactionId, p_part: piece.part });
  return error ? refusal(supabase, "flag", error, piece.transactionId) : { ok: true };
}

/** „Jednorazowy” off, „Zdejmij”. An absent flag is a no-op (B3a). */
export async function performUnflag(supabase: Supabase, input: unknown): Promise<PinOutcome> {
  const piece = pieceOf(input);
  if (piece === null) return { ok: false, error: PIN_SAVE_FAILED };
  const { error } = await supabase.rpc("budget_unflag", { p_transaction_id: piece.transactionId, p_part: piece.part });
  return error ? refusal(supabase, "unflag", error, piece.transactionId) : { ok: true };
}

function idsOf(input: unknown): string[] | null {
  const ids = field(input, "transactionIds");
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_BULK_IDS || !ids.every(isUuid)) return null;
  return [...new Set(ids as string[])];
}

/** The bulk pin (AC31): every selected unsplit transaction that is pinnable, one transaction in the
 * database; the rest are counted as skipped. */
export async function performPinBulk(supabase: Supabase, input: unknown): Promise<BulkPinOutcome> {
  const ids = idsOf(input);
  const itemId = field(input, "itemId");
  if (ids === null || !isUuid(itemId)) return { ok: false, error: PIN_SAVE_FAILED };
  const { data, error } = await supabase.rpc("budget_pin_bulk", { p_transaction_ids: ids, p_item_id: itemId });
  if (error) {
    const code = codeOf(error);
    if (code === "BU018" || code === "BU019") return { ok: false, error: pieceRefusal(code, 0) };
    // 40P01 (B3a ACCEPTED): a bulk pin racing the sync; „spróbuj ponownie” is the retry message.
    console.error("budget bulk pin failed", code ?? "no code");
    return { ok: false, error: PIN_SAVE_FAILED };
  }
  const counts = data as { pinned: number; skipped: number };
  return { ok: true, written: counts.pinned, skipped: counts.skipped };
}

/** The bulk one-off flag: every selected unsplit transaction that can be flagged; split rows and the
 * rows the guard refuses are counted as skipped. */
export async function performFlagBulk(supabase: Supabase, input: unknown): Promise<BulkPinOutcome> {
  const ids = idsOf(input);
  if (ids === null) return { ok: false, error: PIN_SAVE_FAILED };

  const { data, error } = await supabase.rpc("budget_flag_bulk", { p_transaction_ids: ids });
  if (error) {
    console.error("budget bulk flag failed", codeOf(error) ?? "no code");
    return { ok: false, error: PIN_SAVE_FAILED };
  }
  const counts = data as { flagged: number; skipped: number; skipped_reasons: Partial<Record<SkipReason, number>> };
  return { ok: true, written: counts.flagged, skipped: counts.skipped, skippedReasons: counts.skipped_reasons };
}

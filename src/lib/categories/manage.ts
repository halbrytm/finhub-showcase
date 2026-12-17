import { isOwnTransferActionCategory } from "@shared/categorise/own-transfer.ts";
import {
  categoryErrorMessage,
  OWN_TRANSFER_NAME_LOCKED,
  type CategoryOperation,
} from "@shared/categories/kategorie.ts";
import { COLOR_GROUPS } from "@/components/category-drawer/colours";
import { createClient } from "@/lib/supabase/server";
import { SAVE_FAILED } from "@/lib/transakcje/outcome";
import type { CategoryOutcome } from "./outcome";

// The four category writes of the Kategorie screen (job 4 step 1.2), each a call of the step-1.1
// RPC under the member's own session: RLS applies, the RPC validates the name and runs in one
// transaction. Nothing here repeats a rule; it maps what the database refused to words that say
// which rule (`categoryErrorMessage`). Input from a Server Action is untrusted, so shapes are
// checked first.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;
const isId = (value: unknown): value is string => typeof value === "string" && UUID.test(value);

const failed: CategoryOutcome = { ok: false, error: SAVE_FAILED };

// Only a code is logged: an error's message can quote a row.
function refusal(operation: CategoryOperation, error: { code?: string }): CategoryOutcome {
  console.error(`category ${operation} failed`, error.code ?? "no code");
  return { ok: false, error: categoryErrorMessage(error.code, operation) };
}

export async function performAdd(input: unknown): Promise<CategoryOutcome> {
  if (!isRecord(input) || typeof input.name !== "string") return failed;
  const group = COLOR_GROUPS.find((slug) => slug === input.colorGroup);
  if (group === undefined) return failed;
  const supabase = await createClient();
  const { error } = await supabase.rpc("add_category", { p_name: input.name, p_color_group: group });
  return error ? refusal("add", error) : { ok: true };
}

export async function performRename(input: unknown): Promise<CategoryOutcome> {
  if (!isRecord(input) || !isId(input.id) || typeof input.name !== "string") return failed;
  const supabase = await createClient();
  // The category „Oznacz jako przelew własny” finds by name keeps its name (#215 T8): refused here,
  // before the RPC. A failed read refuses too, rather than letting the rename through unchecked; a
  // category that is not there goes on to the RPC, which answers FH006.
  const current = await supabase
    .from("categories")
    .select("name, active, is_own_transfer")
    .eq("id", input.id)
    .maybeSingle();
  if (current.error) {
    console.error("category rename failed", current.error.code ?? "no code");
    return failed;
  }
  if (
    current.data !== null &&
    isOwnTransferActionCategory({
      name: current.data.name,
      active: current.data.active,
      isOwnTransfer: current.data.is_own_transfer,
    })
  ) {
    return { ok: false, error: OWN_TRANSFER_NAME_LOCKED };
  }
  const { error } = await supabase.rpc("rename_category", { p_id: input.id, p_name: input.name });
  return error ? refusal("rename", error) : { ok: true };
}

/**
 * `moveTo` is the category the pairs move to, or `null`. `forget` must be `true` for the database to
 * delete pairs ("Zapomnij" chosen on purpose); `null` without it is refused if any pair exists (FH011).
 * `expectedPairCount` is the count shown when the sheet opened (#180 S1).
 */
export async function performDeactivate(input: unknown): Promise<CategoryOutcome> {
  if (!isRecord(input) || !isId(input.id)) return failed;
  if (input.moveTo !== null && !isId(input.moveTo)) return failed;
  if (typeof input.forget !== "boolean") return failed;
  if (input.forget && input.moveTo !== null) return failed;
  if (typeof input.expectedPairCount !== "number" || !Number.isSafeInteger(input.expectedPairCount)
      || input.expectedPairCount < 0) return failed;
  const supabase = await createClient();
  const { error } = await supabase.rpc("deactivate_category", {
    p_id: input.id,
    p_move_to_id: input.moveTo,
    p_forget: input.forget,
    p_expected_pair_count: input.expectedPairCount,
  });
  return error ? refusal("deactivate", error) : { ok: true };
}

export async function performRestore(input: unknown): Promise<CategoryOutcome> {
  if (!isRecord(input) || !isId(input.id)) return failed;
  const supabase = await createClient();
  const { error } = await supabase.rpc("restore_category", { p_id: input.id });
  return error ? refusal("restore", error) : { ok: true };
}

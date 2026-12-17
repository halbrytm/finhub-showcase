import { createClient } from "@/lib/supabase/server";
import { CASH_MESSAGES, parseCashName } from "@shared/cash/entry.ts";
import { CASH_GONE, SAVE_FAILED, type RenameOutcome } from "./outcome";

// Renaming a cash entry from its details screen (#143, G1, G4), as the `renameCashEntry` Server
// Action runs it: `{id, name}`. Only the name column of a cash entry is written — `merchant_display`,
// which the form calls Opis — and only on a row with `origin = 'manual'`: a bank row is not found here,
// so this action never changes a bank's description. A blank name is saved as none (`null`), so the
// entry is drawn as „Gotówka" again, as the edit form saves a blank Opis (G4, changed 2026-10-24); a
// name over Opis's limit is refused with Opis's message.
//
// Through the signed-in member's own session, like the cash form's writes (`cash.ts`): RLS applies,
// and the cash-row trigger (`log_cash_row_changes`) logs the change — the `merchant_display` field, its
// old and new value, the caller as the actor (G3) — so nothing here logs. A closed month is renamed
// like any other (soft close).

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function text(value: unknown, key: string): string {
  const field = (value as Record<string, unknown> | null)?.[key];
  return typeof field === "string" ? field : "";
}

export async function performRenameCash(input: unknown): Promise<RenameOutcome> {
  const id = text(input, "id");
  if (!UUID.test(id)) return { ok: false, error: SAVE_FAILED };
  const parsed = parseCashName(text(input, "name"));
  if (!parsed.ok) return { ok: false, error: CASH_MESSAGES.noteTooLong };

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("transactions")
    .update({ merchant_display: parsed.name })
    .eq("id", id)
    .eq("origin", "manual")
    .select("id");
  if (error) {
    // Only a code: an error's message can quote the row it refused.
    console.error("rename cash failed", error.code ?? "no code");
    return { ok: false, error: SAVE_FAILED };
  }
  // No cash entry with this id: deleted meanwhile, or a bank row, which is never renamed here.
  if ((data as unknown[]).length === 0) return { ok: false, error: CASH_GONE };
  return { ok: true };
}

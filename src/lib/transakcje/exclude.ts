import { createClient } from "@/lib/supabase/server";
import { SAVE_FAILED, type ExcludeOutcome } from "./outcome";

// The write behind the details screen's "Ignoruj w rozliczeniach" switch (job 2, AC25, AC26): one
// call to `set_excluded` (migration 20261002130000) under the signed-in member's own session.
// Whether the row is visible, the log and the "new" flag are the
// database's; nothing here repeats them.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function field(value: unknown, key: string): unknown {
  return (value as Record<string, unknown> | null)?.[key];
}

export async function performSetExcluded(input: unknown): Promise<ExcludeOutcome> {
  const transactionId = field(input, "transactionId");
  const excluded = field(input, "excluded");
  if (typeof transactionId !== "string" || !UUID.test(transactionId) || typeof excluded !== "boolean") {
    return { ok: false, error: SAVE_FAILED };
  }

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("set_excluded", {
    transaction_id: transactionId,
    excluded,
  });
  if (error) {
    // Only a code is logged: an error's message can quote the row.
    console.error("set_excluded failed", error.code ?? "no code");
    return { ok: false, error: SAVE_FAILED };
  }
  return { ok: true, excluded: data === true };
}

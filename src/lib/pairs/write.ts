import { createClient } from "@/lib/supabase/server";
import { SAVE_FAILED } from "@/lib/transakcje/outcome";

// The two writes behind „Rozłącz" and „Połącz" (sosna spec §4.5, AC32, AC33, S16): one call each to
// `break_own_transfer_pair` / `link_own_transfer_pair` (migration 20261005100000) under the signed-in
// member's own session. The rules, the window, the log and the carried category are the database's;
// nothing here repeats them. „Cofnij" of a break is the link of the same two rows.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** PR006: somebody paired one of the rows meanwhile. */
export const ALREADY_PAIRED = "Ta transakcja ma już parę — odśwież ekran";
/** PR013 and the like: the rows no longer fit each other — PR007 among them, a hold that expired or
 * booked between the render and the tap (#141), and PR016, a row moved meanwhile into a category that
 * counts in no total (#145 W6). */
export const NO_LONGER_MATCH = "Te transakcje już do siebie nie pasują";

/** PR015: one of the rows was split meanwhile (a retry can never succeed, F23). */
export const ROW_WAS_SPLIT = "Jedna z transakcji została w międzyczasie podzielona — nie można jej połączyć";
/** PR012: a row resolved before 2026 (the app's floor). */
export const ROW_BEFORE_2026 = "Transakcji sprzed 2026 roku nie można połączyć";
/** PR008: a row without an account. */
export const ROW_WITHOUT_ACCOUNT = "Transakcji bez konta nie można połączyć";

export type PairOutcome = { ok: true; otherId: string } | { ok: false; error: string };

function field(value: unknown, key: string): unknown {
  return (value as Record<string, unknown> | null)?.[key];
}

function uuid(value: unknown): string | null {
  return typeof value === "string" && UUID.test(value) ? value : null;
}

/** Breaks the pair `transactionId` is in; answers the id of the other side (for Cofnij). */
export async function performBreakPair(input: unknown): Promise<PairOutcome> {
  const transactionId = uuid(field(input, "transactionId"));
  if (transactionId === null) return { ok: false, error: SAVE_FAILED };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("break_own_transfer_pair", { p_transaction_id: transactionId });
  if (error) {
    // Only a code is logged: an error's message can quote the row.
    console.error("break_own_transfer_pair failed", error.code ?? "no code");
    return { ok: false, error: SAVE_FAILED };
  }
  const debitId = uuid(field(data, "debitId"));
  const creditId = uuid(field(data, "creditId"));
  if (debitId === null || creditId === null) return { ok: false, error: SAVE_FAILED };
  return { ok: true, otherId: debitId === transactionId ? creditId : debitId };
}

/** Links two rows by hand. */
export async function performLinkPair(input: unknown): Promise<PairOutcome> {
  const transactionId = uuid(field(input, "transactionId"));
  const otherId = uuid(field(input, "otherId"));
  if (transactionId === null || otherId === null) return { ok: false, error: SAVE_FAILED };

  const supabase = await createClient();
  const { error } = await supabase.rpc("link_own_transfer_pair", {
    p_transaction_id: transactionId,
    p_other_id: otherId,
  });
  if (error) {
    console.error("link_own_transfer_pair failed", error.code ?? "no code");
    if (error.code === "PR006") return { ok: false, error: ALREADY_PAIRED };
    if (error.code === "PR015") return { ok: false, error: ROW_WAS_SPLIT };
    if (error.code === "PR012") return { ok: false, error: ROW_BEFORE_2026 };
    if (error.code === "PR008") return { ok: false, error: ROW_WITHOUT_ACCOUNT };
    if (
      error.code === "PR013" ||
      error.code === "PR011" ||
      error.code === "PR010" ||
      error.code === "PR009" ||
      error.code === "PR007" ||
      error.code === "PR016"
    ) {
      return { ok: false, error: NO_LONGER_MATCH };
    }
    return { ok: false, error: SAVE_FAILED };
  }
  return { ok: true, otherId };
}

import type { Supabase } from "@/lib/transakcje/data";

// Approving a plan (task E5; spec §4.2, AC3, AC6, AC7; frames W3 `mMSFA`, W3b `l2O6A3`). The write is
// B2's: `budget_approve(p_plan_id, p_expected_discarded)` (20261024110000_budget_approval.sql §2,
// replaced trigger in 20261027130000 §5), a security invoker RPC whose request trigger checks the
// caller's membership itself, deletes the plan's suggestions, refuses with BU023 when their number is
// not the one the member confirmed, writes the baseline and sets the plan approved — one transaction.
// B2's header leaves the server action to E5 („NOT HERE: screens or server actions (E5)”); this is it.
//
// On BU023 the member is shown the suggestions as they now stand (W3b), so the refusal carries them:
// the plan's suggestions now, and of the ones the member had confirmed, those that were kept or
// deleted meanwhile. Only error codes are ever logged: a database message can quote a value.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** More ids than any plan has suggestions would be a malformed call (B1: items are few per plan). */
const MAX_CONFIRMED = 500;

export interface SuggestionName {
  id: string;
  name: string;
}

export type ApproveOutcome =
  | { ok: true; discarded: number }
  | {
      ok: false;
      /** BU023: the suggestions changed since the member confirmed their number (W3b). */
      reason: "changed";
      /** The plan's suggestions now: what approving now discards. */
      suggestions: SuggestionName[];
      /** Of the confirmed suggestions, those kept meanwhile (still items, no longer suggestions). */
      kept: SuggestionName[];
      /** Of the confirmed suggestions, those deleted meanwhile. */
      deleted: SuggestionName[];
    }
  | {
      ok: false;
      reason:
        | "invalid"
        | "not-found" // BU021: no such plan
        | "already-approved" // BU022: approval is final (AC6)
        | "forbidden"
        | "retry"
        | "save-failed";
    };

function field(value: unknown, key: string): unknown {
  return (value as Record<string, unknown> | null)?.[key];
}

function codeOf(error: unknown): string | undefined {
  return (error as { code?: string } | null)?.code;
}

/** `{planId, expectedDiscarded, confirmed: [{id, name}]}`: `confirmed` are the suggestions the member
 * saw in W3 (or W3b), only for telling W3b what changed; the database counts for itself. */
export async function performApprovePlan(supabase: Supabase, input: unknown): Promise<ApproveOutcome> {
  const planId = field(input, "planId");
  const expected = field(input, "expectedDiscarded");
  const confirmedInput = field(input, "confirmed");
  if (typeof planId !== "string" || !UUID.test(planId)
      || typeof expected !== "number" || !Number.isInteger(expected) || expected < 0
      || !Array.isArray(confirmedInput) || confirmedInput.length > MAX_CONFIRMED) {
    return { ok: false, reason: "invalid" };
  }
  const confirmed: SuggestionName[] = [];
  for (const entry of confirmedInput) {
    const id = field(entry, "id");
    const name = field(entry, "name");
    if (typeof id !== "string" || !UUID.test(id) || typeof name !== "string") return { ok: false, reason: "invalid" };
    confirmed.push({ id, name });
  }

  const { error } = await supabase.rpc("budget_approve", { p_plan_id: planId, p_expected_discarded: expected });
  if (!error) return { ok: true, discarded: expected };
  const code = codeOf(error);
  if (code === "BU021") return { ok: false, reason: "not-found" };
  if (code === "BU022") return { ok: false, reason: "already-approved" };
  if (code === "42501") return { ok: false, reason: "forbidden" };
  if (code === "40P01" || code === "40001") return { ok: false, reason: "retry" };
  if (code === "22P02" || code === "23502" || code === "23514") return { ok: false, reason: "invalid" };
  if (code !== "BU023") {
    console.error("budget approve failed", code ?? "no code");
    return { ok: false, reason: "save-failed" };
  }

  // BU023: nothing was approved (the whole request rolled back). What the member is shown now.
  const ids = confirmed.map((entry) => entry.id);
  const [now, still] = await Promise.all([
    supabase.from("budget_items").select("id, name").eq("plan_id", planId).eq("suggestion", true).order("name"),
    ids.length === 0
      ? Promise.resolve({ data: [] as { id: string; suggestion: boolean }[], error: null })
      : supabase.from("budget_items").select("id, suggestion").in("id", ids),
  ]);
  if (now.error || still.error) {
    console.error("budget approve re-read failed", codeOf(now.error ?? still.error) ?? "no code");
    return { ok: false, reason: "save-failed" };
  }
  const suggestions = (now.data ?? []) as SuggestionName[];
  const existing = new Map(((still.data ?? []) as { id: string; suggestion: boolean }[]).map((row) => [row.id, row.suggestion]));
  return {
    ok: false,
    reason: "changed",
    suggestions,
    kept: confirmed.filter((entry) => existing.get(entry.id) === false),
    deleted: confirmed.filter((entry) => !existing.has(entry.id)),
  };
}

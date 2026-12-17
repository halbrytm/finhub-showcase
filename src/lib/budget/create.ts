import { warsawDate } from "@shared/calendar.ts";
import { prefillPlan } from "@shared/budget/prefill.ts";
import { nextYearRefundRows } from "@shared/budget/refund.ts";
import type { Supabase } from "@/lib/transakcje/data";
import { readPlanLines, readPrefillContext } from "./data";

export type CreatePlanOutcome =
  | { ok: true; planId: string; missingSeedNames: string[] }
  | { ok: false; reason: "invalid-year" | "plan-exists" | "no-complete-months" | "save-failed" | "retry" | "forbidden" }
  | { ok: false; reason: "mixed-currencies"; months: number[] };

/** B4b part 1 only: read, call B4a, and send one payload to one invoker RPC. */
export async function performCreatePlan(
  supabase: Supabase,
  input: unknown,
  now: Date = new Date(),
): Promise<CreatePlanOutcome> {
  const year = (input as { year?: unknown } | null)?.year;
  const currentYear = Number(warsawDate(now).slice(0, 4));
  if (typeof year !== "number" || !Number.isInteger(year) || (year !== currentYear && year !== currentYear + 1)) {
    return { ok: false, reason: "invalid-year" };
  }

  try {
    // Check before loading/prefilling: even a plan without complete source months is a duplicate.
    const existing = await supabase.from("budget_plans").select("id").eq("year", year).maybeSingle();
    if (existing.error) throw existing.error;
    if (existing.data) return { ok: false, reason: "plan-exists" };
    const loaded = await readPrefillContext(supabase, year, now);
    if (!loaded.ok) return loaded;
    if (loaded.planId !== null) return { ok: false, reason: "plan-exists" };
    const plan = prefillPlan(loaded.context);
    if (plan.kind === "mixed-currencies") {
      return { ok: false, reason: "mixed-currencies", months: plan.months };
    }

    // B1's unique year bounds this query to one row. Read Y+1's own p/n and hand-edit flags.
    const next = await supabase.from("budget_plans").select("id").eq("year", year + 1).maybeSingle();
    if (next.error) throw next.error;
    const nextLines = next.data ? await readPlanLines(supabase, next.data.id) : [];
    const nextYearRefunds = nextLines.filter((line) => line.refund !== null).map((line) => {
      const previous = plan.lines.find((p) => p.kind === "category" && p.categoryId === line.categoryId);
      const months = nextYearRefundRows({
        refund: line.refund!, months: line.months,
        previousAmounts: previous?.months.map((m) => m.amountMinor) ?? null,
      });
      return {
        lineId: line.id,
        months: months.slice(0, line.refund!.delay).map((m, index) => ({
          month: index + 1, refundMinor: m.refundMinor,
        })),
      };
    });

    // RPC contract is documented in 20261024130000_budget_create.sql's header.
    const result = await supabase.rpc("budget_create_plan", {
      p_year: year,
      p_plan: {
        sides: [...loaded.sides].map(([categoryId, side]) => ({ categoryId, side })),
        lines: plan.lines, drobneMembers: plan.drobneMembers, items: plan.items, nextYearRefunds,
      },
    });
    if (result.error) throw result.error;
    return { ok: true, planId: result.data as string, missingSeedNames: loaded.missingSeedNames };
  } catch (error) {
    // A database message can quote a value. Never print payloads or messages.
    const code = (error as { code?: string } | null)?.code;
    if (code === "BU040") return { ok: false, reason: "invalid-year" };
    if (code === "BU041") return { ok: false, reason: "plan-exists" };
    if (code === "42501") return { ok: false, reason: "forbidden" };
    if (code === "40P01" || code === "40001" || code === "BU043") return { ok: false, reason: "retry" };
    console.error("budget create failed", code ?? "no code");
    return { ok: false, reason: "save-failed" };
  }
}

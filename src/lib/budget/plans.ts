import type { Supabase } from "@/lib/transakcje/data";
import type { PlanSummary } from "./screen";

/**
 * Every plan's year and status (`budget_plans`, B1: one per year): the month sheet's years (frame
 * B1b), the arrows' reach, and whether next year has a plan (frames B1e, B9). A handful of rows; read
 * beside `loadBudgetMonth`'s first level, never after it. Under the member's own session.
 */
export async function readPlanSummaries(supabase: Supabase): Promise<PlanSummary[]> {
  const { data, error } = await supabase.from("budget_plans").select("year, status").order("year");
  // Database messages can quote values: expose only the code, as budget/month.ts does.
  if (error) throw Object.assign(new Error("budget: plans read failed"), { code: error.code });
  return (data ?? []) as PlanSummary[];
}

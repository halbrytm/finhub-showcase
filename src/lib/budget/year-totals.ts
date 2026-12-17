import { DROBNE_LINE_KEY } from "@shared/budget/month.ts";
import { exactSum } from "@shared/budget/pieces.ts";
import type { Supabase } from "@/lib/transakcje/data";

// The order of the budget month screen's lines is the planning grid's (owner's decision 12, spec
// §4.9 „Row order”): in each section by the absolute planned year total, largest first, so a line
// keeps its place in every month. The month loader (`month.ts`) reads each line's twelve months as
// stored but not their sum for the year, and is another task's file; this reads them.

const PAGE = 1000;

interface LineYearRecord {
  kind: "category" | "drobne";
  category_id: string | null;
  budget_line_months: { amount_minor: number; refund_minor: number }[];
}

/**
 * Every line of the year's plan with its planned net for the year, `Σ (amount − refund)` over the
 * line's stored months, in minor units: keyed by the line's key as `LineView.key` has it (the
 * category id, `DROBNE_LINE_KEY` for Drobne). One set-based read (the lines with their months
 * embedded, the plan found through its year), not one query per month or per line; empty when the
 * year has no plan. Under the member's own session.
 */
export async function readLineYearTotals(supabase: Supabase, year: number): Promise<Map<string, number>> {
  const totals = new Map<string, number>();
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase.from("budget_lines")
      .select("id, kind, category_id, budget_plans!inner(year), budget_line_months(amount_minor, refund_minor)")
      .eq("budget_plans.year", year)
      .order("id")
      .range(from, from + PAGE - 1);
    // Database messages can quote values: expose only the code, as budget/month.ts does.
    if (error) throw Object.assign(new Error("budget: line totals read failed"), { code: error.code });
    const page = (data ?? []) as unknown as LineYearRecord[];
    for (const line of page) {
      const key = line.kind === "drobne" ? DROBNE_LINE_KEY : line.category_id;
      if (key === null) continue;
      totals.set(key, exactSum(line.budget_line_months.map((month) => month.amount_minor - month.refund_minor)));
    }
    if (page.length < PAGE) return totals;
  }
}

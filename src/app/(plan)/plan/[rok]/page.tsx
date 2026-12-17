import { notFound } from "next/navigation";
import { requireMember } from "@/lib/auth/session";
import { loadPlanGrid } from "@/lib/budget/plan-grid";
import { createClient } from "@/lib/supabase/server";
import { PlanGridScreen } from "./plan-grid";

// Plan roku, the grid (spec §4.9, task E4; frames W1 `s4IVF`, W1c `Ji1bV`): one year's plan, lines by
// group × 12 months, refund rows, items, inflows, the month's net and the cumulative net, edited in
// place. Reached from the budget month screen's „Plan roku ›” (B1/B2), from Więcej (B9) and from the
// November card (B1e). A year without a plan has no grid: the year switch lists years with a plan
// only (§4.10), so such an address is the app's not-found.
export default async function Page({ params }: { params: Promise<{ rok: string }> }) {
  await requireMember();
  const { rok } = await params;
  if (!/^\d{4}$/.test(rok)) notFound();
  const data = await loadPlanGrid(await createClient(), Number(rok));
  if (data === null) notFound();
  return <PlanGridScreen data={data} />;
}

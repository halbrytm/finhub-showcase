import { notFound } from "next/navigation";
import { isMonthKey } from "@shared/calendar.ts";
import { requireMember } from "@/lib/auth/session";
import { loadItemForEdit } from "@/lib/budget/item-data";
import { budgetMonthHref, itemHref } from "@/lib/budget/item-paths";
import { MONTH_PARAM } from "@/lib/selected-month";
import { createClient } from "@/lib/supabase/server";
import { ItemFormRoute } from "../../form-route";

// B4 in edit mode (task E2; frame B4 `q1M15k`, note `OMx0d`: „Edytuj pozycję”, „Usuń pozycję” at the
// bottom), opened by the item screen's „Edytuj”. Back to the item screen; after a delete, to the budget
// month. A suggestion has no item screen (AC8): its form goes back to the month.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireMember();
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const requested = (await searchParams)[MONTH_PARAM];
  const wanted = Array.isArray(requested) ? requested[0] : requested;
  const month = isMonthKey(wanted) ? wanted : null;

  const data = await loadItemForEdit(await createClient(), id, new Date());
  if (data === null || data.item === null) notFound();
  const back = data.item.suggestion ? budgetMonthHref(month) : itemHref(data.item.id, month);

  return (
    <ItemFormRoute
      plan={data.plan}
      categories={data.categories}
      item={data.item}
      from="month"
      cancelHref={back}
      // Saving a suggestion keeps it (note `OMx0d`), so it has an item screen from then on.
      savedHref={itemHref(data.item.id, month)}
      deletedHref={budgetMonthHref(month)}
    />
  );
}

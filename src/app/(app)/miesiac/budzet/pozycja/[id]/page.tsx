import { notFound } from "next/navigation";
import { isMonthKey } from "@shared/calendar.ts";
import { ItemScreenView } from "@/components/budget-item/item-screen";
import { requireMember } from "@/lib/auth/session";
import { loadItemScreen } from "@/lib/budget/item-data";
import { budgetMonthHref, editItemHref, itemHref } from "@/lib/budget/item-paths";
import { MONTH_PARAM } from "@/lib/selected-month";
import { createClient } from "@/lib/supabase/server";

// B3, one item's screen (task E2; frame B3 `wHHcY`), opened from the budget month's POZYCJE and
// ZALEGŁE rows (E2-a). The month it was opened from goes along in the address, for „‹ Budżet”. An id
// that is not a uuid, names no item, or names a suggestion (never shown, AC8) is the app's not-found.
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

  const data = await loadItemScreen(await createClient(), id, new Date());
  if (data === null) notFound();

  return (
    <ItemScreenView
      itemId={data.itemId}
      screen={data.screen}
      pinCount={data.pinCount}
      realisation={data.realisation}
      backHref={budgetMonthHref(month)}
      editHref={editItemHref(data.itemId, month)}
      hereHref={itemHref(data.itemId, month)}
    />
  );
}

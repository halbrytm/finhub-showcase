import { notFound } from "next/navigation";
import { currentMonthKey, isMonthKey } from "@shared/calendar.ts";
import { requireMember } from "@/lib/auth/session";
import { loadNewItemForm } from "@/lib/budget/item-data";
import { PART_PARAM, TRANSACTION_PARAM, budgetMonthHref } from "@/lib/budget/item-paths";
import { NAME_MAX_LENGTH } from "@/lib/budget/item-form";
import { loadBudgetSection } from "@/lib/budget/pin-picker";
import { MONTH_PARAM } from "@/lib/selected-month";
import { createClient } from "@/lib/supabase/server";
import { OPEN_REMAINDER, detailsAddress, detailsReturn } from "@/lib/transakcje/details-return";
import { visibleTransactions } from "@/lib/transakcje/visibility";
import { ItemFormRoute } from "../form-route";

// B4 for a new item (task E2; frame B4 `q1M15k`), from two places:
// - the budget month's „+ Dodaj” (E2-b, frame B1 `tuhee`): an item of the plan of that month's year,
//   its first payment row in that month; back to the month after a save or „Anuluj”;
// - the pin picker's „Nowa pozycja z tej transakcji” (E2-c, frame B7 `ApIBn`, note `GfYNk`): an item of
//   the plan of the piece's year, with the piece's category, the row's title as its name, the direction
//   as its kind and its first payment row in the piece's month and unsigned amount (#206);
//   the piece is pinned when the item is saved (§4.10) and the details come back; „Anuluj” goes back
//   to the picker.
// A month or a piece whose year has no plan, a piece that cannot be pinned (§4.10) or is not visible,
// is the app's not-found.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function one(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireMember();
  const query = await searchParams;
  const supabase = await createClient();
  const now = new Date();
  const transactionId = one(query[TRANSACTION_PARAM]);

  if (transactionId === undefined) {
    const wanted = one(query[MONTH_PARAM]);
    const month = isMonthKey(wanted) ? wanted : currentMonthKey(now);
    const data = await loadNewItemForm(supabase, Number(month.slice(0, 4)), now);
    if (data === null) notFound();
    return (
      <ItemFormRoute
        plan={data.plan}
        categories={data.categories}
        item={null}
        start={{ categoryId: null, paymentMonth: Number(month.slice(5, 7)) }}
        from="month"
        cancelHref={budgetMonthHref(month)}
        savedHref={budgetMonthHref(month)}
        deletedHref={budgetMonthHref(month)}
      />
    );
  }

  if (!UUID.test(transactionId)) notFound();
  const part = one(query[PART_PARAM]) ?? null;
  if (part !== null && !UUID.test(part)) notFound();
  const [date, section] = await Promise.all([
    visibleTransactions(supabase.from("transactions").select("transaction_date_resolved").eq("id", transactionId))
      .maybeSingle()
      .then(({ data, error }) => {
        if (error) throw Object.assign(new Error("budget: transaction read failed"), { code: error.code });
        return (data as { transaction_date_resolved: string } | null)?.transaction_date_resolved ?? null;
      }),
    loadBudgetSection(supabase, transactionId),
  ]);
  const piece = section?.pieces.find((entry) => entry.part === part);
  if (date === null || section == null || piece === undefined || !piece.qualifies) notFound();
  const data = await loadNewItemForm(supabase, Number(date.slice(0, 4)), now);
  if (data === null) notFound();

  const requested = one(query.wroc);
  // The details screen's return addresses, as the pin picker honours them.
  const wroc = detailsReturn(requested)?.href ?? null;
  const back = wroc === null ? "" : `wroc=${encodeURIComponent(wroc)}`;
  // A split transaction's details open the piece's panel again (CZĘŚCI AC18), as the picker's own return does; an
  // unsplit one has none.
  const detailsHref = detailsAddress(transactionId, wroc, section.split ? (part ?? OPEN_REMAINDER) : null);
  const pickerQuery = [part === null ? "" : `${PART_PARAM}=${part}`, back].filter((entry) => entry !== "").join("&");
  const pickerHref = `/transakcje/${transactionId}/przypnij${pickerQuery === "" ? "" : `?${pickerQuery}`}`;

  return (
    <ItemFormRoute
      plan={data.plan}
      categories={data.categories}
      item={null}
      start={{
        categoryId: piece.categoryId,
        paymentMonth: Number(date.slice(5, 7)),
        // #206: the row's list title, its direction as the kind, the piece's own unsigned amount.
        name: [...section.title].slice(0, NAME_MAX_LENGTH).join("").trim(),
        kind: section.direction === "CRDT" ? "wplyw" : "wydatek",
        amountMinor: piece.amountMinor,
      }}
      from="pin_picker"
      pin={{ transactionId, part }}
      cancelHref={pickerHref}
      savedHref={detailsHref}
      deletedHref={detailsHref}
    />
  );
}

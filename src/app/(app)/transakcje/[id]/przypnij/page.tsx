import { notFound } from "next/navigation";
import { requireMember } from "@/lib/auth/session";
import { newItemFromPieceHref } from "@/lib/budget/item-paths";
import { loadPinPicker } from "@/lib/budget/pin-picker";
import { MONTH_PARAM } from "@/lib/selected-month";
import { createClient } from "@/lib/supabase/server";
import { loadDetails } from "@/lib/transakcje/details";
import { OPEN_REMAINDER, detailsAddress, detailsReturn } from "@/lib/transakcje/details-return";
import { PinPicker } from "./pin-picker";

// „Przypnij do pozycji” (E3, spec §4.5, §4.10, frame B7 `JaSvO`): the items a piece can be pinned to.
// `czesc` names the piece of a split transaction (an extra part's category); without it, the unsplit
// transaction or the remainder. An id or a piece that is not visible or cannot be pinned (it does not
// qualify, §4.10) is the app's not-found. The screen the details were opened from goes along in
// `wroc`, as for „Połącz”; only an address `lib/transakcje/details-return.ts` lists is honoured.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function one(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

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
  const query = await searchParams;
  const czesc = one(query.czesc);
  if (czesc !== undefined && !UUID.test(czesc)) notFound();

  const [details, picker] = await Promise.all([
    loadDetails(id),
    loadPinPicker(await createClient(), id, czesc ?? null, new Date()),
  ]);
  if (details === null || picker === null) notFound();

  const requested = one(query.wroc);
  const honoured = detailsReturn(requested)?.href ?? null;
  const wroc = honoured ?? `/transakcje?${MONTH_PARAM}=${encodeURIComponent(details.month)}`;
  // A split transaction's details open the piece's panel again (CZĘŚCI AC18); an unsplit one has none.
  const detailsHref = detailsAddress(id, wroc, picker.section.split ? (czesc ?? OPEN_REMAINDER) : null);

  // „Nowa pozycja z tej transakcji” (E2-c) carries the same return address, for the details it ends on.
  const newItem = picker.section.hasPlan
    ? newItemFromPieceHref(id, czesc ?? null, honoured)
    : null;

  return <PinPicker transactionId={id} row={details.row} picker={picker} detailsHref={detailsHref} newItemHref={newItem} />;
}

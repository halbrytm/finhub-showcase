import { notFound } from "next/navigation";
import { requireMember } from "@/lib/auth/session";
import { loadPicker } from "@/lib/pairs/picker";
import { MONTH_PARAM } from "@/lib/selected-month";
import { detailsReturn } from "@/lib/transakcje/details-return";
import { PairPicker } from "./pair-picker";

// „Połącz z drugą stroną" (sosna spec §4.5, AC33, frame T6): the candidates for the other side of an
// own transfer. An id that is not a uuid, names no row, or names a row that cannot be paired (a cash
// entry, a hold, a row before 2026) is the app's not-found. The screen it was opened from goes along
// in `wroc`; only an address `lib/transakcje/details-return.ts` lists is honoured.

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireMember();
  const { id } = await params;
  const picker = await loadPicker(id);
  if (picker === null) notFound();

  const asked = (await searchParams).wroc;
  const requested = Array.isArray(asked) ? asked[0] : asked;
  const wroc = detailsReturn(requested)?.href ?? `/transakcje?${MONTH_PARAM}=${encodeURIComponent(picker.month)}`;
  const detailsHref = `/transakcje/${id}?wroc=${encodeURIComponent(wroc)}`;

  return <PairPicker transactionId={id} picker={picker} detailsHref={detailsHref} />;
}

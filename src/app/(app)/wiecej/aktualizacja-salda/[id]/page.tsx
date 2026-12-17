import { notFound } from "next/navigation";
import { requireMember } from "@/lib/auth/session";
import { loadManualEntryStates, loadManualItems } from "@/lib/manual/data";
import { buildItemScreen } from "@/lib/manual/view";
import { createClient } from "@/lib/supabase/server";
import { BackLink } from "../back-link";
import { ItemScreen } from "./item-screen";

// The screen of one manual item (manual-balances spec §4.2, AC25, frames E4a/E4b). An id that names no
// active item (an archived one, a stray address) is the app's not-found.
//
// RETURN TARGET (savings spec §7, AC20). The savings detail opens this screen directly with its own
// address in `wroc`, so that „‹” and a save go back to it. Only a same-app address of the savings
// screens is honoured — the detail of this very item, or the savings screen — with nothing but its
// own query after it; anything else (another site, `//host`, a path of any other screen) is not
// followed, and the screen goes back to „Aktualizacja salda” as it always has.
const SAVINGS_RETURN = /^\/oszczednosci(\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?(\?[^#\s\\]*)?$/i;

function returnTarget(requested: string | undefined, itemId: string): string | null {
  if (requested === undefined || !SAVINGS_RETURN.test(requested)) return null;
  const detail = requested.split("?")[0]!.split("/")[2];
  return detail === undefined || detail.toLowerCase() === itemId.toLowerCase() ? requested : null;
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
  const supabase = await createClient();
  const items = await loadManualItems(supabase);
  const item = items.find((entry) => entry.id === id);
  if (item === undefined) notFound();
  const entries = await loadManualEntryStates(supabase, item.id);

  const requested = (await searchParams).wroc;
  const back = returnTarget(Array.isArray(requested) ? requested[0] : requested, item.id);
  const backLabel = back === null ? "Aktualizacja salda" : back.startsWith("/oszczednosci/") ? item.name : "Oszczędności";

  return (
    <main className="px-4 pt-1 pb-[18px]">
      <BackLink href={back ?? "/wiecej/aktualizacja-salda"}>{backLabel}</BackLink>
      <ItemScreen item={buildItemScreen(item, new Date(), entries)} returnHref={back} />
    </main>
  );
}

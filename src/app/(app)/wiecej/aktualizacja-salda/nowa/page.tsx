import { warsawDate } from "@shared/calendar.ts";
import { requireMember } from "@/lib/auth/session";
import { BackLink } from "../back-link";
import { NewItemForm } from "./new-item-form";

// „Nowa pozycja ręczna" (manual-balances spec §4.1, AC2, frame SR-8's content, E4's chrome).
export default async function Page() {
  await requireMember();
  return (
    <main className="px-4 pt-1 pb-[18px]">
      <BackLink href="/wiecej/aktualizacja-salda">Aktualizacja salda</BackLink>
      <h1 className="t-title font-bold text-ink">Nowa pozycja ręczna</h1>
      <NewItemForm defaultDate={warsawDate(new Date())} />
    </main>
  );
}

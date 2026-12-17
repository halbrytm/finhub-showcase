import { CASH_ACCOUNT } from "@shared/transactions/filter.ts";
import { requireMember } from "@/lib/auth/session";
import { readMonthClosed } from "@/lib/month-lock/closed";
import { createClient } from "@/lib/supabase/server";
import { readCategoryChoices } from "@/lib/transakcje/category-choices";
import { loadChoices } from "@/lib/transakcje/data";
import { parseListQuery } from "@/lib/transakcje/query";
import { JUMP_PARAM } from "@/lib/transakcje/stream-ui";
import { CASH_NAME } from "@/lib/transakcje/view";
import { FiltersScreen } from "./filters-screen";

// „Filtry" (transaction list spec §4.5, frame L3): the filters of the list, on a screen of their own.
// The address is the list's address (`/transakcje/filtry?<the list's address>`); this page only reads
// it and the choices the screen offers — the accounts, the categories, whether the month is closed —
// and writes nothing. The tab bar is hidden here (`tab-bar.tsx`). The static segment `filtry` wins
// over the details route `[id]`.
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireMember();
  const now = new Date();
  const params = await searchParams;
  const query = parseListQuery(params, now);
  const supabase = await createClient();
  const [{ accounts }, choices, closed] = await Promise.all([
    loadChoices(supabase),
    readCategoryChoices(supabase, now),
    readMonthClosed(supabase, query.month),
  ]);
  const jump = params[JUMP_PARAM];

  return (
    <FiltersScreen
      initial={query}
      jump={(Array.isArray(jump) ? jump[0] : jump) ?? null}
      closed={closed}
      // Cash has no account row, so „Gotówka" is added to the choices (AC52).
      accounts={[...accounts.map(({ id, name }) => ({ id, name })), { id: CASH_ACCOUNT, name: CASH_NAME }]}
      choices={{
        categories: choices.categories,
        frequent: choices.frequent,
        names: [...choices.nameOf],
      }}
    />
  );
}

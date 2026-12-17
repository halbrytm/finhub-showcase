import { requireMember } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { readCategoryChoices } from "@/lib/transakcje/category-choices";
import { parseListQuery } from "@/lib/transakcje/query";
import { JUMP_PARAM } from "@/lib/transakcje/stream-ui";
import { CategoryPickerScreen } from "./category-picker-screen";

// „Kategorie" (transaction list spec §4.7, frame L3b): the split's part picker without its exclusions,
// for the filters screen's Kategoria field. It only reads — the active categories and the eight most
// used — and writes nothing: no merchant memory, no transaction. A pick is a change of the pending
// address (`/transakcje/filtry/kategorie?<the list's address>`).
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireMember();
  const now = new Date();
  const params = await searchParams;
  const query = parseListQuery(params, now);
  const choices = await readCategoryChoices(await createClient(), now);
  const jump = params[JUMP_PARAM];

  return (
    <CategoryPickerScreen
      initial={query}
      jump={(Array.isArray(jump) ? jump[0] : jump) ?? null}
      choices={{
        categories: choices.categories,
        frequent: choices.frequent,
        names: [...choices.nameOf],
      }}
    />
  );
}

import { requireMember } from "@/lib/auth/session";
import { CashForm } from "@/components/cash-form/cash-form";
import { createClient } from "@/lib/supabase/server";
import { readPickerChoices } from "@/lib/transakcje/category-choices";

// „Transakcja gotówkowa" (spec job 1 §4.3 / §4.6 as amended 2026-10-05, frame E2): the cash form as
// a screen, reached from Więcej → RĘCZNIE. A save lands on Transakcje of the saved date's month. The
// category screen's list is read here, with the screen, so it opens at once (#119).
export default async function Page() {
  await requireMember();
  const choices = await readPickerChoices(await createClient(), new Date());
  return (
    <CashForm
      target={{ kind: "add" }}
      choices={choices}
      backHref="/wiecej"
      backLabel="Więcej"
      deletedHref="/transakcje"
    />
  );
}

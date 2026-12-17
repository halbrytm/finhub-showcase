import { notFound } from "next/navigation";
import { CashForm } from "@/components/cash-form/cash-form";
import { requireMember } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { cashReturn } from "@/lib/transakcje/cash-return";
import { readPickerChoices } from "@/lib/transakcje/category-choices";
import { loadDetails } from "@/lib/transakcje/details";

// The cash form opened on an existing entry (spec job 1 §4.3, amended 2026-10-05): from the
// multi-select bar's „Edytuj" and from the details screen's „…" → Edytuj / Usuń (`?usun=1` opens it on
// the „Usunąć?" question). An id that is not a cash entry, or not a row the member may see, is the
// app's not-found. The category screen's list is read beside the entry, so it opens at once (#119).
export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireMember();
  const { id } = await params;
  const [details, choices] = await Promise.all([
    loadDetails(id),
    readPickerChoices(await createClient(), new Date()),
  ]);
  if (details === null || details.row.cash === null) notFound();

  const query = await searchParams;
  const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
  const back = cashReturn(first(query.wroc), details.month);

  return (
    <CashForm
      target={{ kind: "edit", row: details.row, cash: details.row.cash }}
      choices={choices}
      backHref={back.backHref}
      backLabel={back.backLabel}
      deletedHref={back.deletedHref}
      startConfirmingDelete={first(query.usun) === "1"}
      // A split entry's category is read-only and opens the entry's details in edit mode (split spec AC30, CZĘŚCI spec
      // §4.8, AC76), whose „‹" and save go to the list this screen was opened from.
      split={
        details.split === null
          ? null
          : { editHref: `/transakcje/${id}?edycja=czesci&wroc=${encodeURIComponent(back.deletedHref)}` }
      }
    />
  );
}

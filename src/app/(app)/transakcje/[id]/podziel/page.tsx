import { redirect } from "next/navigation";
import { requireMember } from "@/lib/auth/session";
import { detailsReturn } from "@/lib/transakcje/details-return";

// The old address of the Podziel screen, kept for history entries and bookmarks (CZĘŚCI spec 2026-11-09 §4.8, §7,
// AC77): `/transakcje/<id>/podziel?wroc=…` redirects to the details in edit mode, `/transakcje/<id>?edycja=czesci`,
// keeping `wroc`. Nothing is read here: whether the transaction can be split, or exists at all, is the details'
// to say (its own not-found, or read mode for one that cannot be split). Only a return address
// `lib/transakcje/details-return.ts` lists is carried on; any other is dropped and the details fall back to the row's
// month, as they do for a link without one.
export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireMember();
  const { id } = await params;
  const asked = (await searchParams).wroc;
  const requested = Array.isArray(asked) ? asked[0] : asked;
  const wroc = detailsReturn(requested)?.href ?? null;
  redirect(`/transakcje/${encodeURIComponent(id)}?edycja=czesci${wroc === null ? "" : `&wroc=${encodeURIComponent(wroc)}`}`);
}

import type { AccountColour } from "@/lib/transakcje/accounts";

// The 3 px strip in the account's colour down the left edge of a transaction row (frame 07) and of
// the category drawer's summary card (frame 04). Tailwind only emits a class it can read whole, so
// the colours are spelled out here and not built from the colour's name.
export const ACCOUNT_STRIP: Record<AccountColour, string> = {
  elazur: "border-account-elazur",
  karta: "border-account-karta",
  orbita: "border-account-orbita",
  iskra: "border-account-iskra",
  manual: "border-account-manual",
  sosna: "border-account-sosna",
  unknown: "border-line",
};

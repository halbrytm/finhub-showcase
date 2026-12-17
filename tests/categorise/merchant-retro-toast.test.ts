/** D-5's exact words, including zero and bulk, from the brief. */
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import { withMerchantOthers as original } from "../../supabase/functions/_shared/categorise/others.ts";
const path = process.env.FINHUB_RETRO_TOAST_MUTATION;
if (path && !path.startsWith("/tmp/finhub-merchant-verifier/")) throw Error("mutation must be outside repository");
const withMerchantOthers: typeof original = path ? (await import(pathToFileURL(path).href)).withMerchantOthers : original;
it("merchant-retro D-5: no others leaves toast unchanged, zero and negatives never say Też", () => {
  const base = "Zapamiętano: Wymyślony sklep → Dom";
  expect(withMerchantOthers(base, [])).toBe(base);
  expect(withMerchantOthers(base, [{ merchant: "Wymyślony sklep", count: 0 }, { merchant: "Wymyślony sklep", count: -1 }])).toBe(base);
});
it("merchant-retro D-5: exact count and merchant display name, one remark per bulk merchant", () => {
  expect(withMerchantOthers("Zapisano", [{ merchant: "Wymyślony sklep", count: 1 }, { merchant: "Wymyślona kawiarnia", count: 12 }]))
    .toBe("Zapisano · Też 1 inna od Wymyślony sklep · Też 12 innych od Wymyślona kawiarnia");
});

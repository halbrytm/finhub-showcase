// Which colour a transaction row's 3 px left strip is drawn in (spec §4.3), and by what.
//
// The colour is a function of two stored facts and nothing else:
//   - the institution, `bank_connections.institution_name`, the catalogue name the consent stores:
//     "Lazur", "Orbita" or "Iskra Bank" (`docs/bank-behaviour.md` § Iskra; Iskra spec AC6a);
//   - the account's `kind`, `accounts.kind`, "current" or "card", which the sync sets from the
//     shape of the balances the bank returns (AC34 of the sync spec).
//
//   Lazur, current  -> elazur   (--color-account-elazur)
//   Lazur, card     -> karta    (--color-account-karta)
//   Orbita         -> orbita  (--color-account-orbita)
//   Iskra, current    -> iskra      (--color-account-iskra)
//
// Matching on the account's *name* would be the guess: a name is what the bank calls the account
// and can be changed by the bank. "manual" is the cash colour (--color-account-manual): a cash entry
// has no bank account, so `accountColour` is never asked about one, and `view.ts` gives a row
// with no account this colour directly. Anything not listed above is drawn `unknown`, a neutral
// line colour, never a bank's own: a new institution must look new, not like Lazur.

// The labels moved to `_shared` unchanged (sync errors told apart, SE1: the push needs them in Deno);
// re-exported, so no caller changes. Relative, with the extension: `scripts/` imports this file under Node.
import {
  accountLabel,
  bankLabel,
  ISKRA_INSTITUTION,
} from "../../../supabase/functions/_shared/health/bankLabels.ts";

export { accountLabel, bankLabel, ISKRA_INSTITUTION };

export type AccountColour = "elazur" | "karta" | "orbita" | "iskra" | "manual" | "sosna" | "unknown";

export function accountColour(
  institutionName: string | null,
  kind: string,
  displayName: string | null = null,
): AccountColour {
  // An uploaded account (kind `savings`, no connection, a name of its own) has the Sosna colour
  // (sosna spec AC16): it has no institution, so the stored facts above cannot name it.
  if (institutionName === null && kind === "savings" && displayName !== null) return "sosna";
  if (institutionName === "Lazur") {
    if (kind === "card") return "karta";
    if (kind === "current") return "elazur";
    return "unknown";
  }
  if (institutionName === "Orbita") return "orbita";
  if (institutionName === ISKRA_INSTITUTION && kind === "current") return "iskra";
  return "unknown";
}
